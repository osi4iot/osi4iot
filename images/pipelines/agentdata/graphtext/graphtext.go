// Package graphtext writes the asset graph of a group (docs/grafo_assets.md) as
// the AI agents read it: a summary for the system prompt, the nodes of a kind
// or under a node, and one node with its relations. The graph is the one
// admin_api gives (GET /asset_graph/:groupId): folders, assets, devices,
// topics and sensors joined by contains edges (a tree), and the measures
// edges of the sensors to the assets they measure.
//
// Standard library only: the asset_graph MCP server (built without CGO) and
// pipelines use it.
package graphtext

import (
	"fmt"
	"sort"
	"strings"
)

// Node is a node of the graph, as admin_api gives it.
type Node struct {
	NodeUid   string         `json:"nodeUid"`
	Kind      string         `json:"kind"`
	Name      string         `json:"name"`
	Props     map[string]any `json:"props"`
	ParentUid *string        `json:"parentUid"`
	Position  int            `json:"position"`
	AssetId   string         `json:"assetId,omitempty"`
	AssetUid  string         `json:"assetUid,omitempty"`
	AssetType string         `json:"assetType,omitempty"`
	Context   string         `json:"context,omitempty"`
	Nature    string         `json:"nature,omitempty"`
	Longitude *float64       `json:"longitude,omitempty"`
	Latitude  *float64       `json:"latitude,omitempty"`
	// dynamic: it moves (its position comes from a sensor)
	GeolocationMode string   `json:"geolocationMode,omitempty"`
	DigitalTwinIds  []string `json:"digitalTwinIds,omitempty"`
	IsSubasset      bool     `json:"isSubasset,omitempty"`
	// a device (stage G2: one per asset with device topics, made from them)
	DeviceUid            string `json:"deviceUid,omitempty"`
	DeviceDisabled       bool   `json:"deviceDisabled,omitempty"`
	DeviceHasCredentials bool   `json:"deviceHasCredentials,omitempty"`
	// a topic: its NATS subject is <topicType>.Group_<groupUid>.Topic_<topicUid>
	TopicUid  string `json:"topicUid,omitempty"`
	TopicType string `json:"topicType,omitempty"`
	TopicRef  string `json:"topicRef,omitempty"`
	// a sensor
	SensorUid  string `json:"sensorUid,omitempty"`
	SensorRef  string `json:"sensorRef,omitempty"`
	SensorType string `json:"sensorType,omitempty"`
}

// Edge is an edge of the graph: contains (parent → child) or measures (asset → sensor).
type Edge struct {
	ParentUid string `json:"parentUid"`
	ChildUid  string `json:"childUid"`
	Relation  string `json:"relation"`
	Position  int    `json:"position"`
}

// Graph is the asset graph of a group.
type Graph struct {
	GroupId string `json:"groupId"`
	Nodes   []Node `json:"nodes"`
	Edges   []Edge `json:"edges"`
	// its sites, floors and spaces, and the assets in them
	Places *Places `json:"places,omitempty"`
}

// Kinds are the kinds of nodes, from the top of the tree down.
var Kinds = []string{"folder", "asset", "device", "topic", "sensor"}

type index struct {
	g        *Graph
	byUid    map[string]*Node
	children map[string][]*Node // "" : the roots
}

func newIndex(g *Graph) *index {
	ix := &index{g: g, byUid: map[string]*Node{}, children: map[string][]*Node{}}
	for i := range g.Nodes {
		ix.byUid[g.Nodes[i].NodeUid] = &g.Nodes[i]
	}
	for i := range g.Nodes {
		n := &g.Nodes[i]
		parent := ""
		if n.ParentUid != nil {
			if _, ok := ix.byUid[*n.ParentUid]; ok {
				parent = *n.ParentUid
			}
		}
		ix.children[parent] = append(ix.children[parent], n)
	}
	for _, list := range ix.children {
		sort.SliceStable(list, func(i, j int) bool {
			if list[i].Position != list[j].Position {
				return list[i].Position < list[j].Position
			}
			return list[i].Name < list[j].Name
		})
	}
	return ix
}

func (ix *index) parent(n *Node) *Node {
	if n.ParentUid == nil {
		return nil
	}
	return ix.byUid[*n.ParentUid]
}

// path is the names of the nodes above n, from the top
func (ix *index) path(n *Node) []string {
	var out []string
	seen := map[string]bool{n.NodeUid: true}
	for p := ix.parent(n); p != nil && !seen[p.NodeUid]; p = ix.parent(p) {
		seen[p.NodeUid] = true
		out = append([]string{p.Name}, out...)
	}
	return out
}

// Paths gives the path of each asset (by its uid): the names of the folders
// and assets above it, from the top down (the group's folders above a root
// asset, then its own). Empty for a root asset outside folders.
func Paths(g *Graph) map[string][]string {
	ix := newIndex(g)
	out := map[string][]string{}
	for i := range g.Nodes {
		n := &g.Nodes[i]
		if n.Kind == "asset" && n.AssetUid != "" {
			out[n.AssetUid] = ix.path(n)
		}
	}
	return out
}

// IsControlRoom says whether an asset is a control room (a virtual asset of
// context group or organization, which only shows others).
func (n *Node) IsControlRoom() bool {
	return n.Kind == "asset" && n.Context != "" && n.Context != "asset"
}

// IsConceptual says whether an asset is conceptual: the frame of a content
// (a topic of a course), without position (docs/grafo_assets.md §18).
func (n *Node) IsConceptual() bool {
	return n.Kind == "asset" && n.Nature == "conceptual"
}

func (n *Node) label() string {
	switch n.Kind {
	case "asset":
		kind := "asset"
		if n.IsControlRoom() {
			kind = "control room"
		} else if n.IsSubasset {
			kind = "subasset"
		}
		if n.IsConceptual() {
			kind = "conceptual " + kind
		}
		s := fmt.Sprintf("%s %q", kind, n.Name)
		if n.AssetUid != "" {
			s += " [uid " + n.AssetUid + "]"
		}
		if n.AssetType != "" {
			s += ", type " + n.AssetType
		}
		return s
	case "topic":
		s := fmt.Sprintf("topic %q", n.Name)
		if n.TopicType != "" {
			s += " (" + n.TopicType + ")"
		}
		return s
	case "sensor":
		s := fmt.Sprintf("sensor %q", n.Name)
		if n.SensorRef != "" {
			s += " [" + n.SensorRef + "]"
		}
		if n.SensorType != "" {
			s += ", type " + n.SensorType
		}
		return s
	default:
		return fmt.Sprintf("%s %q", n.Kind, n.Name)
	}
}

func (ix *index) countBelow(n *Node, kind string) int {
	c := 0
	for _, ch := range ix.children[n.NodeUid] {
		if ch.Kind == kind {
			c++
		}
		if ch.Kind != "asset" {
			c += ix.countBelow(ch, kind)
		}
	}
	return c
}

func counts(g *Graph) (map[string]int, int) {
	c := map[string]int{}
	sub := 0
	for _, n := range g.Nodes {
		c[n.Kind]++
		if n.Kind == "asset" && n.IsSubasset {
			sub++
		}
	}
	return c, sub
}

func conceptualCount(g *Graph) int {
	n := 0
	for i := range g.Nodes {
		if g.Nodes[i].IsConceptual() {
			n++
		}
	}
	return n
}

// Overview is the graph in at most max characters, for a system prompt or an
// answer: how many nodes of each kind, then the tree of folders and assets
// (devices, topics and sensors only counted), the digital twin's own asset
// marked. ownAssetUid: the digital twin's asset ("" none).
func Overview(g *Graph, ownAssetUid string, max int) string {
	ix := newIndex(g)
	c, sub := counts(g)
	var b strings.Builder
	conceptual := ""
	if nc := conceptualCount(g); nc > 0 {
		conceptual = fmt.Sprintf(", %d conceptual", nc)
	}
	fmt.Fprintf(&b, "%d assets (%d of them subassets%s), %d folders, %d devices, %d topics, %d sensors.\n",
		c["asset"], sub, conceptual, c["folder"], c["device"], c["topic"], c["sensor"])
	if len(g.Nodes) == 0 {
		return b.String()
	}
	var lines []string
	var walk func(parent string, depth int)
	walk = func(parent string, depth int) {
		for _, n := range ix.children[parent] {
			if n.Kind != "folder" && n.Kind != "asset" {
				continue
			}
			line := strings.Repeat("  ", depth) + "- " + n.label()
			if n.Kind == "asset" {
				if n.AssetUid != "" && n.AssetUid == ownAssetUid {
					line += " (this digital twin's asset)"
				} else if len(n.DigitalTwinIds) > 0 {
					line += " (has its own digital twin)"
				}
				var parts []string
				if d := ix.countBelow(n, "device"); d > 0 {
					parts = append(parts, fmt.Sprintf("%d devices", d))
				}
				if s := ix.sensorsOf(n); s > 0 {
					parts = append(parts, fmt.Sprintf("%d sensors", s))
				}
				if len(parts) > 0 {
					line += ": " + strings.Join(parts, ", ")
				}
			}
			lines = append(lines, line)
			walk(n.NodeUid, depth+1)
		}
	}
	walk("", 0)
	for i, line := range lines {
		if b.Len()+len(line)+1 > max-80 && i < len(lines) {
			fmt.Fprintf(&b, "… and %d more folders and assets: use the asset_graph tools.\n", len(lines)-i)
			break
		}
		b.WriteString(line)
		b.WriteString("\n")
	}
	return b.String()
}

// sensorsOf counts the sensors under an asset (through its devices and topics, not its subassets)
func (ix *index) sensorsOf(n *Node) int {
	c := 0
	var walk func(uid string)
	walk = func(uid string) {
		for _, ch := range ix.children[uid] {
			switch ch.Kind {
			case "sensor":
				c++
			case "asset":
			default:
				walk(ch.NodeUid)
			}
		}
	}
	walk(n.NodeUid)
	return c
}

// AssetUidOf is the uid of the asset with this id ("" when it is not in the graph).
func AssetUidOf(g *Graph, assetId string) string {
	for _, n := range g.Nodes {
		if n.Kind == "asset" && n.AssetId == assetId {
			return n.AssetUid
		}
	}
	return ""
}

// PromptMax is the size of the summary of the graph added to an agent's system prompt.
const PromptMax = 1500

// PromptSection is the summary of the graph for an agent's system prompt: the
// overview, when the graph has more than the digital twin's asset alone ("" if not).
func PromptSection(g *Graph, ownAssetUid string) string {
	if g == nil {
		return ""
	}
	assets := 0
	for _, n := range g.Nodes {
		if n.Kind == "asset" {
			assets++
		}
	}
	if assets < 2 && len(g.Nodes) < 3 {
		return ""
	}
	return "## The asset graph of the group (when this agent started)\n" +
		"How the group's assets are organised: root assets, their subassets (they have no digital twin of their " +
		"own: the root's twin looks after them) and the folders that classify them (the group's folders at the top " +
		"classify root assets). A conceptual asset is the frame of a content, without position. The asset_graph " +
		"tools give it in full and up to date.\n" + placesLine(g) + Overview(g, ownAssetUid, PromptMax)
}

// Find resolves a reference to a node: its node uid, the uid of its asset, device, topic or sensor, its path
// ("North/Electric/Taxi 0123": the last levels are enough) or a name no other node has (any case).
func Find(g *Graph, ref string) (*Node, error) {
	ref = strings.TrimSpace(ref)
	if ref == "" {
		return nil, fmt.Errorf("say which node: its node uid, the uid of its asset, device, topic or sensor, its path or its name")
	}
	if parts := splitPath(ref); len(parts) > 0 {
		return findByPath(g, parts)
	}
	var named []*Node
	for i := range g.Nodes {
		n := &g.Nodes[i]
		if n.NodeUid == ref || n.hasUid(ref) {
			return n, nil
		}
		if strings.EqualFold(n.Name, ref) {
			named = append(named, n)
		}
	}
	switch len(named) {
	case 0:
		return nil, fmt.Errorf("no node %q in the group's asset graph; list-nodes shows them", ref)
	case 1:
		return named[0], nil
	}
	var uids []string
	for _, n := range named {
		uids = append(uids, n.Kind+" "+n.NodeUid)
	}
	return nil, fmt.Errorf("several nodes are called %q (%s): give the node uid", ref, strings.Join(uids, ", "))
}

// the uids of the thing of a node (asset, device, topic, sensor)
func (n *Node) uids() string {
	return strings.Join([]string{n.AssetUid, n.DeviceUid, n.TopicUid, n.SensorUid}, " ")
}

func (n *Node) hasUid(ref string) bool {
	for _, u := range []string{n.AssetUid, n.DeviceUid, n.TopicUid, n.SensorUid} {
		if u != "" && u == ref {
			return true
		}
	}
	return false
}

// List writes the nodes of a kind ("" any), under a node (nil: the whole
// graph), of the assets in a place (nil: anywhere) and whose name contains
// query ("" any), at most limit, each with its path and node uid.
func List(g *Graph, kind string, under *Node, place *Place, query string, limit int) string {
	ix := newIndex(g)
	spots := g.Places.spots()
	inPlace := func(n *Node) bool {
		if place == nil {
			return true
		}
		a := ix.assetOf(n)
		if a == nil {
			return false
		}
		s, ok := spots[a.AssetId]
		return ok && place.holds(s.floor, s.spaceId)
	}
	q := strings.ToLower(strings.TrimSpace(query))
	var found []*Node
	var walk func(parent string)
	walk = func(parent string) {
		for _, n := range ix.children[parent] {
			if (kind == "" || n.Kind == kind) && inPlace(n) && (q == "" || strings.Contains(strings.ToLower(n.Name), q) ||
				strings.Contains(strings.ToLower(n.uids()), q)) {
				found = append(found, n)
			}
			walk(n.NodeUid)
		}
	}
	if under != nil {
		walk(under.NodeUid)
	} else {
		walk("")
	}
	if len(found) == 0 {
		return "No node matches.\n"
	}
	var b strings.Builder
	for i, n := range found {
		if i == limit {
			fmt.Fprintf(&b, "… and %d more: narrow the search (kind, under, place, query).\n", len(found)-limit)
			break
		}
		fmt.Fprintf(&b, "- %s [node %s]", n.label(), n.NodeUid)
		if p := ix.path(n); len(p) > 0 {
			fmt.Fprintf(&b, ", in %s", strings.Join(p, " / "))
		}
		b.WriteString("\n")
	}
	return b.String()
}

// Describe writes one node: what it is, where it is, what it holds and what it
// measures or is measured by.
func Describe(g *Graph, n *Node, ownAssetUid string) string {
	ix := newIndex(g)
	var b strings.Builder
	fmt.Fprintf(&b, "%s [node %s]\n", n.label(), n.NodeUid)
	if p := ix.path(n); len(p) > 0 {
		fmt.Fprintf(&b, "In: %s\n", strings.Join(p, " / "))
	} else {
		b.WriteString("At the top of the graph.\n")
	}
	if n.Kind == "asset" {
		switch {
		case n.AssetUid != "" && n.AssetUid == ownAssetUid:
			b.WriteString("It is this digital twin's asset.\n")
		case len(n.DigitalTwinIds) > 0:
			b.WriteString("It has its own digital twin.\n")
		case n.IsSubasset:
			b.WriteString("A subasset: it has no digital twin; the digital twin of its root asset looks after it.\n")
		}
		if n.IsConceptual() {
			b.WriteString("Conceptual: the frame of a content, without position (not on maps).\n")
		} else if n.Longitude != nil && n.Latitude != nil && !(*n.Longitude == 0 && *n.Latitude == 0) {
			what := "Position"
			if n.IsSubasset {
				what = "Base (fixed position)"
			}
			fmt.Fprintf(&b, "%s: latitude %.6f, longitude %.6f\n", what, *n.Latitude, *n.Longitude)
		}
		if s, ok := g.Places.spots()[n.AssetId]; ok && !n.IsConceptual() {
			fmt.Fprintf(&b, "Place: %s", s)
			if n.moves() {
				fmt.Fprintf(&b, " (%s)", movesNote)
			}
			b.WriteString("\n")
		}
	}
	switch n.Kind {
	case "device":
		if n.DeviceUid != "" {
			fmt.Fprintf(&b, "Device uid: %s (it connects as dev_%s)\n", n.DeviceUid, n.DeviceUid)
		}
		switch {
		case n.DeviceDisabled:
			b.WriteString("Disabled: it cannot connect\n")
		case !n.DeviceHasCredentials:
			b.WriteString("Without password yet: it cannot connect\n")
		}
	case "topic":
		if n.TopicRef != "" {
			fmt.Fprintf(&b, "Reference in its asset: %s\n", n.TopicRef)
		}
		if n.TopicUid != "" {
			fmt.Fprintf(&b, "Topic uid: %s (type %s)\n", n.TopicUid, n.TopicType)
		}
	case "sensor":
		if n.SensorUid != "" {
			fmt.Fprintf(&b, "Sensor uid: %s\n", n.SensorUid)
		}
	}
	if c, ok := n.Props["color"].(string); ok && c != "" {
		fmt.Fprintf(&b, "Colour: %s\n", c)
	}
	children := ix.children[n.NodeUid]
	if len(children) > 0 {
		fmt.Fprintf(&b, "Holds %d:\n", len(children))
		for i, ch := range children {
			if i == 50 {
				fmt.Fprintf(&b, "  … and %d more (list-nodes with under)\n", len(children)-50)
				break
			}
			fmt.Fprintf(&b, "  - %s [node %s]\n", ch.label(), ch.NodeUid)
		}
	}
	for _, e := range g.Edges {
		if e.Relation != "measures" {
			continue
		}
		if e.ParentUid == n.NodeUid {
			if s := ix.byUid[e.ChildUid]; s != nil {
				fmt.Fprintf(&b, "Measured by the %s [node %s]\n", s.label(), s.NodeUid)
			}
		}
		if e.ChildUid == n.NodeUid {
			if a := ix.byUid[e.ParentUid]; a != nil {
				fmt.Fprintf(&b, "Measures the %s [node %s]\n", a.label(), a.NodeUid)
			}
		}
	}
	return b.String()
}
