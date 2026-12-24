package graphtext

// What hangs from a node or depends on it (docs/grafo_assets.md §9, stage G2d), the assets below a node (the data
// tools' "under"), and nodes found by their path ("North/Electric/Taxi 0123").

import (
	"fmt"
	"sort"
	"strings"
)

// the node and everything below it, the node first
func (ix *index) subtree(n *Node) []*Node {
	out := []*Node{}
	seen := map[string]bool{}
	var walk func(m *Node)
	walk = func(m *Node) {
		if seen[m.NodeUid] {
			return
		}
		seen[m.NodeUid] = true
		out = append(out, m)
		for _, ch := range ix.children[m.NodeUid] {
			walk(ch)
		}
	}
	walk(n)
	return out
}

// splitPath gives the levels of a path written with "/" (empty levels dropped); nil when it has no "/"
func splitPath(ref string) []string {
	if !strings.Contains(ref, "/") {
		return nil
	}
	var parts []string
	for _, p := range strings.Split(ref, "/") {
		if p = strings.Join(strings.Fields(p), " "); p != "" {
			parts = append(parts, p)
		}
	}
	return parts
}

// findByPath finds the node whose path ends with these levels (its name the last one), any case
func findByPath(g *Graph, parts []string) (*Node, error) {
	ix := newIndex(g)
	var found []*Node
	for i := range g.Nodes {
		n := &g.Nodes[i]
		full := append(ix.path(n), n.Name)
		if len(full) < len(parts) {
			continue
		}
		tail := full[len(full)-len(parts):]
		match := true
		for k := range parts {
			if !strings.EqualFold(strings.Join(strings.Fields(tail[k]), " "), parts[k]) {
				match = false
				break
			}
		}
		if match {
			found = append(found, n)
		}
	}
	switch len(found) {
	case 0:
		return nil, fmt.Errorf("no node at the path %q in the group's asset graph; list-nodes shows the paths", strings.Join(parts, " / "))
	case 1:
		return found[0], nil
	}
	var names []string
	for _, n := range found {
		names = append(names, strings.Join(append(ix.path(n), n.Name), " / ")+" ["+n.NodeUid+"]")
	}
	return nil, fmt.Errorf("several nodes are at the path %q: %s; give more levels or the node uid", strings.Join(parts, " / "), strings.Join(names, "; "))
}

// AssetsUnder are the uids of the assets of a node's subtree, the node's own asset included
func AssetsUnder(g *Graph, n *Node) map[string]bool {
	ix := newIndex(g)
	out := map[string]bool{}
	for _, m := range ix.subtree(n) {
		if m.Kind == "asset" && m.AssetUid != "" {
			out[m.AssetUid] = true
		}
	}
	return out
}

// PathOf is a node's path with its own name, as the data tools accept it
func PathOf(g *Graph, n *Node) string {
	ix := newIndex(g)
	return strings.Join(append(ix.path(n), n.Name), " / ")
}

// the assets a set of sensors measure (the measures edges, asset -> sensor), by label, sorted
func (ix *index) measuredBy(sensors []*Node) []string {
	set := map[string]bool{}
	for _, s := range sensors {
		for _, e := range ix.g.Edges {
			if e.Relation == "measures" && e.ChildUid == s.NodeUid {
				if a := ix.byUid[e.ParentUid]; a != nil {
					set[a.label()+" ["+a.NodeUid+"]"] = true
				}
			}
		}
	}
	out := make([]string, 0, len(set))
	for k := range set {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

func listOf(b *strings.Builder, title string, nodes []*Node, max int) {
	if len(nodes) == 0 {
		return
	}
	fmt.Fprintf(b, "%s (%d):\n", title, len(nodes))
	for i, n := range nodes {
		if i == max {
			fmt.Fprintf(b, "  … and %d more\n", len(nodes)-max)
			break
		}
		fmt.Fprintf(b, "  - %s [node %s]\n", n.label(), n.NodeUid)
	}
}

func ofKind(nodes []*Node, kind string) []*Node {
	var out []*Node
	for _, n := range nodes {
		if n.Kind == kind {
			out = append(out, n)
		}
	}
	return out
}

// Impact writes what hangs from a node or depends on it: for a device or a topic, the topics and sensors left
// without data if it stops and the assets those sensors measure; for an asset or a folder, everything below it and
// the sensors elsewhere that measure it.
func Impact(g *Graph, n *Node) string {
	ix := newIndex(g)
	below := ix.subtree(n)[1:]
	var b strings.Builder
	fmt.Fprintf(&b, "Impact of the %s [node %s]", n.label(), n.NodeUid)
	if p := ix.path(n); len(p) > 0 {
		fmt.Fprintf(&b, ", in %s", strings.Join(p, " / "))
	}
	b.WriteString("\n")
	topics, sensors := ofKind(below, "topic"), ofKind(below, "sensor")
	if n.Kind == "topic" {
		topics = []*Node{n}
	}
	if n.Kind == "sensor" {
		sensors = []*Node{n}
	}
	switch n.Kind {
	case "device", "topic":
		var in, out []*Node
		for _, t := range topics {
			if t.TopicType == "dtm2dev" {
				out = append(out, t)
			} else {
				in = append(in, t)
			}
		}
		if n.Kind == "device" {
			b.WriteString("If this device stops sending (or is disabled), these stop receiving its data.\n")
		} else {
			b.WriteString("If no message arrives by this topic, these are left without data.\n")
		}
		listOf(&b, "Topics without messages", in, 50)
		listOf(&b, "Commands that would not reach it (dtm2dev topics)", out, 50)
		listOf(&b, "Sensors without data", sensors, 50)
		if assets := ix.measuredBy(sensors); len(assets) > 0 {
			fmt.Fprintf(&b, "Assets those sensors measure (%d): %s\n", len(assets), strings.Join(assets, ", "))
		}
		if len(in) == 0 && len(sensors) == 0 {
			b.WriteString("Nothing measured depends on it.\n")
		}
	case "sensor":
		if assets := ix.measuredBy(sensors); len(assets) > 0 {
			fmt.Fprintf(&b, "Without it, these assets lose this measurement: %s\n", strings.Join(assets, ", "))
		} else {
			b.WriteString("It measures no asset.\n")
		}
	default: // asset, folder
		listOf(&b, "Subassets and assets below it", ofKind(below, "asset"), 50)
		listOf(&b, "Folders below it", ofKind(below, "folder"), 30)
		listOf(&b, "Devices below it", ofKind(below, "device"), 50)
		fmt.Fprintf(&b, "Topics below it: %d; sensors below it: %d\n", len(topics), len(sensors))
		// sensors outside its subtree that measure something in it
		inside := map[string]bool{n.NodeUid: true}
		for _, m := range below {
			inside[m.NodeUid] = true
		}
		var outside []*Node
		for _, e := range g.Edges {
			if e.Relation == "measures" && inside[e.ParentUid] && !inside[e.ChildUid] {
				if s := ix.byUid[e.ChildUid]; s != nil {
					outside = append(outside, s)
				}
			}
		}
		listOf(&b, "Sensors elsewhere that measure it or what it holds", outside, 50)
		if n.Kind == "asset" && n.IsSubasset {
			b.WriteString("A subasset: the digital twin of its root asset looks after it.\n")
		} else if n.Kind == "asset" && len(n.DigitalTwinIds) > 0 {
			b.WriteString("Its digital twin looks after it and its subassets.\n")
		}
	}
	return b.String()
}

// MeasuredAssets gives, by sensor uid, the uid of the asset each sensor measures (its measures edge)
func MeasuredAssets(g *Graph) map[string]string {
	ix := newIndex(g)
	out := map[string]string{}
	for _, e := range g.Edges {
		if e.Relation != "measures" {
			continue
		}
		a, s := ix.byUid[e.ParentUid], ix.byUid[e.ChildUid]
		if a != nil && s != nil && s.SensorUid != "" && a.AssetUid != "" {
			out[s.SensorUid] = a.AssetUid
		}
	}
	return out
}
