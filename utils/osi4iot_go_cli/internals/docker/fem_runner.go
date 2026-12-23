package docker

import (
	"fmt"
	"log"
	"slices"

	"github.com/docker/docker/api/types/swarm"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/networks"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/resources"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/secrets"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/services"
	pt "github.com/osi4iot/osi4iot/utils/osi4iot/internals/types"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/utils"
)

// SetFemRunnerService turns fem_runner on or off ('osi4iot service fem_runner on|off'), and sets the longest a job may
// take (maxSeconds > 0). With the platform running (dc and the auth_callout service) it is done at once: on, auth_callout
// learns the NKey of fem_runner and the service is created, or its configuration replaced when it already runs; off, the
// service is removed (the jobs still queued wait for it in FEM_JOBS, admin_api refuses no job meanwhile, and they expire
// after 7 days). With the platform stopped only the state is changed, and the next 'osi4iot run' deploys it so.
// applied: it was done on the swarm.
func SetFemRunnerService(pd *pt.PlatformData, dc *pt.DockerClient, on bool, maxSeconds int) (applied bool, err error) {
	previous, previousMax := pd.PlatformInfo.FemRunnerEnabled, pd.PlatformInfo.FemRunnerMaxSeconds
	pd.PlatformInfo.FemRunnerEnabled = on
	if maxSeconds > 0 {
		pd.PlatformInfo.FemRunnerMaxSeconds = maxSeconds
	}
	if on {
		// the NKey is written down before any secret is built from it
		if changed, err := utils.EnsureFemRunner(pd); err != nil {
			return false, err
		} else if changed {
			if err := utils.WritePlatformDataToFile(pd); err != nil {
				return false, fmt.Errorf("error writing platform data to file: %v", err)
			}
		}
	}

	var authCallout *swarm.Service
	if dc != nil {
		authCallout, _ = utils.GetSwarmServiceByName(dc, "auth_callout")
	}
	if authCallout != nil {
		if on {
			err = femRunnerOn(pd, dc, authCallout)
		} else {
			err = femRunnerOff(pd, dc)
		}
		if err != nil {
			pd.PlatformInfo.FemRunnerEnabled, pd.PlatformInfo.FemRunnerMaxSeconds = previous, previousMax
			return false, err
		}
		applied = true
	}

	if err := utils.WritePlatformDataToFile(pd); err != nil {
		return applied, fmt.Errorf("error writing platform data to file: %v", err)
	}
	return applied, nil
}

// replaceSecret puts the secret in the service in place of the one of the same key, if it changed.
func replaceSecret(pd *pt.PlatformData, dc *pt.DockerClient, service *swarm.Service, serviceName, key string, secret pt.Secret) error {
	var old string
	for _, ref := range service.Spec.TaskTemplate.ContainerSpec.Secrets {
		if len(ref.SecretName) > len(key) && ref.SecretName[:len(key)+1] == key+"_" {
			old = ref.SecretName
		}
	}
	if old == "" {
		return fmt.Errorf("the service %s has no secret %s", serviceName, key)
	}
	if old == secret.Name {
		return nil
	}
	id, err := secrets.CreateSecret(dc, &secret)
	if err != nil {
		return err
	}
	_, err = ServiceUpdate(pd, dc, service, serviceName, ServiceUpdateOptions{SecretsUpdate: []SecretUpdateConfig{{
		SecretKey: key, SecretID: id, NewSecretName: secret.Name, OldSecretName: old, NewSecretData: secret.Data,
	}}})
	return err
}

func femRunnerOn(pd *pt.PlatformData, dc *pt.DockerClient, authCallout *swarm.Service) error {
	if err := replaceSecret(pd, dc, authCallout, "auth_callout", "authCallout", secrets.CreateAuthCalloutSecret(pd)); err != nil {
		return fmt.Errorf("error updating auth_callout: %v", err)
	}
	// its CPUs, memory and replicas, applied also to the service there is (one created without them had no limits)
	res := resources.NewSvcResourcesMap(pd)[utils.FemRunnerServiceName]
	replicas := uint64(1)
	if res.ReplicasPtr != nil {
		replicas = *res.ReplicasPtr
	}
	update := &ServiceUpdateOptions{
		Replicas: &replicas,
		Resources: &ResourcesUpdateConfig{CPULimit: res.NanoCPUs, CPUReservation: res.NanoCPUs, MemoryLimit: res.MemoryBytes,
			MemoryReservation: res.MemoryBytes},
	}
	if err := ensureFemRunnerService(pd, dc, utils.FemRunnerServiceName, secrets.FemRunnerSecretKey,
		secrets.CreateFemRunnerConfigSecret(pd, utils.GetServiceReplicas(pd, "nats")), services.FemSharedPool, update,
		func(sd pt.SwarmData) pt.Service { return services.FemRunnerService(pd, sd, res) }); err != nil {
		return err
	}
	for _, p := range pd.PlatformInfo.FemPools {
		if err := ensureFemPoolService(pd, dc, p); err != nil {
			return err
		}
	}
	if utils.FemCfdOn(pd.PlatformInfo) {
		return ensureFemCfdService(pd, dc)
	}
	return nil
}

// ensureFemCfdService creates fem_runner_cfd, or brings the one there is up to its configuration, CPUs, memory and
// replicas.
func ensureFemCfdService(pd *pt.PlatformData, dc *pt.DockerClient) error {
	res := resources.NewSvcResourcesMap(pd)[utils.FemCfdServiceName]
	replicas := uint64(1)
	if res.ReplicasPtr != nil {
		replicas = *res.ReplicasPtr
	}
	update := &ServiceUpdateOptions{
		Replicas: &replicas,
		Resources: &ResourcesUpdateConfig{CPULimit: res.NanoCPUs, CPUReservation: res.NanoCPUs, MemoryLimit: res.MemoryBytes,
			MemoryReservation: res.MemoryBytes},
	}
	return ensureFemRunnerService(pd, dc, utils.FemCfdServiceName, secrets.FemCfdSecretKey,
		secrets.CreateFemCfdConfigSecret(pd, utils.GetServiceReplicas(pd, "nats")), utils.FemCfdPool, update,
		func(sd pt.SwarmData) pt.Service { return services.FemCfdService(pd, sd, res) })
}

// SetFemCfdService turns fem_runner_cfd on or off ('osi4iot service fem_cfd on|off'), and sets the longest a job may
// take (maxSeconds > 0). It needs fem_runner on. With the platform running it is done at once; otherwise only the state
// changes, and the next 'osi4iot run' deploys it. applied: it was done on the swarm.
func SetFemCfdService(pd *pt.PlatformData, dc *pt.DockerClient, on bool, maxSeconds int) (applied bool, err error) {
	pi := &pd.PlatformInfo
	if on && !pi.FemRunnerEnabled {
		return false, fmt.Errorf("fem_runner is off: turn it on first ('osi4iot service fem_runner on')")
	}
	previous, previousMax := pi.FemCfdEnabled, pi.FemCfdMaxSeconds
	pi.FemCfdEnabled = on
	if maxSeconds > 0 {
		pi.FemCfdMaxSeconds = maxSeconds
	}
	if on {
		utils.EnsureFemCfd(pd)
	}
	var authCallout *swarm.Service
	if dc != nil {
		authCallout, _ = utils.GetSwarmServiceByName(dc, "auth_callout")
	}
	if authCallout != nil {
		if on {
			err = ensureFemCfdService(pd, dc)
		} else {
			err = removeFemRunnerService(dc, utils.FemCfdServiceName)
		}
		if err != nil {
			pi.FemCfdEnabled, pi.FemCfdMaxSeconds = previous, previousMax
			return false, err
		}
		applied = true
	}
	if err := utils.WritePlatformDataToFile(pd); err != nil {
		return applied, fmt.Errorf("error writing platform data to file: %v", err)
	}
	return applied, nil
}

// ensureFemPoolService creates the service of an exclusive pool, or brings the one there is up to its definition.
func ensureFemPoolService(pd *pt.PlatformData, dc *pt.DockerClient, p pt.FemPool) error {
	replicas := uint64(p.Replicas)
	nanoCPUs, memory := int64(p.CPUs*1e9), int64(p.MemoryMB)<<20
	update := &ServiceUpdateOptions{
		Replicas:  &replicas,
		Resources: &ResourcesUpdateConfig{CPULimit: nanoCPUs, CPUReservation: nanoCPUs, MemoryLimit: memory, MemoryReservation: memory},
	}
	return ensureFemRunnerService(pd, dc, utils.FemPoolServiceName(p.Name), secrets.FemPoolSecretKey(p.Name),
		secrets.CreateFemPoolConfigSecret(pd, utils.GetServiceReplicas(pd, "nats"), p), p.Name, update,
		func(sd pt.SwarmData) pt.Service { return services.FemPoolService(pd, sd, p) })
}

// ensureFemRunnerService creates a service of fem_runner (the shared pool's or an exclusive one's) with its
// configuration, or, when it runs, replaces its configuration if it changed, places it where its pool goes and applies
// update (replicas and resources of an exclusive pool) if it differs.
func ensureFemRunnerService(pd *pt.PlatformData, dc *pt.DockerClient, name, secretKey string, config pt.Secret, pool string,
	update *ServiceUpdateOptions, build func(sd pt.SwarmData) pt.Service) error {
	if existing, _ := utils.GetSwarmServiceByName(dc, name); existing != nil {
		if err := replaceSecret(pd, dc, existing, name, secretKey, config); err != nil {
			return fmt.Errorf("error updating %s: %v", name, err)
		}
		// read again: the secret update changed its version
		if existing, _ = utils.GetSwarmServiceByName(dc, name); existing == nil {
			return nil
		}
		opts := ServiceUpdateOptions{}
		if constraints := services.FemPoolConstraints(pd.PlatformInfo.NodesData, pool); !slices.Equal(currentConstraints(existing), constraints) {
			opts.Placement = &swarm.Placement{Constraints: constraints}
		}
		if update != nil && femRunnerSizeDiffers(existing, update) {
			opts.Replicas, opts.Resources = update.Replicas, update.Resources
		}
		if opts.Placement == nil && opts.Replicas == nil {
			return nil
		}
		if _, err := ServiceUpdate(pd, dc, existing, name, opts); err != nil {
			return fmt.Errorf("error updating %s: %v", name, err)
		}
		return nil
	}
	id, err := secrets.CreateSecret(dc, &config)
	if err != nil {
		return err
	}
	sd := pt.SwarmData{
		Secrets:  map[string]pt.Secret{secretKey: {ID: id, Name: config.Name}},
		Networks: map[string]pt.Network{},
	}
	for _, net := range []string{"internal_net", "nats_network"} {
		n, err := networks.GetNetworkByName(dc, net)
		if err != nil || n == nil {
			return fmt.Errorf("the network %s is not in the swarm: %v", net, err)
		}
		sd.Networks[net] = *n
	}
	if err := CreateSwarmService(dc, build(sd)); err != nil {
		return fmt.Errorf("error creating the %s service: %v", name, err)
	}
	return nil
}

func currentConstraints(service *swarm.Service) []string {
	if service.Spec.TaskTemplate.Placement == nil {
		return nil
	}
	return service.Spec.TaskTemplate.Placement.Constraints
}

func femRunnerSizeDiffers(service *swarm.Service, update *ServiceUpdateOptions) bool {
	spec := service.Spec
	if spec.Mode.Replicated == nil || spec.Mode.Replicated.Replicas == nil || *spec.Mode.Replicated.Replicas != *update.Replicas {
		return true
	}
	res := spec.TaskTemplate.Resources
	if res == nil || res.Limits == nil || res.Reservations == nil {
		return true
	}
	return res.Limits.NanoCPUs != update.Resources.CPULimit || res.Limits.MemoryBytes != update.Resources.MemoryLimit ||
		res.Reservations.NanoCPUs != update.Resources.CPUReservation ||
		res.Reservations.MemoryBytes != update.Resources.MemoryReservation
}

// femRunnerOff removes the services of fem_runner: the shared pool's, the exclusive ones' and fem_runner_cfd.
func femRunnerOff(pd *pt.PlatformData, dc *pt.DockerClient) error {
	names := []string{utils.FemRunnerServiceName, utils.FemCfdServiceName}
	for _, p := range pd.PlatformInfo.FemPools {
		names = append(names, utils.FemPoolServiceName(p.Name))
	}
	for _, name := range names {
		if err := removeFemRunnerService(dc, name); err != nil {
			return err
		}
	}
	return nil
}

func removeFemRunnerService(dc *pt.DockerClient, name string) error {
	svc, err := utils.GetSwarmServiceByName(dc, name)
	if err != nil || svc == nil {
		return nil
	}
	if err := dc.Cli.ServiceRemove(dc.Ctx, svc.ID); err != nil {
		return fmt.Errorf("error removing the %s service: %v", name, err)
	}
	return waitUntilServiceContainersAreGone(dc, name)
}

// refreshFemRunnerPlacement places the services of fem_runner again after a FEM worker joined or left: each pool on
// its FEM workers while it has one, else where the shared pool goes. Best effort: a running job of a replica that
// moves goes back to the queue.
func refreshFemRunnerPlacement(pd *pt.PlatformData, dc *pt.DockerClient, logger *log.Logger) {
	pools := map[string]string{utils.FemRunnerServiceName: services.FemSharedPool, utils.FemCfdServiceName: utils.FemCfdPool}
	for _, p := range pd.PlatformInfo.FemPools {
		pools[utils.FemPoolServiceName(p.Name)] = p.Name
	}
	for name, pool := range pools {
		service, _ := utils.GetSwarmServiceByName(dc, name)
		if service == nil {
			continue
		}
		constraints := services.FemPoolConstraints(pd.PlatformInfo.NodesData, pool)
		if slices.Equal(currentConstraints(service), constraints) {
			continue
		}
		logger.Printf("Placing %s...", name)
		placement := swarm.Placement{Constraints: constraints}
		if _, err := ServiceUpdate(pd, dc, service, name, ServiceUpdateOptions{Placement: &placement}); err != nil {
			logger.Printf("Warning: %s could not be placed again (run 'osi4iot service fem_runner on'): %v", name, err)
		}
	}
}

// SetFemPool adds an exclusive pool, or changes the one of that name ('osi4iot service fem_pool add|set'). With the
// platform running (and fem_runner on) its service is created or updated at once; otherwise only the state changes,
// and the next 'osi4iot run' deploys it. applied: it was done on the swarm.
func SetFemPool(pd *pt.PlatformData, dc *pt.DockerClient, p pt.FemPool) (applied bool, err error) {
	if err := utils.ValidateFemPool(p); err != nil {
		return false, err
	}
	pi := &pd.PlatformInfo
	previous := slices.Clone(pi.FemPools)
	if i := utils.FindFemPool(*pi, p.Name); i >= 0 {
		pi.FemPools[i] = p
	} else {
		pi.FemPools = append(pi.FemPools, p)
	}
	if dc != nil && pi.FemRunnerEnabled {
		if svc, _ := utils.GetSwarmServiceByName(dc, "auth_callout"); svc != nil {
			if err := ensureFemPoolService(pd, dc, p); err != nil {
				pi.FemPools = previous
				return false, err
			}
			applied = true
		}
	}
	if err := utils.WritePlatformDataToFile(pd); err != nil {
		return applied, fmt.Errorf("error writing platform data to file: %v", err)
	}
	return applied, nil
}

// RemoveFemPool removes an exclusive pool: its service, and it from the state. The FEM workers of the pool, if any,
// are left without work until they are given another pool or removed. The jobs that wait for it stay in FEM_JOBS (7
// days at most): its organizations must go back to the shared pool in admin_api.
func RemoveFemPool(pd *pt.PlatformData, dc *pt.DockerClient, name string) error {
	pi := &pd.PlatformInfo
	i := utils.FindFemPool(*pi, name)
	if i < 0 {
		return fmt.Errorf("there is no pool %q", name)
	}
	if dc != nil {
		if err := removeFemRunnerService(dc, utils.FemPoolServiceName(name)); err != nil {
			return err
		}
	}
	pi.FemPools = slices.Delete(pi.FemPools, i, i+1)
	if err := utils.WritePlatformDataToFile(pd); err != nil {
		return fmt.Errorf("error writing platform data to file: %v", err)
	}
	return nil
}
