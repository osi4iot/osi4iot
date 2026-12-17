package docker

import (
	"fmt"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/services"
	"strings"

	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/resources"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/types"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/utils"
)

func nodesConfiguration(pd *types.PlatformData) error {
	err := installUFWOnNodes(pd)
	if err != nil {
		return fmt.Errorf("error installing UFW on nodes: %w", err)
	}

	err = installRexRayPlugin(pd)
	if err != nil {
		return fmt.Errorf("error installing RexRay plugin on nodes: %w", err)
	}

	return nil
}

func installUFWOnNodes(pd *types.PlatformData) error {
	pi := pd.PlatformInfo
	deploymentLocation := pi.DeploymentLocation
	numSwarmNodes := len(pi.NodesData)

	if deploymentLocation == "On-premise cluster deployment" && numSwarmNodes > 1 {
		spinnerDone := make(chan bool)
		spinnerMsg := "Intalling UFW on nodes..."
		endMsg := "UFW installed on all nodes"
		utils.Spinner(spinnerMsg, endMsg, spinnerDone)

		// Run as the node's user over SSH, without a terminal: what needs root
		// goes through sudo, which must not ask for a password (the user of
		// add_osi4iot_user.sh). A firewall already active is the site's own:
		// its rules are left as they are (often narrower than these, by
		// network) and only reported. Otherwise the rules are added first and
		// the firewall enabled last, and set -e stops before enabling it if
		// any of them fails: never a firewall up without SSH and Swarm.
		ufwScript := func(ports []string) string {
			allow := ""
			for _, port := range ports {
				allow += fmt.Sprintf("sudo ufw allow %s\n", port)
			}
			return `#!/bin/bash
set -e
if ! sudo -n true 2>/dev/null; then
	echo "the user $(id -un) needs sudo without a password on this node (e.g. /etc/sudoers.d/$(id -un): $(id -un) ALL=(ALL:ALL) NOPASSWD: ALL)" >&2
	exit 1
fi
if ! dpkg-query -W -f='${Status}' ufw 2>/dev/null | grep -q "ok installed"; then
	sudo DEBIAN_FRONTEND=noninteractive apt-get update -y </dev/null
	sudo DEBIAN_FRONTEND=noninteractive apt-get install -y ufw </dev/null
fi
if sudo ufw status | grep -q "^Status: active"; then
	echo "UFW_ALREADY_ACTIVE"
	exit 0
fi
` + allow + `sudo ufw --force enable
`
		}
		swarmPorts := []string{"2377/tcp", "7946/tcp", "7946/udp", "4789/udp"}
		managerScript := ufwScript(append([]string{"22/tcp", "80/tcp", "443/tcp"}, swarmPorts...))
		platformWorkerScript := ufwScript(append([]string{"22/tcp", "1883/tcp", "8883/tcp", "9001/tcp"}, swarmPorts...))

		nodesData := pi.NodesData
		nodeSripts := []utils.NodeScript{}
		// a node of no known role gets no script (before, an empty one: run on
		// the IP "", so the whole step failed) and is told
		skipped := []string{}
		for _, node := range nodesData {
			var script string
			switch strings.TrimSpace(node.NodeRole) {
			case "Manager":
				script = managerScript
			case "Platform worker", "Pipelines worker", "FEM worker":
				script = platformWorkerScript
			default:
				skipped = append(skipped, fmt.Sprintf("%s (%s, role %q)", node.NodeHostName, node.NodeIP, node.NodeRole))
				continue
			}
			nodeSripts = append(nodeSripts, utils.NodeScript{Node: node, Script: script, Args: []string{}})
		}
		if len(skipped) > 0 {
			fmt.Printf("\nUFW is not configured on these nodes, as their role is neither Manager nor Platform worker: %s\n", strings.Join(skipped, ", "))
		}
		responses, err := utils.RunScriptInNodes(pd, nodeSripts)
		if err != nil {
			spinnerDone <- false
			return err
		}
		spinnerDone <- true
		kept := 0
		for _, resp := range responses {
			if strings.Contains(resp, "UFW_ALREADY_ACTIVE") {
				kept++
			}
		}
		if kept > 0 {
			fmt.Printf("UFW was already active on %d node(s): their rules have been left as they are. "+
				"Make sure that they allow 2377/tcp, 7946/tcp, 7946/udp and 4789/udp between the nodes (Docker Swarm), "+
				"and the platform's ports (managers: 80/tcp, 443/tcp; platform workers: 1883/tcp, 8883/tcp, 9001/tcp).\n", kept)
		}
	}

	return nil
}

func addNodesLabels(pd *types.PlatformData) error {
	pi := pd.PlatformInfo
	spinnerDone := make(chan bool)
	spinnerMsg := "Adding node labels"
	endMsg := "Node labels added successfully"
	utils.Spinner(spinnerMsg, endMsg, spinnerDone)

	deploymentLocation := pi.DeploymentLocation
	docker, err := GetManagerDC()
	if err != nil {
		spinnerDone <- false
		return fmt.Errorf("error getting docker client: %v", err)
	}

	swarmNodesMap, err := getSwarmNodesMap(docker)
	if err != nil {
		spinnerDone <- false
		return fmt.Errorf("error creating swarm nodes map: %w", err)
	}

	// Garage instances first: their labels are written below, and the
	// first time this runs on a platform they do not exist yet. Saved at
	// once — an instance's identity handed to Swarm but not written down
	// would be regenerated, and its volumes would no longer match it.
	garageChanged, err := utils.EnsureGarageInstances(&pd.PlatformInfo)
	if err != nil {
		spinnerDone <- false
		return fmt.Errorf("error planning the Garage instances: %w", err)
	}
	if garageChanged {
		utils.SyncGarageServiceData(pd)
		if err := utils.WritePlatformDataToFile(pd); err != nil {
			spinnerDone <- false
			return fmt.Errorf("error saving the Garage instances: %w", err)
		}
	}
	// Which nodes can lend their GPU to Swarm tasks. Written into
	// NodesData before pi is re-read, so the label loop below and the
	// pipelines service spec see the same answer.
	detectNodeGPUs(pd)

	pi = pd.PlatformInfo
	garageLabels := map[string][]string{}
	for _, inst := range pi.GarageInstances {
		garageLabels[inst.NodeIP] = append(garageLabels[inst.NodeIP], utils.GarageInstanceLabel(inst.ID))
	}

	nodesData := pi.NodesData
	usesPlacementLabels := resources.UsesPlacementLabels(pd)

	// Refused before anything is written. Labelling only the first two
	// of three replicas leaves the third pinned to a label nobody
	// carries, and that failure is invisible: the service simply sits
	// with a pending task.
	if err := resources.ValidatePlacement(pd); err != nil {
		spinnerDone <- false
		return err
	}

	// The workers' NATS/Patroni numbers, decided before any label is
	// touched: kept where they are, only free numbers handed out (see
	// pinned_labels.go for why they must not be positional).
	assigned := map[string]map[string]int{} // service -> node IP -> number
	if usesPlacementLabels {
		var workers []string
		labelsNow := map[string]map[string]string{}
		// GPU workers get no NATS/Patroni number: see types.PinnedWorkers.
		pinnedHosts := types.PinnedWorkerIPs(nodesData)
		for _, node := range nodesData {
			if !pinnedHosts[node.NodeIP] {
				continue
			}
			if swarmNode, ok := swarmNodesMap[node.NodeIP]; ok {
				workers = append(workers, node.NodeIP)
				labelsNow[node.NodeIP] = swarmNode.Spec.Labels
			}
		}
		for _, t := range pinnedTargets(pd) {
			assigned[t.family.service] = assignPinnedIDs(workers,
				currentPinnedIDs(t.family, workers, labelsNow))
		}
	}

	// Highest priority to the first manager, so the floating IP has a
	// deterministic holder. The list is extended rather than indexed
	// blindly: a fourth manager used to panic here.
	priorityIndex := 0

	for _, node := range nodesData {
		swarmNode, ok := swarmNodesMap[node.NodeIP]
		if !ok {
			spinnerDone <- false
			return fmt.Errorf("node %s is in the state file but not in the swarm, "+
				"so its placement labels cannot be set", node.NodeIP)
		}
		spec := swarmNode.Spec
		if spec.Labels == nil {
			spec.Labels = make(map[string]string)
		}

		// Cleared on EVERY node and on every run, before anything is
		// assigned. Removing the last worker from a platform has to
		// remove its nats_1 and admin-id too, and a node that changed
		// role must not keep the labels of the role it had.
		for key := range spec.Labels {
			if strings.HasPrefix(key, "nats_") ||
				strings.HasPrefix(key, "admin-id") ||
				strings.HasPrefix(key, "metrics-id") {
				delete(spec.Labels, key)
			}
			if _, isGarage := utils.GarageInstanceIDFromService(key); isGarage {
				delete(spec.Labels, key)
			}
		}
		delete(spec.Labels, "platform_worker")
		delete(spec.Labels, "pipelines_worker")
		delete(spec.Labels, "fem_worker")
		delete(spec.Labels, "fem_pool")

		// GPU, on any role: a manager-only cluster can have GPUs too.
		delete(spec.Labels, GPULabel)
		if node.NodeGPU != "" {
			spec.Labels[GPULabel] = node.NodeGPU
		}

		// Garage instances, on whatever role their node has (managers on
		// a platform without workers) and in every deployment: an
		// instance is pinned to its volumes, always.
		for _, label := range garageLabels[node.NodeIP] {
			spec.Labels[label] = "true"
		}

		switch node.NodeRole {
		case "Manager":
			priority := "0"
			if deploymentLocation == "On-premise cluster deployment" {
				priority = keepalivedPriority(priorityIndex)
				priorityIndex++
			}
			spec.Labels["KEEPALIVED_PRIORITY"] = priority

		case "Pipelines worker":
			// pipelines runs here, and nothing else of the platform (the
			// other services ask for platform_worker)
			spec.Labels["pipelines_worker"] = "true"

		case "FEM worker":
			// the replicas of the shared pool of fem_runner run here, and nothing else of the platform
			spec.Labels["fem_worker"] = "true"
			spec.Labels["fem_pool"] = services.FemNodePool(node)

		case "Platform worker":
			spec.Labels["platform_worker"] = "true"

			// Skipped entirely when the platform pins nothing: with no
			// workers the services run on the managers unconstrained,
			// and with a local deployment there is one node running
			// everything. Writing the labels anyway would describe a
			// placement scheme nothing consults.
			if !usesPlacementLabels {
				break
			}

			for _, t := range pinnedTargets(pd) {
				if id, ok := assigned[t.family.service][node.NodeIP]; ok {
					t.family.write(spec.Labels, id)
				}
			}
		}

		if err := docker.Cli.NodeUpdate(docker.Ctx, swarmNode.ID, swarmNode.Version, spec); err != nil {
			spinnerDone <- false
			return fmt.Errorf("error updating node %s: %w", node.NodeIP, err)
		}
	}

	spinnerDone <- true
	return nil
}

// keepalivedPriority returns the VRRP priority for the nth manager.
//
// Descending, so the first manager listed holds the floating IP in
// steady state and the others take over in order. Managers past the
// list get the lowest priority instead of an index out of range, which
// is what the old fixed three-element slice did with a fourth manager.
func keepalivedPriority(index int) string {
	priorities := []string{"300", "200", "100"}
	if index < len(priorities) {
		return priorities[index]
	}
	return "50"
}
