package cmd

import (
	"fmt"
	"os"
	"text/tabwriter"

	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/data"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/docker"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/utils"
)

func init() {
	flags := subCmdServiceUpdateResources.Flags()
	flags.Float64("cpu-limit", 0, "CPUs the service may use at its peaks (0: the platform's own limit)")
	flags.Bool("apply", false, "give the running services the CPU limits of this version of the CLI")
	flags.BoolP("yes", "y", false, "with --apply, do not ask")
}

// applyCPULimits is 'service resources --apply'.
func applyCPULimits(yes bool) {
	dc, err := docker.GetManagerDC()
	if err != nil {
		exitWithError(fmt.Sprintf("Error getting docker client: %v", err))
	}
	pd := data.GetData()
	changes, err := docker.PlanCPULimits(pd, dc)
	if err != nil {
		exitWithError(err.Error())
	}
	if len(changes) == 0 {
		fmt.Println(utils.StyleOKMsg.Render("The running services already have their CPU limits"))
		return
	}
	cpus := func(nano int64) string {
		if nano == 0 {
			return "none"
		}
		return fmt.Sprintf("%.2f", float64(nano)/1e9)
	}
	w := tabwriter.NewWriter(os.Stdout, 0, 0, 3, ' ', 0)
	fmt.Fprintln(w, "SERVICE\tCPU LIMIT\t\tNEW LIMIT")
	for _, change := range changes {
		fmt.Fprintf(w, "%s\t%s\t→\t%s\n", change.Service.Spec.Name, cpus(change.From), cpus(change.To))
	}
	w.Flush()
	fmt.Println("\nTheir reservations do not change. Each service restarts, one at a time.")
	if !yes && !confirm("Change them now?") {
		fmt.Println("Nothing changed.")
		return
	}
	for _, change := range changes {
		name := change.Service.Spec.Name
		fmt.Printf("\nUpdating %s\n", name)
		warnings, err := docker.ApplyCPULimit(pd, dc, change)
		if err != nil {
			exitWithError(fmt.Sprintf("Error updating %s: %v\nRun the same command again for those that are left.", name, err))
		}
		if warnings != "" {
			fmt.Println(utils.StyleWarningMsg.Render("Warnings:\n" + warnings))
		}
	}
	fmt.Println(utils.StyleOKMsg.Render(fmt.Sprintf("%d service(s) have their new CPU limit", len(changes))))
}
