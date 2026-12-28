package cmd

import (
	"github.com/spf13/cobra"

	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/docker"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/utils"
)

var subCmdNodeResources = &cobra.Command{
	Use:     "resources",
	Aliases: []string{"usage"},
	Short:   "Show the CPU and RAM used, reserved and allowed on each node",
	Long: "Lists the CPUs and the RAM of every node of the swarm with, for each of them:\n\n" +
		"  USED      what the whole machine is using now, also outside the platform (the CPU, during a second)\n" +
		"  RESERVED  what its tasks reserve: Swarm places a task only where its reservation fits\n" +
		"  LIMITS    the most its tasks may use. It may pass 100%: then, if all of them ask for it at once, " +
		"they share the CPU equally; with the RAM, the node could run out of it\n\n" +
		"Each with its share of the node and, with several nodes, their total. The services without a limit " +
		"are named below the table. The usage is read in a container of the platform on each node: it is not " +
		"known (?) for a node that is down, or where none runs.\n\n" +
		"Change them with 'osi4iot service resources'.",
	Args: cobra.NoArgs,
	Run: func(cmd *cobra.Command, args []string) {
		pd, dc := nodeContext()
		nodes, err := docker.ListNodeResources(pd, dc)
		if err != nil {
			exitWithError(err.Error())
			return
		}
		rows := make([]utils.NodeResourcesRow, len(nodes))
		for i, node := range nodes {
			rows[i] = nodeResourcesRowFor(node)
		}
		utils.NodeResourcesList(rows)
	},
}

func nodeResourcesRowFor(node docker.NodeResources) utils.NodeResourcesRow {
	row := utils.NodeResourcesRow{
		Node: node.View.Platform.NodeLabel,
		Role: node.View.PlatformRole(),
		CPU: utils.ResourceAmounts{
			Total: float64(node.NanoCPUs) / 1e9, Used: float64(node.UsedNanoCPUs) / 1e9,
			Reserved: float64(node.Reserved.NanoCPUs) / 1e9, Limit: float64(node.Limits.NanoCPUs) / 1e9,
			NoLimit: node.NoCPULimit, Unknown: node.UsageErr != nil,
		},
		RAM: utils.ResourceAmounts{
			Total: float64(node.MemoryBytes), Used: float64(node.UsedMemoryBytes),
			Reserved: float64(node.Reserved.MemoryBytes), Limit: float64(node.Limits.MemoryBytes),
			NoLimit: node.NoMemoryLimit, Unknown: node.UsageErr != nil,
		},
	}
	if row.Node == "" {
		row.Node = node.View.Hostname()
	}
	if row.Role == "" {
		row.Role = node.View.SwarmRole()
	}
	if node.UsageErr != nil {
		row.Note = node.UsageErr.Error()
	}
	return row
}

func init() { cmdNode.AddCommand(subCmdNodeResources) }
