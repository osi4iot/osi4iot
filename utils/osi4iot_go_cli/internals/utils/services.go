package utils

import (
	"context"
	"fmt"
	"math"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/charmbracelet/bubbles/table"
	"github.com/charmbracelet/lipgloss"
	"github.com/docker/docker/api/types"
	"github.com/docker/docker/api/types/filters"
	"github.com/docker/docker/api/types/network"
	"github.com/docker/docker/api/types/swarm"
	osi_types "github.com/osi4iot/osi4iot/utils/osi4iot/internals/types"
)

// ServiceUpdateProgress contains progress information for service updates
type ServiceUpdateProgress struct {
	Running      int
	Ready        int
	Preparing    int
	Failed       int
	Shutdown     int
	Total        int
	UpdateStatus string
	Message      string
	Old          int // running with an image other than that of the service
}

func FindServiceDataByName(pd *osi_types.PlatformData, serviceName string) (int, *osi_types.ServiceData, error) {
	for svcIdx, svcData := range pd.PlatformInfo.ServicesData {
		if svcData.ServiceName == serviceName {
			return svcIdx, &svcData, nil
		}
	}
	return -1, nil, fmt.Errorf("service data for '%s' not found", serviceName)
}

func GetScalableServices(pd *osi_types.PlatformData) []string {
	scalableServices := []string{
		"admin_api",
		"frontend",
		"nats",
		"auth_callout",
		"pipelines",
		"traefik",
	}

	if pd.PlatformInfo.UsePatroniTool {
		scalableServices = append(scalableServices, "patroni_admin", "patroni_metrics")
	}
	// each replica of Blender serves one turn of a conversation at a time
	if pd.PlatformInfo.BlenderEnabled {
		scalableServices = append(scalableServices, BlenderServiceName)
	}
	// each replica of fem_runner calculates one job at a time
	if pd.PlatformInfo.FemRunnerEnabled {
		scalableServices = append(scalableServices, FemRunnerServiceName)
	}
	// Only a cluster: a local deployment's Garage has replication
	// factor 1 and a single instance.
	if IsGarage(pd.PlatformInfo) && GarageReplicationFactor(pd.PlatformInfo) > 1 {
		scalableServices = append(scalableServices, GarageServiceName)
	}

	return scalableServices
}

func ServicesList(services []swarm.Service) {
	services = sortServicesByName(services)

	titleStyle := lipgloss.NewStyle().
		Bold(true).
		Foreground(lipgloss.Color("34")).
		Padding(1, 0)

	headerStyle := lipgloss.NewStyle().
		Bold(true).
		Foreground(lipgloss.Color("42")).
		Padding(0, 1)

	cellStyle := lipgloss.NewStyle().
		Padding(0, 1)

	selectedStyle := lipgloss.NewStyle().
		Foreground(lipgloss.Color(""))

	footerStyle := lipgloss.NewStyle().
		Foreground(lipgloss.Color("241")).
		Italic(true).
		Padding(1, 0)

	// Título
	fmt.Println(titleStyle.Render("🐳 OSI4IOT platform Services"))

	// Columnas
	columns := []table.Column{
		{Title: "ID", Width: 12},
		{Title: "NAME", Width: 20},
		{Title: "MODE", Width: 10},
		{Title: "REPLICAS", Width: 10},
		{Title: "IMAGE", Width: 40},
		{Title: "PORTS", Width: 40},
	}

	// Preparar filas
	rows := make([]table.Row, 0, len(services))
	for _, service := range services {
		shortID := service.ID
		if len(shortID) > 12 {
			shortID = shortID[:12]
		}

		name := service.Spec.Name
		if len(name) > 20 {
			name = name[:17] + "..."
		}

		mode := ""
		replicas := ""
		if service.Spec.Mode.Replicated != nil {
			mode = "replicated"
			if service.Spec.Mode.Replicated.Replicas != nil {
				replicas = fmt.Sprintf("%d", *service.Spec.Mode.Replicated.Replicas)
			}
		} else if service.Spec.Mode.Global != nil {
			mode = "global"
			replicas = "global"
		}

		image := service.Spec.TaskTemplate.ContainerSpec.Image
		if idx := strings.Index(image, "@sha256:"); idx != -1 {
			image = image[:idx]
		}
		if len(image) > 40 {
			image = image[:37] + "..."
		}

		ports := formatPorts(service.Endpoint.Ports)
		if len(ports) > 40 {
			ports = ports[:37] + "..."
		}

		rows = append(rows, table.Row{
			shortID, name, mode, replicas, image, ports,
		})
	}

	t := table.New(
		table.WithColumns(columns),
		table.WithRows(rows),
		table.WithHeight(len(rows)+1),
		table.WithFocused(false),
	)

	s := table.DefaultStyles()
	s.Header = headerStyle
	s.Cell = cellStyle
	s.Selected = selectedStyle
	t.SetStyles(s)

	// Renderizar tabla con borde
	tableView := lipgloss.NewStyle().
		BorderStyle(lipgloss.RoundedBorder()).
		BorderForeground(lipgloss.Color("240")).
		Padding(1, 2).
		Render(t.View())

	fmt.Println(tableView)

	// Footer
	fmt.Println(footerStyle.Render(fmt.Sprintf("Total services: %d", len(services))))

}

// ResourcesText says what a service reserves and the most it may use: a zero is a service without reservation or limit.
func ResourcesText(r *swarm.ResourceRequirements) (reserved, limit string) {
	text := func(nanoCPUs, memory int64) string {
		cpu, mem := "no CPU", "no memory"
		if nanoCPUs > 0 {
			cpu = fmt.Sprintf("%.2f CPUs", float64(nanoCPUs)/1e9)
		}
		if memory > 0 {
			mem = fmt.Sprintf("%.0f MB", float64(memory)/(1<<20))
		}
		if nanoCPUs <= 0 && memory <= 0 {
			return "none"
		}
		return cpu + ", " + mem
	}
	reserved, limit = "none", "none"
	if r != nil && r.Reservations != nil {
		reserved = text(r.Reservations.NanoCPUs, r.Reservations.MemoryBytes)
	}
	if r != nil && r.Limits != nil {
		limit = text(r.Limits.NanoCPUs, r.Limits.MemoryBytes)
	}
	return reserved, limit
}

func InspectService(pd *osi_types.PlatformData, service *swarm.Service, networks []network.Summary) error {
	titleStyle := lipgloss.NewStyle().
		Bold(true).
		Foreground(lipgloss.Color("34"))
		//Padding(1, 0)

	labelStyle := lipgloss.NewStyle().
		Bold(true).
		//Foreground(lipgloss.Color("42")).
		Foreground(lipgloss.Color("")).
		Width(10)

	boldStyle := lipgloss.NewStyle().
		Foreground(lipgloss.Color("")).
		Bold(true)

	valueStyle := lipgloss.NewStyle().
		Foreground(lipgloss.Color(""))

	sectionStyle := lipgloss.NewStyle().
		Bold(true).
		Foreground(lipgloss.Color("34")).
		Underline(true).
		Padding(1, 0, 0, 0)

	// Title
	fmt.Println(titleStyle.Render(fmt.Sprintf("\n🔍 Service Details: %s", service.Spec.Name)))

	// Basic Information
	fmt.Println(sectionStyle.Render("Basic Information"))
	fmt.Printf("%s %s\n", labelStyle.Render("Name:"), valueStyle.Render(service.Spec.Name))
	fmt.Printf("%s %s\n", labelStyle.Render("ID:"), valueStyle.Render(service.ID))
	fmt.Printf("%s %s\n", labelStyle.Render("Created:"), valueStyle.Render(service.CreatedAt.Format("2006-01-02 15:04:05")))
	fmt.Printf("%s %s\n", labelStyle.Render("Updated:"), valueStyle.Render(service.UpdatedAt.Format("2006-01-02 15:04:05")))

	// Container
	fmt.Println(sectionStyle.Render("Container"))
	image := service.Spec.TaskTemplate.ContainerSpec.Image
	if idx := strings.Index(image, "@sha256:"); idx != -1 {
		fmt.Printf("%s %s\n", labelStyle.Render("Image:"), valueStyle.Render(image[:idx]))
		fmt.Printf("%s %s\n", labelStyle.Render("Digest:"), valueStyle.Render(image[idx+1:]))
	} else {
		fmt.Printf("%s %s\n", labelStyle.Render("Image:"), valueStyle.Render(image))
	}

	// Deployment
	fmt.Println(sectionStyle.Render("Deployment"))
	if service.Spec.Mode.Replicated != nil {
		fmt.Printf("%s %s\n", labelStyle.Render("Mode:"), valueStyle.Render("Replicated"))
		if service.Spec.Mode.Replicated.Replicas != nil {
			fmt.Printf("%s %s\n", labelStyle.Render("Replicas:"), valueStyle.Render(fmt.Sprintf("%d", *service.Spec.Mode.Replicated.Replicas)))
		}
	} else if service.Spec.Mode.Global != nil {
		fmt.Printf("%s %s\n", labelStyle.Render("Mode:"), valueStyle.Render("Global"))
	}

	// Ports
	if len(service.Endpoint.Ports) > 0 {
		fmt.Println(sectionStyle.Render("Ports"))
		for idx, port := range service.Endpoint.Ports {
			portInfo := fmt.Sprintf("*:%d -> %d/%s", port.PublishedPort, port.TargetPort, port.Protocol)
			if port.PublishMode != "" {
				portInfo += fmt.Sprintf(" (mode: %s)", port.PublishMode)
			}
			portIdx := fmt.Sprintf("Port %d:", idx+1)
			fmt.Printf("%s %s\n", labelStyle.Render(portIdx), valueStyle.Render(portInfo))
		}
	}

	// Resources
	fmt.Println(sectionStyle.Render("Resources"))
	reserved, limit := ResourcesText(service.Spec.TaskTemplate.Resources)
	fmt.Printf("%s %s\n", labelStyle.Render("Reserved:"), valueStyle.Render(reserved))
	fmt.Printf("%s %s\n", labelStyle.Render("Limit:"), valueStyle.Render(limit))

	// Environment Variables
	if len(service.Spec.TaskTemplate.ContainerSpec.Env) > 0 {
		fmt.Println(sectionStyle.Render("Environment Variables"))
		for idx, env := range service.Spec.TaskTemplate.ContainerSpec.Env {
			envIdx := fmt.Sprintf("Env %d:", idx+1)
			fmt.Printf("%s %s\n", labelStyle.Render(envIdx), valueStyle.Render(env))
		}
	}

	// Mounts (Mounts/Volumes)
	if len(service.Spec.TaskTemplate.ContainerSpec.Mounts) > 0 {
		fmt.Println(sectionStyle.Render("Mounts"))
		for idx, mount := range service.Spec.TaskTemplate.ContainerSpec.Mounts {
			mountIdx := fmt.Sprintf("Mount %d:", idx+1)
			mountInfo := fmt.Sprintf("%s -> %s (type: %s)", mount.Source, mount.Target, mount.Type)
			if mount.ReadOnly {
				mountInfo += " [read-only]"
			}
			fmt.Printf("%s %s\n", labelStyle.Render(mountIdx), valueStyle.Render(mountInfo))
		}
	}

	// Networks
	if len(networks) > 0 {
		fmt.Println(sectionStyle.Render("Networks"))
		for idx, network := range networks {
			networkIdx := fmt.Sprintf("Network %d:", idx+1)
			fmt.Printf("%s Name: %s, ID: %s \n",
				boldStyle.Render(networkIdx),
				network.Name,
				network.ID,
			)
		}
	}

	// // Labels
	// if len(service.Spec.Labels) > 0 {
	// 	fmt.Println(sectionStyle.Render("Labels"))
	// 	for key, value := range service.Spec.Labels {
	// 		fmt.Printf("  %s = %s\n", labelStyle.Render(key), valueStyle.Render(value))
	// 	}
	// }

	// Placement Constraints
	if len(service.Spec.TaskTemplate.Placement.Constraints) > 0 {
		fmt.Println(sectionStyle.Render("Placement Constraints"))
		for _, constraint := range service.Spec.TaskTemplate.Placement.Constraints {
			fmt.Printf("  %s\n", valueStyle.Render(constraint))
		}
	}

	fmt.Println()
	return nil
}

func sortServicesByName(services []swarm.Service) []swarm.Service {
	sort.Slice(services, func(i, j int) bool {
		return services[i].Spec.Name < services[j].Spec.Name
	})
	return services
}

func formatPorts(ports []swarm.PortConfig) string {
	if len(ports) == 0 {
		return "-"
	}

	var portStrings []string
	for _, port := range ports {
		if port.PublishedPort > 0 {
			portStrings = append(portStrings,
				fmt.Sprintf("*:%d->%d/%s", port.PublishedPort, port.TargetPort, port.Protocol))
		}
	}

	if len(portStrings) == 0 {
		return "-"
	}

	return strings.Join(portStrings, ", ")
}

func GetServiceReplicas(pd *osi_types.PlatformData, serviceName string) int {
	_, svcData, err := FindServiceDataByName(pd, serviceName)
	if err != nil {
		return 1
	}

	if svcData.Replicas < 1 {
		return 1
	}

	return svcData.Replicas
}

func GetServiceImage(pd *osi_types.PlatformData, serviceName string, defaultImage string) string {
	_, svcData, err := FindServiceDataByName(pd, serviceName)
	if err != nil {
		return defaultImage
	}
	if svcData.Image == "" {
		return defaultImage
	}

	return svcData.Image
}

// MonitorServiceUpdateWithProgressBar monitors both scaling and rolling updates
// It shows progress for new replicas, updated replicas, and failed tasks
func MonitorServiceUpdateWithProgressBar(dc *osi_types.DockerClient, serviceID string, targetReplicas uint64, isUpdate bool) error {
	ticker := time.NewTicker(500 * time.Millisecond)
	defer ticker.Stop()

	timeout := time.After(10 * time.Minute)
	var allRunningStableSince time.Time
	const stableThreshold = 5 * time.Second

	progressStyle := lipgloss.NewStyle().Foreground(lipgloss.Color("34"))
	successStyle := lipgloss.NewStyle().Foreground(lipgloss.Color("40"))
	warningStyle := lipgloss.NewStyle().Foreground(lipgloss.Color("214"))
	errorStyle := lipgloss.NewStyle().Foreground(lipgloss.Color("196"))

	barWidth := 30
	fmt.Println("")
	ctx := context.Background()

	updateStarted := false

	// Función helper para limpiar la línea
	clearLine := func() {
		fmt.Print("\r\033[K") // \r mueve al inicio, \033[K borra hasta el final de la línea
	}

	for {
		select {
		case <-timeout:
			fmt.Println()
			return fmt.Errorf("timeout waiting for service update to complete")
		case <-ticker.C:
			service, _, err := dc.Cli.ServiceInspectWithRaw(ctx, serviceID, types.ServiceInspectOptions{})
			if err != nil {
				fmt.Println()
				return fmt.Errorf("failed to inspect service: %w", err)
			}

			if isUpdate && service.UpdateStatus != nil {
				if !updateStarted {
					updateStarted = true
				}
			}

			taskFilters := filters.NewArgs()
			taskFilters.Add("service", serviceID)
			taskFilters.Add("desired-state", "running")

			tasks, err := dc.Cli.TaskList(ctx, types.TaskListOptions{
				Filters: taskFilters,
			})
			if err != nil {
				fmt.Println()
				return fmt.Errorf("failed to list tasks: %w", err)
			}

			progress := analyzeTaskProgress(tasks, targetReplicas)
			progress.Old = oldTasks(tasks, service)

			// Scaling to zero is a legitimate target (the patroni
			// restore stops every node before clearing its volumes),
			// and it made this divide by zero. With no tasks left that
			// is 0/0 = NaN, which slips past the > 1.0 clamp because
			// every comparison with NaN is false, and int(NaN) is
			// undefined — in practice a large negative, which is what
			// made strings.Repeat panic.
			//
			// Progress towards zero is measured the other way round:
			// done when nothing is left running.
			var progressPercent float64
			if targetReplicas == 0 {
				if progress.Running == 0 {
					progressPercent = 1.0
				}
			} else {
				progressPercent = float64(progress.Running) / float64(targetReplicas)
			}

			if progressPercent > 1.0 || math.IsNaN(progressPercent) {
				progressPercent = 1.0
			}
			if progressPercent < 0 {
				progressPercent = 0
			}

			filled := int(progressPercent * float64(barWidth))
			filled = min(max(filled, 0), barWidth)
			bar := strings.Repeat("█", filled) + strings.Repeat("░", barWidth-filled)

			var statusMsg, coloredBar string
			if progress.Failed > 0 {
				coloredBar = errorStyle.Render(bar)
				statusMsg = errorStyle.Render("ERROR")
			} else if progress.Preparing > 0 {
				coloredBar = warningStyle.Render(bar)
				statusMsg = warningStyle.Render("UPDATING")
			} else if uint64(progress.Running) == targetReplicas {
				coloredBar = successStyle.Render(bar)
				statusMsg = successStyle.Render("COMPLETE")
			} else {
				coloredBar = progressStyle.Render(bar)
				statusMsg = progressStyle.Render("PROGRESS")
			}

			percentage := int(progressPercent * 100)
			status := fmt.Sprintf("%s [%s] %d%% | %s | Running: %d/%d",
				statusMsg,
				coloredBar,
				percentage,
				buildTaskStats(progress),
				progress.Running,
				targetReplicas,
			)

			allStable := uint64(progress.Running) == targetReplicas &&
				progress.Preparing == 0 &&
				progress.Failed == 0 &&
				progress.Old == 0

			if allStable {
				if allRunningStableSince.IsZero() {
					allRunningStableSince = time.Now()
				}
			} else {
				allRunningStableSince = time.Time{} // Reset timer if not all running or if there are preparing/failed tasks
			}

			complete := isUpdateComplete(progress, targetReplicas, service, isUpdate, allRunningStableSince, stableThreshold)
			if isUpdate && service.UpdateStatus != nil {
				status += " | Update: " + updateLabel(service.UpdateStatus.State, complete)
			}

			// Clear line and write new status
			clearLine()
			fmt.Print(status)

			if complete {
				fmt.Println()
				if progress.Failed > 0 {
					return fmt.Errorf("service update completed with %d failed tasks", progress.Failed)
				}
				return nil
			}

			if progress.Failed > 0 && progress.Running+progress.Preparing == 0 {
				fmt.Println()
				return fmt.Errorf("all tasks failed to start")
			}

			if isUpdate && service.UpdateStatus != nil {
				if service.UpdateStatus.State == swarm.UpdateStatePaused {
					fmt.Println()
					return fmt.Errorf("service update paused: %s", service.UpdateStatus.Message)
				}
				if service.UpdateStatus.State == swarm.UpdateStateRollbackCompleted {
					fmt.Println()
					return fmt.Errorf("service update rolled back: %s", service.UpdateStatus.Message)
				}
			}
		}
	}
}

func analyzeTaskProgress(tasks []swarm.Task, targetReplicas uint64) ServiceUpdateProgress {
	progress := ServiceUpdateProgress{
		Total: int(targetReplicas),
	}

	for _, task := range tasks {
		switch task.Status.State {
		case swarm.TaskStateRunning:
			progress.Running++
			if task.Status.ContainerStatus != nil && task.Status.ContainerStatus.ContainerID != "" {
				progress.Ready++
			}
		case swarm.TaskStatePreparing, swarm.TaskStateAssigned, swarm.TaskStateAccepted, swarm.TaskStateNew, swarm.TaskStateStarting:
			progress.Preparing++
		case swarm.TaskStateFailed, swarm.TaskStateRejected:
			progress.Failed++
		case swarm.TaskStateShutdown, swarm.TaskStateComplete, swarm.TaskStateOrphaned, swarm.TaskStateRemove:
			progress.Shutdown++
		}
	}

	return progress
}

func buildTaskStats(progress ServiceUpdateProgress) string {
	stats := []string{}

	if progress.Preparing > 0 {
		stats = append(stats, fmt.Sprintf("Preparing: %d", progress.Preparing))
	}
	if progress.Failed > 0 {
		stats = append(stats, fmt.Sprintf("Failed: %d", progress.Failed))
	}

	if len(stats) == 0 {
		return "All tasks ready"
	}

	return strings.Join(stats, " | ")
}

// oldTasks is how many running tasks still have an image other than that of the service: those that a rolling update has
// yet to replace
func oldTasks(tasks []swarm.Task, service swarm.Service) int {
	spec := service.Spec.TaskTemplate.ContainerSpec
	if spec == nil {
		return 0
	}
	old := 0
	for _, task := range tasks {
		if task.Status.State == swarm.TaskStateRunning && task.Spec.ContainerSpec != nil && task.Spec.ContainerSpec.Image != spec.Image {
			old++
		}
	}
	return old
}

// updateLabel is the state of an update as it is shown. The swarm says "updating" until it stops watching the new tasks
// (Monitor of the update config, 20 s or more), when they have been running for a while and the wait is over.
func updateLabel(state swarm.UpdateState, complete bool) string {
	if complete || state == swarm.UpdateStateCompleted {
		return "updated"
	}
	return string(state)
}

func isUpdateComplete(
	progress ServiceUpdateProgress,
	targetReplicas uint64,
	service swarm.Service,
	isUpdate bool,
	stableSince time.Time,
	stableThreshold time.Duration,
) bool {
	runningComplete := uint64(progress.Running) == targetReplicas
	noTransitional := progress.Preparing == 0
	noFailed := progress.Failed == 0

	if isUpdate && service.UpdateStatus != nil {
		if service.UpdateStatus.State == swarm.UpdateStateCompleted {
			return runningComplete && noFailed
		}

		// Fix: usar el timer externo en lugar de CompletedAt,
		// que Docker no setea en estado "updating"
		if service.UpdateStatus.State == swarm.UpdateStateUpdating &&
			runningComplete && noTransitional && noFailed &&
			!stableSince.IsZero() &&
			time.Since(stableSince) > stableThreshold {
			return true
		}

		return false
	}

	return runningComplete && noTransitional && noFailed
}

// MonitorServiceScaleWithProgressBar is a wrapper for backward compatibility
// It monitors simple scaling operations (not updates)
func MonitorServiceScaleWithProgressBar(dc *osi_types.DockerClient, serviceID string, targetReplicas uint64) error {
	return MonitorServiceUpdateWithProgressBar(dc, serviceID, targetReplicas, false)
}

// MonitorServiceRollingUpdate monitors a service rolling update with detailed progress
func MonitorServiceRollingUpdate(dc *osi_types.DockerClient, serviceID string, targetReplicas uint64) error {
	return MonitorServiceUpdateWithProgressBar(dc, serviceID, targetReplicas, true)
}

func GetSwarmServiceByName(dc *osi_types.DockerClient, serviceName string) (*swarm.Service, error) {
	filterArgs := filters.NewArgs()
	filterArgs.Add("label", "app=osi4iot")
	filterArgs.Add("name", serviceName)
	services, err := dc.Cli.ServiceList(dc.Ctx, types.ServiceListOptions{
		Filters: filterArgs,
	})
	if err != nil {
		return nil, fmt.Errorf("error listing services: %v", err)
	}

	if len(services) == 0 {
		return nil, fmt.Errorf("service %s not found", serviceName)
	}

	return &services[0], nil
}

// hasKnownPrefix checks if name starts with any of the known keys
func HasKnownPrefix(name string, knownKeys []string) bool {
	for _, key := range knownKeys {
		if strings.HasPrefix(name, key+"_") || name == key {
			return true
		}
	}
	return false
}

func GetAllServiceNames(pd *osi_types.PlatformData) []string {
	excluded := make(map[string]struct{}, len(pd.PlatformInfo.ExcludedServices))
	for _, name := range pd.PlatformInfo.ExcludedServices {
		excluded[name] = struct{}{}
	}

	pi := pd.PlatformInfo
	if !IsGarage(pi) {
		excluded[GarageServiceName] = struct{}{}
		excluded[GarageWebUIServiceName] = struct{}{}
	}

	existArmArchNodes := false
	for _, node := range pi.NodesData {
		if node.NodeArch == "aarch64" {
			existArmArchNodes = true
			break
		}
	}

	numSwarmNodes := len(pi.NodesData)
	deploymentLocation := pi.DeploymentLocation
	if numSwarmNodes <= 1 || existArmArchNodes || deploymentLocation != "On-premise cluster deployment" {
		excluded["keepalived"] = struct{}{}
	}

	deploymentMode := pi.DeploymentMode
	if deploymentMode == "production" {
		excluded["pgadmin4"] = struct{}{}
	}
	if !pi.BlenderEnabled {
		excluded[BlenderServiceName] = struct{}{}
	}
	if !pi.FemRunnerEnabled {
		excluded[FemRunnerServiceName] = struct{}{}
	}

	serviceNames := make([]string, 0, len(pi.ServicesData))
	for _, svcData := range pi.ServicesData {
		if _, isExcluded := excluded[svcData.ServiceName]; isExcluded {
			continue
		}

		if svcData.ServiceName == "nats" {
			for i := 1; i <= svcData.Replicas; i++ {
				serviceNames = append(serviceNames, fmt.Sprintf("nats%d", i))
			}
			continue
		}

		// One service per Garage instance; the ServicesData entry holds
		// the family's image and resources.
		if svcData.ServiceName == GarageServiceName {
			for _, inst := range GarageInstancesSorted(pi) {
				serviceNames = append(serviceNames, GarageInstanceServiceName(inst.ID))
			}
			continue
		}

		serviceNames = append(serviceNames, svcData.ServiceName)
	}

	return serviceNames
}

func GetDefaultServicesDataMap(pd *osi_types.PlatformData) map[string]osi_types.ServiceData {
	pi := pd.PlatformInfo
	messagingSvcCpus := strings.Split(pi.MessagingSvcResources, "-")[0]
	messagingSvcCpusFloat, _ := strconv.ParseFloat(messagingSvcCpus[0:len(messagingSvcCpus)-3], 64)
	messagingSvcCpus_025 := fmt.Sprintf("%.2fCPU", 0.25*messagingSvcCpusFloat)
	iotStorageDataSvcCpus := strings.Split(pi.IotDataStorageSvcResources, "-")[0]
	adminDataStorageSvcCpus := strings.Split(pi.AdminDataStorageSvcResources, "-")[0]
	uiSvcCpus := strings.Split(pi.UiSvcResources, "-")[0]
	uiSvcCpusFloat, _ := strconv.ParseFloat(uiSvcCpus[0:len(uiSvcCpus)-3], 64)
	uiSvcCpus_050 := fmt.Sprintf("%.2fCPU", 0.50*uiSvcCpusFloat)
	pipelinesSvcCpus := strings.Split(pi.PipelinesSvcResources, "-")[0]

	messagingSvcMem := strings.Split(pi.MessagingSvcResources, "-")[1]
	messagingSvcMemFloat, _ := strconv.ParseFloat(messagingSvcMem[0:len(messagingSvcMem)-2], 64)
	messagingSvcMem_025 := fmt.Sprintf("%.2fMb", 0.25*messagingSvcMemFloat)
	iotDataStorageSvcMem := strings.Split(pi.IotDataStorageSvcResources, "-")[1]
	adminDataStorageSvcMem := strings.Split(pi.AdminDataStorageSvcResources, "-")[1]
	uiSvcMem := strings.Split(pi.UiSvcResources, "-")[1]
	uiSvcMemFloat, _ := strconv.ParseFloat(uiSvcMem[0:len(uiSvcMem)-2], 64)
	uiSvcMem_050 := fmt.Sprintf("%.2fMb", 0.50*uiSvcMemFloat)
	pipelinesSvcMem := strings.Split(pi.PipelinesSvcResources, "-")[1]
	defaultNumNatsReplicas := Max(pi.DefaultNumOfNatsReplicas, 1)

	defaultServicesDataMap := map[string]osi_types.ServiceData{
		"admin_api": {
			ServiceName: "admin_api",
			Image:       "ghcr.io/osi4iot/admin_api_nats:2.0.52",
			Replicas:    1,
			Cpu:         uiSvcCpus,
			Memory:      uiSvcMem,
		},
		"frontend": {
			ServiceName: "frontend",
			Image:       "ghcr.io/osi4iot/frontend_nats:2.0.78",
			Replicas:    1,
			Cpu:         uiSvcCpus,
			Memory:      uiSvcMem,
		},
		"nats": {
			ServiceName: "nats",
			Image:       "ghcr.io/osi4iot/nats:2.15.2-alpine",
			Replicas:    defaultNumNatsReplicas,
			Cpu:         messagingSvcCpus,
			Memory:      messagingSvcMem,
		},
		"auth_callout": {
			ServiceName: "auth_callout",
			Image:       "ghcr.io/osi4iot/auth_callout:2.0.6",
			Replicas:    1,
			Cpu:         messagingSvcCpus_025,
			Memory:      messagingSvcMem_025,
		},
		"pipelines": {
			ServiceName: "pipelines",
			Image:       "ghcr.io/osi4iot/pipelines:2.0.49",
			Replicas:    pi.DefaultNumPipelinesInstances,
			Cpu:         pipelinesSvcCpus,
			Memory:      pipelinesSvcMem,
		},
		"traefik": {
			ServiceName: "traefik",
			Image:       "ghcr.io/osi4iot/traefik_go_cli:v3.6",
			Replicas:    1,
			Cpu:         uiSvcCpus,
			Memory:      uiSvcMem,
		},
		"system_manager": {
			ServiceName: "system_manager",
			Image:       "ghcr.io/osi4iot/system_manager:2.0.1",
			Replicas:    1,
			Cpu:         "0.125CPU",
			Memory:      "100Mb",
		},
		BlenderServiceName:   DefaultBlenderServiceData(),
		FemRunnerServiceName: DefaultFemRunnerServiceData(),
		"pgadmin4": {
			ServiceName: "pgadmin4",
			Image:       "ghcr.io/osi4iot/pgadmin4:2026-07-30-1",
			Replicas:    1,
			Cpu:         uiSvcCpus_050,
			Memory:      uiSvcMem_050,
		},
		GarageServiceName: {
			ServiceName: GarageServiceName,
			Image:       DefaultGarageImage,
			Replicas:    1,
			Cpu:         adminDataStorageSvcCpus,
			Memory:      iotDataStorageSvcMem,
		},
		GarageWebUIServiceName: {
			ServiceName: GarageWebUIServiceName,
			Image:       DefaultGarageWebUIImage,
			// One: it keeps logins in an in-memory session store, so a
			// second replica would log users out at random.
			Replicas: 1,
			Cpu:      "0.10CPU",
			Memory:   "64Mb",
		},
		"keepalived": {
			ServiceName: "keepalived",
			Image:       "ghcr.io/osi4iot/keepalived:latest",
			Replicas:    1,
			Cpu:         "0.25CPU",
			Memory:      "250Mb",
		},
	}

	if pi.UsePatroniTool {
		// ── Patroni HA clusters replace the legacy single-node services ───────
		// HAProxy sits in front of both clusters and routes writes/reads.
		defaultServicesDataMap["haproxy_patroni"] = osi_types.ServiceData{
			ServiceName: "haproxy_patroni",
			Image:       "ghcr.io/osi4iot/haproxy:2.8-alpine",
			Replicas:    2,
			Cpu:         messagingSvcCpus_025,
			Memory:      messagingSvcMem_025,
		}

		// Admin cluster nodes — one entry per node
		numAdminNodes := Max(pi.NumPatroniAdminNodes, 1)
		for i := 1; i <= numAdminNodes; i++ {
			name := fmt.Sprintf("patroni_admin%d", i)
			replicas, _ := findServiceReplicasByName(pd, name)
			defaultServicesDataMap[name] = osi_types.ServiceData{
				ServiceName: name,
				Image:       "ghcr.io/osi4iot/patroni_admin:18.4-alpine3.24-2",
				Replicas:    replicas,
				Cpu:         adminDataStorageSvcCpus,
				Memory:      adminDataStorageSvcMem,
			}
		}

		// Metrics cluster nodes — one entry per node
		numMetricsNodes := Max(pi.NumPatroniMetricsNodes, 1)
		for i := 1; i <= numMetricsNodes; i++ {
			name := fmt.Sprintf("patroni_metrics%d", i)
			replicas, _ := findServiceReplicasByName(pd, name)
			defaultServicesDataMap[name] = osi_types.ServiceData{
				ServiceName: name,
				Image:       "ghcr.io/osi4iot/patroni_metrics:2.29.1-pg18-3",
				Replicas:    replicas,
				Cpu:         iotStorageDataSvcCpus,
				Memory:      iotDataStorageSvcMem,
			}
		}
	} else {
		// ── Legacy single-node databases ──────────────────────────────────────
		defaultServicesDataMap["postgres"] = osi_types.ServiceData{
			ServiceName: "postgres",
			Image:       "ghcr.io/osi4iot/postgres:18.4-alpine-1",
			Replicas:    1,
			Cpu:         adminDataStorageSvcCpus,
			Memory:      adminDataStorageSvcMem,
		}
		defaultServicesDataMap["timescaledb"] = osi_types.ServiceData{
			ServiceName: "timescaledb",
			Image:       "ghcr.io/osi4iot/timescaledb:2.27.0-pg18-3",
			Replicas:    1,
			Cpu:         iotStorageDataSvcCpus,
			Memory:      iotDataStorageSvcMem,
		}
	}

	return defaultServicesDataMap
}

func findServiceReplicasByName(pd *osi_types.PlatformData, serviceName string) (int, error) {
	servicesData := pd.PlatformInfo.ServicesData
	for _, svcData := range servicesData {
		if svcData.ServiceName == serviceName {
			return svcData.Replicas, nil
		}
	}
	return 1, fmt.Errorf("service data for '%s' not found", serviceName)
}

// NatsReplicaPortOffset is how far a replica's HOST-PUBLISHED ports are
// shifted from the defaults (4222, 8222, 9001, 1883).
//
// NATS publishes in host mode, so two replicas on one host cannot both
// take 4222. That happens only in a single-node swarm (local
// deployments): in a cluster every replica is pinned to its own worker
// by its nats_N label, and ValidatePlacement keeps the replica count
// within the number of workers.
//
// It concerns clients reaching NATS through the host (browsers, external
// devices) only. Inside the swarm every replica listens on the defaults.
// NatsStreamReplicas is how many copies the platform keeps of each
// JetStream stream with numNatsServers NATS servers: 1 on a single server
// (no cluster), 3 on a cluster of 3 or more — more copies than 3 only
// cost writes, a 3-copy stream already survives losing a server.
func NatsStreamReplicas(numNatsServers int) int {
	if numNatsServers <= 1 {
		return 1
	}
	return Min(numNatsServers, 3)
}

func NatsReplicaPortOffset(pd *osi_types.PlatformData, replica, numReplicas int) int {
	if len(pd.PlatformInfo.NodesData) == 1 && numReplicas > 1 {
		return replica - 1
	}
	return 0
}
