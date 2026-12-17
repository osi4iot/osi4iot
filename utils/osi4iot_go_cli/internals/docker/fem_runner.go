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
			err = femRunnerOff(dc)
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
	config := secrets.CreateFemRunnerConfigSecret(pd, utils.GetServiceReplicas(pd, "nats"))
	if existing, _ := utils.GetSwarmServiceByName(dc, utils.FemRunnerServiceName); existing != nil {
		if err := replaceSecret(pd, dc, existing, utils.FemRunnerServiceName, secrets.FemRunnerSecretKey, config); err != nil {
			return fmt.Errorf("error updating fem_runner: %v", err)
		}
		// read again: the secret update changed its version
		if existing, _ = utils.GetSwarmServiceByName(dc, utils.FemRunnerServiceName); existing != nil {
			if err := placeFemRunner(pd, dc, existing); err != nil {
				return fmt.Errorf("error placing fem_runner: %v", err)
			}
		}
		return nil
	}
	id, err := secrets.CreateSecret(dc, &config)
	if err != nil {
		return err
	}
	sd := pt.SwarmData{
		Secrets:  map[string]pt.Secret{secrets.FemRunnerSecretKey: {ID: id, Name: config.Name}},
		Networks: map[string]pt.Network{},
	}
	for _, name := range []string{"internal_net", "nats_network"} {
		net, err := networks.GetNetworkByName(dc, name)
		if err != nil || net == nil {
			return fmt.Errorf("the network %s is not in the swarm: %v", name, err)
		}
		sd.Networks[name] = *net
	}
	svc := services.FemRunnerService(pd, sd, resources.NewSvcResourcesMap(pd)[utils.FemRunnerServiceName], resources.GetNodeRoleNumMap(pd))
	if err := CreateSwarmService(dc, svc); err != nil {
		return fmt.Errorf("error creating the fem_runner service: %v", err)
	}
	return nil
}

func femRunnerOff(dc *pt.DockerClient) error {
	svc, err := utils.GetSwarmServiceByName(dc, utils.FemRunnerServiceName)
	if err != nil || svc == nil {
		return nil
	}
	if err := dc.Cli.ServiceRemove(dc.Ctx, svc.ID); err != nil {
		return fmt.Errorf("error removing the fem_runner service: %v", err)
	}
	return waitUntilServiceContainersAreGone(dc, utils.FemRunnerServiceName)
}

// refreshFemRunnerPlacement places fem_runner again after a FEM worker joined or left: on the FEM workers while there
// is one, on the Platform workers (or the managers) once the last one is gone. Best effort: a running job of a replica
// that moves goes back to the queue.
func refreshFemRunnerPlacement(pd *pt.PlatformData, dc *pt.DockerClient, logger *log.Logger) {
	service, _ := utils.GetSwarmServiceByName(dc, utils.FemRunnerServiceName)
	if service == nil {
		return
	}
	logger.Printf("Placing fem_runner...")
	if err := placeFemRunner(pd, dc, service); err != nil {
		logger.Printf("Warning: fem_runner could not be placed again (run 'osi4iot service fem_runner on'): %v", err)
	}
}

// placeFemRunner moves the service to where FemRunnerConstraints says, if it is not there.
func placeFemRunner(pd *pt.PlatformData, dc *pt.DockerClient, service *swarm.Service) error {
	constraints := services.FemRunnerConstraints(resources.GetNodeRoleNumMap(pd))
	var current []string
	if service.Spec.TaskTemplate.Placement != nil {
		current = service.Spec.TaskTemplate.Placement.Constraints
	}
	if slices.Equal(current, constraints) {
		return nil
	}
	placement := swarm.Placement{Constraints: constraints}
	_, err := ServiceUpdate(pd, dc, service, utils.FemRunnerServiceName, ServiceUpdateOptions{Placement: &placement})
	return err
}
