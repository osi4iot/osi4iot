package cmd

import (
	"fmt"
	"os"
	"text/tabwriter"

	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/data"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/docker"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/resources"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/utils"
)

func init() {
	flags := subCmdServiceUpdateResources.Flags()
	flags.Float64("cpu-limit", 0, "CPUs the service may use at its peaks (0: the platform's own limit)")
	flags.Bool("apply", false, "give the running services the resources of this version of the CLI")
	flags.BoolP("yes", "y", false, "with --apply, do not ask")
}

// applyResources is 'service resources --apply'.
func applyResources(yes bool) {
	dc, err := docker.GetManagerDC()
	if err != nil {
		exitWithError(fmt.Sprintf("Error getting docker client: %v", err))
	}
	pd := data.GetData()
	changes, err := docker.PlanResources(pd, dc)
	if err != nil {
		exitWithError(err.Error())
	}
	if len(changes) == 0 {
		fmt.Println(utils.StyleOKMsg.Render("The running services already have their resources"))
		return
	}
	w := tabwriter.NewWriter(os.Stdout, 0, 0, 3, ' ', 0)
	fmt.Fprintln(w, "SERVICE\tRESERVED\t\tNEW\tLIMITS\t\tNEW")
	databases := false
	for _, change := range changes {
		from, to := change.From, change.To
		fmt.Fprintf(w, "%s\t%s\t→\t%s\t%s\t→\t%s\n", change.Service.Spec.Name,
			amountText(from.ReservedCPU, from.ReservedMemory), amountText(to.ReservedCPU, to.ReservedMemory),
			amountText(from.CPULimit, from.MemoryLimit), amountText(to.CPULimit, to.MemoryLimit))
		databases = databases || resources.IsDatabase(change.Service.Spec.Name)
	}
	w.Flush()
	fmt.Println("\nEach service restarts, one at a time.")
	if databases {
		fmt.Println(utils.StyleWarningMsg.Render("The databases restart too: the platform does not answer meanwhile (some seconds)."))
	}
	if !yes && !confirm("Change them now?") {
		fmt.Println("Nothing changed.")
		return
	}
	for _, change := range changes {
		name := change.Service.Spec.Name
		fmt.Printf("\nUpdating %s\n", name)
		warnings, err := docker.ApplyResources(pd, dc, change)
		if err != nil {
			exitWithError(fmt.Sprintf("Error updating %s: %v\nRun the same command again for those that are left.", name, err))
		}
		if warnings != "" {
			fmt.Println(utils.StyleWarningMsg.Render("Warnings:\n" + warnings))
		}
	}
	fmt.Println(utils.StyleOKMsg.Render(fmt.Sprintf("%d service(s) have their new resources", len(changes))))
}

// amountText is a CPU and a memory as the table shows them ("-": none). Pure, for tests.
func amountText(nanoCPUs, bytes int64) string {
	cpu, memory := "-", "-"
	if nanoCPUs > 0 {
		cpu = fmt.Sprintf("%.3g CPU", float64(nanoCPUs)/1e9)
	}
	if bytes > 0 {
		memory = fmt.Sprintf("%d MB", bytes>>20)
	}
	return cpu + ", " + memory
}
