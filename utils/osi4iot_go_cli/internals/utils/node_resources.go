package utils

import (
	"fmt"
	"strings"

	"github.com/charmbracelet/lipgloss"
	"github.com/charmbracelet/lipgloss/table"
)

// ResourceAmounts are the amounts of one resource on a node (cores, or bytes).
type ResourceAmounts struct {
	Total, Used, Reserved, Limit float64
	Unknown                      bool     // what is used is not known
	NoLimit                      []string // the services without limit, which Limit does not count
}

// NodeResourcesRow is a node in the table of 'node resources'.
type NodeResourcesRow struct {
	Node, Role string
	CPU, RAM   ResourceAmounts
	Note       string // why its usage is not known
}

func (a ResourceAmounts) plus(b ResourceAmounts) ResourceAmounts {
	return ResourceAmounts{
		Total: a.Total + b.Total, Used: a.Used + b.Used, Reserved: a.Reserved + b.Reserved, Limit: a.Limit + b.Limit,
		Unknown: a.Unknown || b.Unknown,
		NoLimit: append(append([]string{}, a.NoLimit...), b.NoLimit...),
	}
}

func cores(v float64) string { return fmt.Sprintf("%.2f", v) }
func gib(v float64) string   { return fmt.Sprintf("%.1f GB", v/(1<<30)) }

// cells are the four columns of a resource: total, used, reserved and limits, each with its share of the total.
func (a ResourceAmounts) cells(format func(float64) string) []string {
	of := func(v float64) string {
		if a.Total == 0 {
			return format(v)
		}
		return fmt.Sprintf("%s (%.0f%%)", format(v), 100*v/a.Total)
	}
	used := "?"
	if !a.Unknown {
		used = of(a.Used)
	}
	limit := of(a.Limit)
	if len(a.NoLimit) > 0 {
		limit += " *"
	}
	return []string{format(a.Total), used, of(a.Reserved), limit}
}

// nodeResourcesRows are the lines of the table: one a node and, with several, their sum. Pure, for tests.
func nodeResourcesRows(nodes []NodeResourcesRow) [][]string {
	line := func(n NodeResourcesRow) []string {
		return append(append([]string{n.Node, n.Role}, n.CPU.cells(cores)...), n.RAM.cells(gib)...)
	}
	rows := make([][]string, 0, len(nodes)+1)
	sum := NodeResourcesRow{Node: "TOTAL"}
	for _, node := range nodes {
		rows = append(rows, line(node))
		sum.CPU, sum.RAM = sum.CPU.plus(node.CPU), sum.RAM.plus(node.RAM)
	}
	if len(nodes) > 1 {
		rows = append(rows, line(sum))
	}
	return rows
}

// nodeResourcesNotes explain what the table marks. Pure, for tests.
func nodeResourcesNotes(nodes []NodeResourcesRow) []string {
	var notes []string
	for _, node := range nodes {
		if node.Note != "" {
			notes = append(notes, fmt.Sprintf("? %s: %s", node.Node, node.Note))
		}
		for _, r := range []struct {
			name     string
			services []string
		}{{"CPU", node.CPU.NoLimit}, {"RAM", node.RAM.NoLimit}} {
			if len(r.services) > 0 {
				notes = append(notes, fmt.Sprintf("* %s, without %s limit (not counted): %s", node.Node, r.name, strings.Join(r.services, ", ")))
			}
		}
	}
	return notes
}

// NodeResourcesList prints the table of 'node resources'.
func NodeResourcesList(nodes []NodeResourcesRow) {
	cell := lipgloss.NewStyle().Padding(0, 1)
	t := table.New().
		Border(lipgloss.RoundedBorder()).
		BorderStyle(lipgloss.NewStyle().Foreground(lipgloss.Color("240"))).
		Headers("NODE", "ROLE", "CPUS", "USED", "RESERVED", "LIMITS", "RAM", "USED", "RESERVED", "LIMITS").
		Rows(nodeResourcesRows(nodes)...).
		StyleFunc(func(row, _ int) lipgloss.Style {
			if row == table.HeaderRow {
				return cell.Bold(true).Foreground(lipgloss.Color("42"))
			}
			return cell
		})
	fmt.Println(lipgloss.NewStyle().Bold(true).Foreground(lipgloss.Color("34")).Padding(1, 0).Render("🖥️  Resources of the nodes"))
	fmt.Println(t.Render())
	for _, note := range nodeResourcesNotes(nodes) {
		fmt.Println(note)
	}
	fmt.Println(lipgloss.NewStyle().Foreground(lipgloss.Color("241")).Italic(true).Render(
		"USED: the whole machine, now. RESERVED: what Swarm counts to place tasks. LIMITS: the most they may use; it may pass 100%."))
	fmt.Println()
}
