package agentdata

// The asset graph of the digital twin's group (docs/grafo_assets.md) for the
// agents' asset_graph MCP server, and the paths of the assets that
// list-sensors and list-asset-states show. admin_api keeps the graph; it is
// asked at most every graphTTL.

import (
	"context"
	"net/http"
	"time"

	"pipelines/agentdata/graphtext"
)

type cachedGraph struct {
	at    time.Time
	graph *graphtext.Graph
	paths map[string][]string
}

const graphTTL = 30 * time.Second

// groupGraph is what the call reaches of the group's asset graph, from the cache when it is recent.
// nil when admin_api could not give it (an older admin_api has none).
func (s *Service) groupGraph(ctx context.Context, c *call) *graphtext.Graph {
	g := s.wholeGraph(ctx, c.GroupID)
	if c.reach == nil {
		return g
	}
	return graphtext.Restrict(g, c.reach.Asset)
}

func (s *Service) wholeGraph(ctx context.Context, groupId string) *graphtext.Graph {
	s.graphMu.Lock()
	cached, ok := s.graphs[groupId]
	s.graphMu.Unlock()
	if ok && s.now().Sub(cached.at) < graphTTL {
		return cached.graph
	}
	g, err := s.source.AssetGraph(ctx, groupId)
	if err != nil || g == nil {
		if err != nil && s.log != nil {
			s.log.Warnf("agent data: the asset graph of group %s: %v", groupId, err)
		}
		if ok {
			return cached.graph
		}
		return nil
	}
	s.graphMu.Lock()
	s.graphs[groupId] = cachedGraph{at: s.now(), graph: g, paths: graphtext.Paths(g)}
	s.graphMu.Unlock()
	return g
}

// cachedPaths are the paths of the assets of the group's last graph read
func (s *Service) cachedPaths(groupId string) map[string][]string {
	s.graphMu.Lock()
	defer s.graphMu.Unlock()
	return s.graphs[groupId].paths
}

func (s *Service) handleAssetGraph(w http.ResponseWriter, r *http.Request) {
	c, ok := s.readCall(w, r)
	if !ok {
		return
	}
	g := s.groupGraph(r.Context(), c)
	if g == nil {
		writeError(w, http.StatusBadGateway, "the asset graph of the group could not be read")
		return
	}
	own := ""
	if a := digitalTwinAsset(s.groupAssets(c)); a != nil {
		own = a.Uid
	}
	writeJSON(w, http.StatusOK, map[string]any{"digital_twin_asset_uid": own, "graph": g})
}
