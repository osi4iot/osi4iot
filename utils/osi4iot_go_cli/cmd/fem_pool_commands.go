package cmd

import (
	"fmt"
	"os"
	"text/tabwriter"

	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/data"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/docker"
	pt "github.com/osi4iot/osi4iot/utils/osi4iot/internals/types"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/utils"
	"github.com/spf13/cobra"
)

var subCmdServiceFemPool = &cobra.Command{
	Use:   "fem_pool [add|set|remove NAME]",
	Short: "List, add, change or remove the exclusive pools of fem_runner",
	Long: `The exclusive pools of fem_runner (docs/fem_runner.md, 6.4): each one is a service
fem_runner_<name>, with the image of fem_runner, whose replicas take only the jobs of
the organizations that use it. Which ones do is set in admin_api (the setting femPool
of the organization, by the platform administrator); the others use the shared pool.

An organization of an exclusive pool runs at once up to half of its replicas (all of
them when it is the only organization of the pool), and each group a quarter, at least
one; admin_api can lower them for each organization.

  (none)       lists the pools
  add NAME     adds a pool: 1 replica of 4 CPUs and 8 GB, jobs of 24 h at most, by default
  set NAME     changes what the flags given say
  remove NAME  removes the pool and its service; its organizations must go back to the
               shared pool in admin_api (their jobs wait for it in the queue, 7 days at most)

  --replicas N      jobs calculated at once
  --cpus C          CPUs of each replica (reserved: a replica uses them all)
  --memory-mb M     memory of each replica, in MB
  --max-seconds S   the longest a job may take

A pool runs on its own FEM workers ('osi4iot node add --role "FEM worker" --fem-pool
NAME') when it has any, and otherwise where the shared pool runs. Pools are deployed
only while fem_runner is on ('osi4iot service fem_runner on'). With the platform stopped
the change is stored and used by the next 'osi4iot run'.

Examples:
  osi4iot service fem_pool
  osi4iot service fem_pool add acme --replicas 4 --cpus 16 --memory-mb 65536
  osi4iot service fem_pool set acme --replicas 8
  osi4iot service fem_pool remove acme
`,
	Args: cobra.RangeArgs(0, 2),
	Run: func(cmd *cobra.Command, args []string) {
		pd := data.GetData()
		if len(args) == 0 {
			listFemPools(pd)
			return
		}
		if len(args) != 2 {
			exitWithError("Give the action (add, set or remove) and the name of the pool")
		}
		action, name := args[0], args[1]
		dc, _ := docker.GetManagerDC() // nil with the platform stopped: only the state is updated
		i := utils.FindFemPool(pd.PlatformInfo, name)
		switch action {
		case "add", "set":
			p := pt.FemPool{Name: name, Replicas: 1, CPUs: utils.DefaultFemPoolCPUs, MemoryMB: utils.DefaultFemPoolMemoryMB,
				MaxSeconds: utils.DefaultFemPoolMaxSeconds}
			if action == "add" && i >= 0 {
				exitWithError(fmt.Sprintf("There is already a pool %q: use set to change it", name))
			}
			if action == "set" {
				if i < 0 {
					exitWithError(fmt.Sprintf("There is no pool %q: use add", name))
				}
				p = pd.PlatformInfo.FemPools[i]
			}
			flags := cmd.Flags()
			if flags.Changed("replicas") {
				p.Replicas, _ = flags.GetInt("replicas")
			}
			if flags.Changed("cpus") {
				p.CPUs, _ = flags.GetFloat64("cpus")
			}
			if flags.Changed("memory-mb") {
				p.MemoryMB, _ = flags.GetInt("memory-mb")
			}
			if flags.Changed("max-seconds") {
				p.MaxSeconds, _ = flags.GetInt("max-seconds")
			}
			applied, err := docker.SetFemPool(pd, dc, p)
			if err != nil {
				exitWithError(fmt.Sprintf("Error with the pool %s: %v", name, err))
			}
			msg := fmt.Sprintf("Pool %s: %d replicas of %g CPUs and %d MB, jobs of %d s at most", name, p.Replicas, p.CPUs,
				p.MemoryMB, p.MaxSeconds)
			switch {
			case applied:
			case !pd.PlatformInfo.FemRunnerEnabled:
				msg += "; it will run when fem_runner is on"
			default:
				msg += "; it will run the next time the platform runs"
			}
			fmt.Println(utils.StyleOKMsg.Render(msg))
			if action == "add" {
				fmt.Printf("Its organizations: femPool = %q in admin_api (PUT /fem_runner_settings/<orgId>, platform administrator)\n", name)
			}
		case "remove":
			if i < 0 {
				exitWithError(fmt.Sprintf("There is no pool %q", name))
			}
			if yes, _ := cmd.Flags().GetBool("yes"); !yes &&
				!confirm(fmt.Sprintf("Remove the pool %s? The jobs it is calculating go back to the queue and wait", name)) {
				return
			}
			if err := docker.RemoveFemPool(pd, dc, name); err != nil {
				exitWithError(fmt.Sprintf("Error removing the pool %s: %v", name, err))
			}
			fmt.Println(utils.StyleOKMsg.Render(fmt.Sprintf("Pool %s removed; move its organizations to the shared pool in admin_api (femPool = \"\")", name)))
		default:
			exitWithError(fmt.Sprintf("Unknown action '%s': use add, set or remove", action))
		}
	},
}

func listFemPools(pd *pt.PlatformData) {
	pi := pd.PlatformInfo
	if !pi.FemRunnerEnabled {
		fmt.Println("fem_runner is off: no pool runs ('osi4iot service fem_runner on')")
	}
	if len(pi.FemPools) == 0 {
		fmt.Println("No exclusive pools: every organization uses the shared pool")
		return
	}
	nodes := map[string]int{}
	for _, node := range pi.NodesData {
		if node.NodeRole == "FEM worker" && node.NodeFemPool != "" {
			nodes[node.NodeFemPool]++
		}
	}
	w := tabwriter.NewWriter(os.Stdout, 0, 0, 2, ' ', 0)
	fmt.Fprintln(w, "POOL\tSERVICE\tREPLICAS\tCPUS\tMEMORY MB\tMAX SECONDS\tFEM WORKERS")
	for _, p := range pi.FemPools {
		fmt.Fprintf(w, "%s\t%s\t%d\t%g\t%d\t%d\t%d\n", p.Name, utils.FemPoolServiceName(p.Name), p.Replicas, p.CPUs,
			p.MemoryMB, p.MaxSeconds, nodes[p.Name])
	}
	_ = w.Flush()
}

func init() {
	subCmdServiceFemPool.Flags().Int("replicas", 1, "jobs calculated at once")
	subCmdServiceFemPool.Flags().Float64("cpus", utils.DefaultFemPoolCPUs, "CPUs of each replica")
	subCmdServiceFemPool.Flags().Int("memory-mb", utils.DefaultFemPoolMemoryMB, "memory of each replica, in MB")
	subCmdServiceFemPool.Flags().Int("max-seconds", utils.DefaultFemPoolMaxSeconds, "the longest a job may take, in seconds")
	subCmdServiceFemPool.Flags().BoolP("yes", "y", false, "remove without asking")
}
