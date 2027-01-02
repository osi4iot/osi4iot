package graphtext

// Restrict is the graph with only the assets that keep says, what is in them and the names of the folders above them
// (docs/roles_por_carpetas.md).
func Restrict(g *Graph, keep func(assetUid string) bool) *Graph {
	if g == nil {
		return nil
	}
	ix := newIndex(g)
	kept, whole, assetIds := map[string]bool{}, map[string]bool{}, map[string]bool{}
	for i := range g.Nodes {
		n := &g.Nodes[i]
		owner := ix.assetOf(n)
		if owner == nil || !keep(owner.AssetUid) {
			continue
		}
		whole[n.NodeUid] = true
		if n.Kind == "asset" {
			assetIds[n.AssetId] = true
		}
		for p := n; p != nil && !kept[p.NodeUid]; p = ix.parent(p) {
			kept[p.NodeUid] = true
		}
	}
	out := &Graph{GroupId: g.GroupId}
	for _, n := range g.Nodes {
		if !kept[n.NodeUid] {
			continue
		}
		if !whole[n.NodeUid] {
			n = Node{NodeUid: n.NodeUid, Kind: n.Kind, Name: n.Name, ParentUid: n.ParentUid, Position: n.Position}
		}
		out.Nodes = append(out.Nodes, n)
	}
	for _, e := range g.Edges {
		if kept[e.ParentUid] && kept[e.ChildUid] && (e.Relation == "contains" || whole[e.ParentUid] && whole[e.ChildUid]) {
			out.Edges = append(out.Edges, e)
		}
	}
	if g.Places != nil {
		places := Places{Floors: g.Places.Floors}
		for _, a := range g.Places.Assets {
			if assetIds[a.AssetId] {
				places.Assets = append(places.Assets, a)
			}
		}
		out.Places = &places
	}
	return out
}

// Within gives the uids of an asset (by its id) and of the assets below it, and those of their topics; the first asset is
// the one asked. Empty when it is not in the graph.
func Within(g *Graph, assetId string) (assetUids, topicUids []string) {
	ix := newIndex(g)
	var root *Node
	for i := range g.Nodes {
		if n := &g.Nodes[i]; n.Kind == "asset" && n.AssetId == assetId {
			root = n
		}
	}
	if root == nil {
		return nil, nil
	}
	seen := map[string]bool{}
	var walk func(n *Node)
	walk = func(n *Node) {
		if seen[n.NodeUid] {
			return
		}
		seen[n.NodeUid] = true
		if n.Kind == "asset" {
			assetUids = append(assetUids, n.AssetUid)
		}
		if n.TopicUid != "" {
			topicUids = append(topicUids, n.TopicUid)
		}
		for _, child := range ix.children[n.NodeUid] {
			walk(child)
		}
	}
	walk(root)
	return assetUids, topicUids
}
