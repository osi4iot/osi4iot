package nodes

import (
	"context"
	"fmt"
	"pipelines/common"
	"pipelines/iotdb"
	"pipelines/logger"
	"strings"
	"sync"
	"time"
)

// The AssetState node with "Update geolocation of subassets"
// (docs/grafo_assets.md): the positions of the subassets of its digital
// twin's asset, from the messages of the Listen node "Geolocation of
// subassets" (payload.assetUid says whose; or payload.assetDescription, the
// name of the subasset, unique in the group: a pipeline that simulates a
// fleet knows the names), each one in the state of its subasset with the
// same throttle as the asset's own (assetGeolocation.go).
// A message of an asset that is not one of its subassets is refused. The
// route (a row of asset_state_history at each position that moved) is kept
// when the root asset says so (history_geolocation, for its whole fleet).

const actionUpdateSubassetsGeolocation = "Update geolocation of subassets"

const (
	// how long the list of subassets and the route setting are trusted
	subassetsTrusted  = time.Minute
	routeTrusted      = time.Minute
	unknownAssetRetry = 10 * time.Second
)

// subassetGeolocation: the throttle and the last route point of each subasset
type subassetGeolocation struct {
	mu        sync.Mutex
	allowed   map[string]bool
	byName    map[string]string // the uid of each subasset by its description (unique in the group), lower case
	loadedAt  time.Time
	throttles map[string]*geolocationThrottle
	routes    map[string]*geolocationPosition
}

// routeKeeper: whether the root asset keeps the route (read again every minute)
type routeKeeper struct {
	mu     sync.Mutex
	kept   bool
	readAt time.Time
}

func (n *AssetStateNode) keepsRoute() bool {
	n.route.mu.Lock()
	defer n.route.mu.Unlock()
	if time.Since(n.route.readAt) < routeTrusted {
		return n.route.kept
	}
	pool := n.Fm.GetDbPool()
	if pool == nil {
		return false
	}
	ctx, cancel := context.WithTimeout(n.ctxOrBackground(), 5*time.Second)
	defer cancel()
	kept, err := iotdb.RouteKept(ctx, pool, n.GroupUid, n.AssetUid)
	if err != nil {
		n.Fm.Log().Debugf("AssetStateNode %s: the route setting could not be read: %v", n.NodeUid, err)
		return n.route.kept
	}
	n.route.kept, n.route.readAt = kept, time.Now()
	return kept
}

func (n *AssetStateNode) ctxOrBackground() context.Context {
	if n.Ctx != nil {
		return n.Ctx
	}
	return context.Background()
}

// routePoint: whether a position written is a point of the route (the first,
// or one that moved from the last point)
func routePoint(last *geolocationPosition, p geolocationPosition) bool {
	return last == nil || metresBetween(*last, p) >= geolocationMinMetres
}

// subassetUid: the uid of the subasset named by its uid or, without one, by
// its description ("" when it is not a subasset of the digital twin's asset).
// The list is asked to admin_api again after a while, or soon for an asset it
// does not know (one just added).
func (n *AssetStateNode) subassetUid(assetUid, description string) (string, error) {
	g := &n.subassets
	g.mu.Lock()
	defer g.mu.Unlock()
	find := func() string {
		if assetUid != "" {
			if g.allowed[assetUid] {
				return assetUid
			}
			return ""
		}
		return g.byName[strings.ToLower(strings.TrimSpace(description))]
	}
	age := time.Since(g.loadedAt)
	if g.allowed != nil && (age < unknownAssetRetry || (age < subassetsTrusted && find() != "")) {
		return find(), nil
	}
	ctx, cancel := context.WithTimeout(n.ctxOrBackground(), 10*time.Second)
	defer cancel()
	subassets, err := n.Fm.GetSubassets(ctx, n.Pipeline.GetGroupId(), n.Pipeline.GetAssetId())
	if err != nil {
		if g.allowed != nil {
			return find(), nil
		}
		return "", err
	}
	g.allowed = map[string]bool{}
	g.byName = map[string]string{}
	for _, s := range subassets {
		g.allowed[s.AssetUid] = true
		if name := strings.ToLower(strings.TrimSpace(s.Description)); name != "" {
			g.byName[name] = s.AssetUid
		}
	}
	g.loadedAt = time.Now()
	return find(), nil
}

// conceptualAssetProblem: a conceptual asset (and its subassets, of its nature)
// has no position, so the geolocation actions refuse it (docs/grafo_assets.md §18)
func (n *AssetStateNode) conceptualAssetProblem() error {
	if n.Fm == nil || n.Pipeline == nil {
		return nil
	}
	asset := n.Fm.GetAssetById(n.Pipeline.GetAssetId())
	if asset != nil && asset.Nature == "conceptual" {
		return fmt.Errorf("asset %q is conceptual: it has no position, so neither it nor its subassets take geolocations", asset.Description)
	}
	return nil
}

func (n *AssetStateNode) throttleOf(assetUid string) *geolocationThrottle {
	g := &n.subassets
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.throttles == nil {
		g.throttles = map[string]*geolocationThrottle{}
	}
	t, ok := g.throttles[assetUid]
	if !ok {
		t = &geolocationThrottle{}
		g.throttles[assetUid] = t
	}
	return t
}

func (n *AssetStateNode) processSubassetsGeolocation(msg common.Message, log *logger.Logger) error {
	if err := n.conceptualAssetProblem(); err != nil {
		return err
	}
	payload := msg.GetPayload()
	named, _ := payload["assetUid"].(string)
	description, _ := payload["assetDescription"].(string)
	if named == "" && strings.TrimSpace(description) == "" {
		log.Debugf("AssetStateNode %s: a message without assetUid or assetDescription ignored (the Listen node of subassets gives them)", n.NodeUid)
		return nil
	}
	assetUid, err := n.subassetUid(named, description)
	if err != nil {
		return fmt.Errorf("the subassets could not be read: %w", err)
	}
	if assetUid == "" {
		if named != "" {
			return fmt.Errorf("asset %s is not a subasset of this digital twin's asset", named)
		}
		return fmt.Errorf("no subasset of this digital twin's asset is described as %q", description)
	}
	now := time.Now()
	p, ok := positionFromPayload(payload, now)
	if !ok {
		log.Debugf("AssetStateNode %s: a message of %s without latitude and longitude ignored", n.NodeUid, assetUid)
		return nil
	}
	t := n.throttleOf(assetUid)
	if write := t.offer(p, now); write != nil {
		return n.writeSubassetGeolocation(assetUid, t, *write)
	}
	return nil
}

// writeDueSubassets writes the positions kept whose interval is over
func (n *AssetStateNode) writeDueSubassets(now time.Time, log *logger.Logger) {
	g := &n.subassets
	g.mu.Lock()
	due := map[string]*geolocationThrottle{}
	for uid, t := range g.throttles {
		due[uid] = t
	}
	g.mu.Unlock()
	for uid, t := range due {
		if p := t.due(now); p != nil {
			if err := n.writeSubassetGeolocation(uid, t, *p); err != nil {
				log.Errorf("AssetStateNode %s: %v", n.NodeUid, err)
			}
		}
	}
}

func (n *AssetStateNode) writeSubassetGeolocation(assetUid string, t *geolocationThrottle, p geolocationPosition) error {
	pool := n.Fm.GetDbPool()
	if pool == nil {
		t.forget()
		return fmt.Errorf("the IoT DB is not available")
	}
	keep := n.keepsRoute()
	g := &n.subassets
	g.mu.Lock()
	if g.routes == nil {
		g.routes = map[string]*geolocationPosition{}
	}
	route := keep && routePoint(g.routes[assetUid], p)
	g.mu.Unlock()
	if err := iotdb.SetAssetGeolocation(n.ctxOrBackground(), pool, n.accountId(), n.GroupUid, assetUid, p.state(), n.GetDigitalTwinUid()+"/"+n.NodeUid, route); err != nil {
		t.forget()
		return fmt.Errorf("failed to write the geolocation of asset %s: %w", assetUid, err)
	}
	if route {
		g.mu.Lock()
		kept := p
		g.routes[assetUid] = &kept
		g.mu.Unlock()
	}
	announceAssetState(n.Fm, n.GroupUid, assetUid)
	return nil
}
