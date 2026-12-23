package services

import (
	"fmt"
	"maps"
	"slices"
	"time"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/mount"
	"github.com/docker/docker/api/types/swarm"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/resources"
	pt "github.com/osi4iot/osi4iot/utils/osi4iot/internals/types"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/utils"
)

// ServiceBuilder encapsulates common logic for creating swarm services.
// It uses functional options to configure the service spec.
type ServiceBuilder struct {
	svc pt.Service
	sd  pt.SwarmData
	pd  *pt.PlatformData
}

// NewService initializes a builder with a mandatory name.
func NewService(name string, pd *pt.PlatformData, sd pt.SwarmData) *ServiceBuilder {
	stopGracePeriod := 20 * time.Second

	return &ServiceBuilder{
		svc: pt.Service{
			Name: name,
			Annotations: swarm.Annotations{
				Name: name,
				Labels: map[string]string{
					"app":          "osi4iot",
					"service_type": name,
				},
			},
			TaskTemplate: swarm.TaskSpec{
				ContainerSpec: &swarm.ContainerSpec{
					Labels: map[string]string{
						"app": "osi4iot",
					},
					Env: []string{
						fmt.Sprintf("TZ=%s", pd.PlatformInfo.DefaultTimeZone),
					},
					StopGracePeriod: &stopGracePeriod,
				},
				Resources: &swarm.ResourceRequirements{
					Limits: &swarm.Limit{
						NanoCPUs:    0,
						MemoryBytes: 0,
					},
					Reservations: &swarm.Resources{
						NanoCPUs:    0,
						MemoryBytes: 0,
					},
				},
				Placement: &swarm.Placement{
					Constraints: []string{},
				},
				Networks: []swarm.NetworkAttachmentConfig{},
			},
			EndpointSpec: &swarm.EndpointSpec{
				Mode: swarm.ResolutionModeVIP,
			},
			Mode: swarm.ServiceMode{
				Replicated: &swarm.ReplicatedService{
					Replicas: func(v uint64) *uint64 { return &v }(1),
				},
			},
			UpdateConfig: &swarm.UpdateConfig{
				Parallelism:     1,
				Delay:           5 * time.Second,
				FailureAction:   swarm.UpdateFailureActionRollback,
				Monitor:         20 * time.Second,
				MaxFailureRatio: 0.2,
				Order:           "start-first",
			},
			RollbackConfig: &swarm.UpdateConfig{
				Parallelism:     1,
				Delay:           5 * time.Second,
				FailureAction:   swarm.UpdateFailureActionContinue,
				Monitor:         20 * time.Second,
				MaxFailureRatio: 0.2,
				Order:           "start-first",
			},
		},
		sd: sd,
		pd: pd,
	}
}

// WithAnnotationsLabels sets the service annotations labels.
func (b *ServiceBuilder) WithAnnotationsLabels(labels map[string]string) *ServiceBuilder {
	maps.Copy(b.svc.Annotations.Labels, labels)
	return b
}

// WithNetworks sets the service networks.
func (b *ServiceBuilder) WithNetworks(networks []swarm.NetworkAttachmentConfig) *ServiceBuilder {
	// b.svc.Networks = networks
	b.svc.TaskTemplate.Networks = append(b.svc.TaskTemplate.Networks, networks...)
	return b
}

// WithImage sets the service image.
func (b *ServiceBuilder) WithImage(image string) *ServiceBuilder {
	b.svc.TaskTemplate.ContainerSpec.Image = image
	return b
}

// WithCommand sets the service command.
func (b *ServiceBuilder) WithCommand(cmd []string) *ServiceBuilder {
	b.svc.TaskTemplate.ContainerSpec.Command = cmd
	return b
}

// WithEnv sets the service environment variables.
func (b *ServiceBuilder) WithEnv(envVars []string) *ServiceBuilder {
	for _, envVar := range envVars {
		if envVar == "" {
			continue
		}
		b.svc.TaskTemplate.ContainerSpec.Env = append(b.svc.TaskTemplate.ContainerSpec.Env, envVar)
	}
	return b
}

// WithMounts sets the service mounts.
func (b *ServiceBuilder) WithMounts(m []mount.Mount) *ServiceBuilder {
	b.svc.TaskTemplate.ContainerSpec.Mounts = labelVolumeMounts(m, b.svc.Name, b.pd)
	return b
}

// labelVolumeMounts attaches the platform's labels to every volume
// mount that doesn't already carry VolumeOptions.
//
// Docker creates a volume automatically when a service mounts one that
// does not exist on that node — and an auto-created volume has NO
// labels. Since volume labels are immutable, that volume is then
// invisible to RemoveSwarmVolumes' app=osi4iot filter forever, and
// `osi4iot delete` leaves it behind. It is easy to hit: any time a task
// is placed on a node before CreateVolume has run there, or after
// someone removes a volume by hand.
//
// Setting the labels in the mount spec means Docker applies them when
// it auto-creates, so the volume is deletable no matter who created it.
// Doing it here rather than at each call site is deliberate: every
// service goes through WithMounts, so none can be forgotten.
//
// Only Labels are set, not DriverConfig. An auto-created volume gets
// the local driver regardless, which for an EBS-backed deployment is
// already wrong — but it is wrong today too, and making it deletable is
// a separate improvement from making it correct.
func labelVolumeMounts(mounts []mount.Mount, serviceName string, pd *pt.PlatformData) []mount.Mount {
	if pd == nil {
		return mounts
	}

	out := make([]mount.Mount, len(mounts))
	copy(out, mounts)
	for i := range out {
		if out[i].Type != mount.TypeVolume || out[i].VolumeOptions != nil {
			continue
		}
		out[i].VolumeOptions = &mount.VolumeOptions{
			Labels: map[string]string{
				"app":        "osi4iot",
				"service":    serviceName,
				"domainName": pd.PlatformInfo.DomainName,
			},
		}
	}
	return out
}

// WithResources sets the service resource limits.
func (b *ServiceBuilder) WithResources(cpus, mem int64) *ServiceBuilder {
	b.svc.TaskTemplate.Resources.Reservations.MemoryBytes = mem
	b.svc.TaskTemplate.Resources.Reservations.NanoCPUs = cpus
	b.svc.TaskTemplate.Resources.Limits.MemoryBytes = mem
	b.svc.TaskTemplate.Resources.Limits.NanoCPUs = cpus
	return b
}

// WithBurstableResources sets CPU/memory reservations (the guaranteed
// minimum Swarm uses for placement/bin-packing) separately from limits
// (the hard cgroup cap actually enforced at runtime).
//
// Use this instead of WithResources for services that sit mostly idle but
// need to burst well above their steady-state usage briefly — typically
// at startup (importing a large codebase, JIT/bytecode compilation, etc.)
// — without either reserving that peak capacity permanently (wasting
// cluster capacity at rest) or being CFS-throttled during the burst
// itself, which can turn a few seconds of real work into minutes.
func (b *ServiceBuilder) WithBurstableResources(reservedCPUs, reservedMem, limitCPUs, limitMem int64) *ServiceBuilder {
	b.svc.TaskTemplate.Resources.Reservations.NanoCPUs = reservedCPUs
	b.svc.TaskTemplate.Resources.Reservations.MemoryBytes = reservedMem
	b.svc.TaskTemplate.Resources.Limits.NanoCPUs = limitCPUs
	b.svc.TaskTemplate.Resources.Limits.MemoryBytes = limitMem
	return b
}

// WithMode sets the service mode.
func (b *ServiceBuilder) WithMode(mode swarm.ServiceMode) *ServiceBuilder {
	b.svc.Mode = mode
	return b
}

// WithModeGlobal sets the service mode to global.
func (b *ServiceBuilder) WithModeGlobal() *ServiceBuilder {
	b.svc.Mode = swarm.ServiceMode{Global: &swarm.GlobalService{}}
	return b
}

// WithModeReplicated sets the service mode to replicated.
func (b *ServiceBuilder) WithModeReplicated(replicas *uint64) *ServiceBuilder {
	b.svc.Mode = swarm.ServiceMode{Replicated: &swarm.ReplicatedService{Replicas: replicas}}
	return b
}

// WithHealthCheck sets the service health check.
func (b *ServiceBuilder) WithHealthCheck(commands []string) *ServiceBuilder {
	b.svc.TaskTemplate.ContainerSpec.Healthcheck = &container.HealthConfig{
		Test:          commands,
		Interval:      time.Duration(10 * time.Second),
		Timeout:       time.Duration(1 * time.Second),
		Retries:       3,
		StartInterval: time.Duration(10 * time.Second),
	}
	return b
}

// WithHealthConfig sets a complete, ready-made health check — for services
// whose check is also re-applied outside this builder (see
// NatsHealthCheck), so both places use the very same definition.
func (b *ServiceBuilder) WithHealthConfig(hc *container.HealthConfig) *ServiceBuilder {
	b.svc.TaskTemplate.ContainerSpec.Healthcheck = hc
	return b
}

func (b *ServiceBuilder) WithHealthCheckOptions(
	commands []string,
	interval, timeout, startPeriod time.Duration,
	retries int,
) *ServiceBuilder {
	b.svc.TaskTemplate.ContainerSpec.Healthcheck = &container.HealthConfig{
		Test:        commands,
		Interval:    interval,
		Timeout:     timeout,
		Retries:     retries,
		StartPeriod: startPeriod,
	}
	return b
}

// WithHealthCheckStartInterval makes Docker check every `interval` during
// the first `startPeriod` of a task, instead of waiting a whole Interval
// for the first check. The first success ends the start period. Swarm
// adds a task to its service's VIP and DNS only once it is healthy, so
// this is how long a restarted task stays unreachable by name. Call it
// after WithHealthCheck / WithHealthCheckOptions.
func (b *ServiceBuilder) WithHealthCheckStartInterval(startPeriod, interval time.Duration) *ServiceBuilder {
	if hc := b.svc.TaskTemplate.ContainerSpec.Healthcheck; hc != nil {
		hc.StartPeriod = startPeriod
		hc.StartInterval = interval
	}
	return b
}

// WithRestartPolicy sets the service restart policy.
func (b *ServiceBuilder) WithRestartPolicy(delay time.Duration, condition swarm.RestartPolicyCondition) *ServiceBuilder {
	b.svc.TaskTemplate.RestartPolicy = &swarm.RestartPolicy{
		Condition:   condition,
		Delay:       durationPtr(delay),
		MaxAttempts: nil,
	}
	return b
}

// WithDNSRoundRobin resolves the service name (and its aliases) to the
// IPs of its healthy tasks instead of a virtual IP. Several services
// sharing an alias then answer together, and a stopped task drops out of
// DNS — where a VIP would keep answering for a service with no tasks.
// Published ports must be host-mode with it.
func (b *ServiceBuilder) WithDNSRoundRobin() *ServiceBuilder {
	b.svc.EndpointSpec.Mode = swarm.ResolutionModeDNSRR
	return b
}

// WithPorts sets the service ports.
func (b *ServiceBuilder) WithPorts(ports []swarm.PortConfig) *ServiceBuilder {
	b.svc.EndpointSpec.Ports = append(b.svc.EndpointSpec.Ports, ports...)
	return b
}

// WithPlacement sets the service placement constraints.
func (b *ServiceBuilder) WithPlacement(constraints []string) *ServiceBuilder {
	for _, constraint := range constraints {
		if constraint == "" {
			continue
		}
		b.svc.TaskTemplate.Placement.Constraints = append(b.svc.TaskTemplate.Placement.Constraints, constraint)
	}
	return b
}

// WithPlacementPreferences adds spread preferences: Swarm then balances
// the tasks across the values of each descriptor (e.g. "node.labels.gpu"),
// nodes without the label counting as one more group.
func (b *ServiceBuilder) WithPlacementPreferences(spreadDescriptors []string) *ServiceBuilder {
	for _, descriptor := range spreadDescriptors {
		if descriptor == "" {
			continue
		}
		b.svc.TaskTemplate.Placement.Preferences = append(b.svc.TaskTemplate.Placement.Preferences,
			swarm.PlacementPreference{Spread: &swarm.SpreadOver{SpreadDescriptor: descriptor}})
	}
	return b
}

// WithUpdateConfig sets the service update configuration.
func (b *ServiceBuilder) WithUpdateConfig(updateConfig *swarm.UpdateConfig) *ServiceBuilder {
	b.svc.UpdateConfig = updateConfig
	return b
}

// WithRollbackConfig sets the service rollback configuration.
func (b *ServiceBuilder) WithRollbackConfig(rollbackConfig *swarm.UpdateConfig) *ServiceBuilder {
	b.svc.RollbackConfig = rollbackConfig
	return b
}

// WithSecrets sets the service secrets.
func (b *ServiceBuilder) WithSecrets(secrets []*swarm.SecretReference) *ServiceBuilder {
	b.svc.TaskTemplate.ContainerSpec.Secrets = secrets
	return b
}

// WithCaCertSecrets sets the service CA certificate secrets.
func (b *ServiceBuilder) WithCaCertSecrets(path string) *ServiceBuilder {
	domainCaCertSecret := &swarm.SecretReference{
		File: &swarm.SecretReferenceFileTarget{
			Name: path,
			UID:  "0",
			GID:  "0",
			Mode: 0444,
		},
		SecretID:   b.sd.Secrets["iot_platform_ca_cert"].ID,
		SecretName: b.sd.Secrets["iot_platform_ca_cert"].Name,
	}
	b.svc.TaskTemplate.ContainerSpec.Secrets = append(b.svc.TaskTemplate.ContainerSpec.Secrets, domainCaCertSecret)
	return b
}

// WithHostname sets the service hostname.
func (b *ServiceBuilder) WithHostname(hostname string) *ServiceBuilder {
	b.svc.TaskTemplate.ContainerSpec.Hostname = hostname
	return b
}

// WithArgs sets the service arguments.
func (b *ServiceBuilder) WithArgs(args []string) *ServiceBuilder {
	b.svc.TaskTemplate.ContainerSpec.Args = args
	return b
}

// WithUser sets the service user.
func (b *ServiceBuilder) WithUser(user string) *ServiceBuilder {
	b.svc.TaskTemplate.ContainerSpec.User = user
	return b
}

// WithConfigs sets the service configs.
func (b *ServiceBuilder) WithConfigs(configs []*swarm.ConfigReference) *ServiceBuilder {
	b.svc.TaskTemplate.ContainerSpec.Configs = configs
	return b
}

func (b *ServiceBuilder) WithStopSignal(signal string) *ServiceBuilder {
	b.svc.TaskTemplate.ContainerSpec.StopSignal = signal
	return b
}

func (b *ServiceBuilder) WithStopGracePeriod(duration time.Duration) *ServiceBuilder {
	b.svc.TaskTemplate.ContainerSpec.StopGracePeriod = &duration
	return b
}

// WithUpdateOrder sets the order ("start-first" or "stop-first") of the
// rolling updates and rollbacks, keeping the rest of the update config.
func (b *ServiceBuilder) WithUpdateOrder(order string) *ServiceBuilder {
	if order == "" {
		return b
	}
	if b.svc.UpdateConfig != nil {
		b.svc.UpdateConfig.Order = order
	}
	if b.svc.RollbackConfig != nil {
		b.svc.RollbackConfig.Order = order
	}
	return b
}

// WithStatefulUpdateConfig switches this service to a stop-first rolling
// update. Use it for every service with a persistent volume.
func (b *ServiceBuilder) WithStatefulUpdateConfig(monitor time.Duration) *ServiceBuilder {
	b.svc.UpdateConfig = &swarm.UpdateConfig{
		Parallelism:     1,
		Delay:           5 * time.Second,
		FailureAction:   swarm.UpdateFailureActionPause,
		Monitor:         monitor,
		MaxFailureRatio: 0,
		Order:           "stop-first",
	}
	b.svc.RollbackConfig = &swarm.UpdateConfig{
		Parallelism:     1,
		Delay:           5 * time.Second,
		FailureAction:   swarm.UpdateFailureActionContinue,
		Monitor:         monitor,
		MaxFailureRatio: 0,
		Order:           "stop-first",
	}
	return b
}

// WithGlobal sets the service to global mode.
func (b *ServiceBuilder) WithGlobal() *ServiceBuilder {
	b.svc.Mode = swarm.ServiceMode{Global: &swarm.GlobalService{}}
	return b
}

func (b *ServiceBuilder) Build() pt.Service { return b.svc }

func durationPtr(d time.Duration) *time.Duration {
	return &d
}

// GenerateServices creates a map of services based on the platform data and swarm data.
// It not includes nodered service
func GenerateServices(pd *pt.PlatformData, sd pt.SwarmData) map[string]pt.Service {
	svcResourcesMap := resources.NewSvcResourcesMap(pd)
	nodeRoleNumMap := resources.GetNodeRoleNumMap(pd)

	services := map[string]pt.Service{
		"traefik":      TraefikService(pd, sd, svcResourcesMap["traefik"]),
		"admin_api":    AdminApiService(pd, sd, svcResourcesMap["admin_api"], nodeRoleNumMap),
		"frontend":     FrontendService(pd, sd, svcResourcesMap["frontend"], nodeRoleNumMap),
		"grafana":      GrafanaService(pd, sd, svcResourcesMap["grafana"]),
		"pipelines":    PipelinesService(pd, sd, svcResourcesMap["pipelines"], nodeRoleNumMap),
		"auth_callout": AuthCalloutService(pd, sd, svcResourcesMap["auth_callout"], nodeRoleNumMap),
		"vector":       VectorService(pd, sd, svcResourcesMap["vector"]),
	}

	if pd.PlatformInfo.UsePatroniTool {
		services["haproxy_patroni"] = HaproxyPatroniService(pd, sd, svcResourcesMap["haproxy_patroni"])
		maps.Copy(services, PatroniAdminServices(pd, sd, svcResourcesMap["patroni_admin"]))
		maps.Copy(services, PatroniMetricsServices(pd, sd, svcResourcesMap["patroni_metrics"]))
	} else {
		services["postgres"] = PostgresService(pd, sd, svcResourcesMap["postgres"], nodeRoleNumMap)
		services["timescaledb"] = TimescaledbService(pd, sd, svcResourcesMap["timescaledb"], nodeRoleNumMap)
	}

	pi := pd.PlatformInfo
	numNatsReplicas := utils.GetServiceReplicas(pd, "nats")
	for replica := 1; replica <= numNatsReplicas; replica++ {
		serviceName := fmt.Sprintf("nats%d", replica)
		services[serviceName] = NatsService(replica, numNatsReplicas, pd, sd, svcResourcesMap["nats"], nodeRoleNumMap)
	}

	existArmArchNodes := false
	for _, node := range pi.NodesData {
		if node.NodeArch == "aarch64" {
			existArmArchNodes = true
			break
		}
	}
	// No grafana_renderer: it rendered Grafana's legacy alert images and
	// panel PNGs. The platform's alarms and notifications are sent by
	// pipelines, so it is no longer deployed.

	if utils.IsGarage(pi) {
		primary, _ := utils.GaragePrimaryInstance(pi)
		for _, inst := range pi.GarageInstances {
			services[utils.GarageInstanceServiceName(inst.ID)] = GarageService(pd, sd,
				svcResourcesMap[utils.GarageServiceName], inst, inst.ID == primary.ID, true)
		}
		services[utils.GarageWebUIServiceName] = GarageWebUIService(pd, sd,
			svcResourcesMap[utils.GarageWebUIServiceName])
	}

	numSwarmNodes := len(pi.NodesData)
	deploymentLocation := pi.DeploymentLocation
	if numSwarmNodes > 1 && !existArmArchNodes && deploymentLocation == "On-premise cluster deployment" {
		services["keepalived"] = KeepalivedService(pd, sd, svcResourcesMap["keepalived"])
	}

	deploymentMode := pi.DeploymentMode
	if deploymentMode == "development" {
		services["pgadmin4"] = Pgadmin4Service(pd, sd, svcResourcesMap["pgadmin4"], nodeRoleNumMap)
	}

	services["system_manager"] = SystemManagerService(pd, sd, svcResourcesMap["system_manager"])

	if pi.BlenderEnabled {
		services[utils.BlenderServiceName] = BlenderService(pd, sd, svcResourcesMap[utils.BlenderServiceName], nodeRoleNumMap)
	}
	if pi.FemRunnerEnabled {
		services[utils.FemRunnerServiceName] = FemRunnerService(pd, sd, svcResourcesMap[utils.FemRunnerServiceName])
		for _, p := range pi.FemPools {
			services[utils.FemPoolServiceName(p.Name)] = FemPoolService(pd, sd, p)
		}
		if utils.FemCfdOn(pi) {
			services[utils.FemCfdServiceName] = FemCfdService(pd, sd, svcResourcesMap[utils.FemCfdServiceName])
		}
	}

	// GPU nodes are kept for pipelines (see gpu_placement.go).
	applyGpuAvoidance(services, pd)

	filteredServices := map[string]pt.Service{}
	for name, svc := range services {
		excluded := slices.Contains(pd.PlatformInfo.ExcludedServices, name)
		if !excluded {
			filteredServices[name] = svc
		}
	}

	return filteredServices
}
