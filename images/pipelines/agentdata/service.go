// Package agentdata serves the AI agents' MCP servers sensor_history and
// asset_state: the historical data of the sensors of a digital twin's
// group and the states of its assets, read from the IoT DB
// (patroni_metrics).
//
// It works as the knowledge bases do for doc_info (package rag): an HTTP
// endpoint on the loopback interface, reachable only from the processes
// of this container (the agents' MCP servers), and a token per digital
// twin, an HMAC with a key new at every start, that pipelines gives the
// MCP servers it starts. With it they read the data of that digital
// twin's group, and nothing else: the MCP servers get no database
// credentials, and every query is a read-only SELECT bounded to the group
// (see queries.go).
package agentdata

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	"pipelines/agentdata/graphtext"
	"pipelines/common"
	"pipelines/logger"
)

// Source is what the service needs from pipelines (the flows manager).
type Source interface {
	GetGroup(groupId string) *common.Group
	GetDigitalTwin(digitalTwinId string) *common.DigitalTwin
	GetAssetsByGroupId(groupId string) []*common.Asset
	// SensorsInGroup asks admin_api for the group's sensors.
	SensorsInGroup(ctx context.Context, groupId string) ([]*common.Sensor, error)
	// AssetGraph asks admin_api for the group's asset graph (docs/grafo_assets.md).
	AssetGraph(ctx context.Context, groupId string) (*graphtext.Graph, error)
}

// Service is the endpoint of one pipelines replica.
type Service struct {
	addr     string
	db       DB
	source   Source
	log      *logger.Logger
	tokenKey []byte
	reaches  sync.Map // the uid of an agent's node -> ReachFunc
	now      func() time.Time

	// The group's sensors, asked to admin_api at most every sensorsTTL.
	sensorsMu sync.Mutex
	sensors   map[string]cachedSensors

	// The group's asset graph, asked to admin_api at most every graphTTL (assetGraph.go).
	graphMu sync.Mutex
	graphs  map[string]cachedGraph

	// The charts drawn for the answers being written (chart.go).
	charts chartStore

	// The geo sets of the slides, in the bucket (geo.go); nil: no geo_data
	geoStore GeoStore
	geoFiles geoFileCache
}

type cachedSensors struct {
	at      time.Time
	sensors []*common.Sensor
}

const sensorsTTL = time.Minute

// NewService returns the service; Start serves it on addr (loopback only).
func NewService(addr string, db DB, source Source, log *logger.Logger) (*Service, error) {
	key := make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		return nil, err
	}
	return &Service{
		addr:     addr,
		db:       db,
		source:   source,
		log:      log,
		tokenKey: key,
		now:      time.Now,
		sensors:  map[string]cachedSensors{},
		graphs:   map[string]cachedGraph{},
	}, nil
}

// ReachFunc says what of the group an agent reaches now: nil all of it
// (docs/roles_por_carpetas.md). Who asks the agent may have a role by folders,
// and its tab may be limited to the asset of its digital twin.
type ReachFunc func(context.Context) (*common.Reach, error)

// AgentToken is what the MCP servers of an agent (the uid of its node) present:
// valid for its digital twin only, until pipelines restarts, and for what reach
// says at each call (nil: always the whole group).
func (s *Service) AgentToken(groupID, digitalTwinID, agent string, reach ReachFunc) string {
	s.reaches.Store(agent, reach)
	return agent + "." + s.agentMac(groupID, digitalTwinID, agent)
}

func (s *Service) agentMac(groupID, digitalTwinID, agent string) string {
	mac := hmac.New(sha256.New, s.tokenKey)
	mac.Write([]byte("agentdata-dt:" + groupID + ":" + digitalTwinID + ":" + agent))
	return hex.EncodeToString(mac.Sum(nil))
}

// BaseURL is the endpoint the MCP servers call.
func (s *Service) BaseURL() string {
	return "http://" + s.addr + "/v1/agentdata"
}

// Handler serves the endpoints (Start serves it; tests call it directly).
func (s *Service) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /v1/agentdata/sensors", s.handleSensors)
	mux.HandleFunc("POST /v1/agentdata/statistics", s.handleStatistics)
	mux.HandleFunc("POST /v1/agentdata/folder_statistics", s.handleFolderStatistics)
	mux.HandleFunc("POST /v1/agentdata/history", s.handleHistory)
	mux.HandleFunc("POST /v1/agentdata/latest", s.handleLatest)
	mux.HandleFunc("POST /v1/agentdata/asset_states", s.handleAssetStates)
	mux.HandleFunc("POST /v1/agentdata/asset_graph", s.handleAssetGraph)
	mux.HandleFunc("POST /v1/agentdata/chart", s.handleChart)
	mux.HandleFunc("POST /v1/agentdata/spectrum", s.handleSpectrum)
	mux.HandleFunc("POST /v1/agentdata/distribution", s.handleDistribution)
	mux.HandleFunc("POST /v1/agentdata/correlation", s.handleCorrelation)
	mux.HandleFunc("POST /v1/agentdata/comparison", s.handleComparison)
	mux.HandleFunc("POST /v1/agentdata/heatmap", s.handleHeatmap)
	mux.HandleFunc("POST /v1/agentdata/table_chart", s.handleTableChart)
	mux.HandleFunc("POST /v1/agentdata/geo_sets", s.handleGeoSets)
	mux.HandleFunc("POST /v1/agentdata/geo_point", s.handleGeoPoint)
	mux.HandleFunc("POST /v1/agentdata/geo_area", s.handleGeoArea)
	return mux
}

// Start serves the endpoint on the loopback interface until ctx ends.
func (s *Service) Start(ctx context.Context) error {
	host, _, err := net.SplitHostPort(s.addr)
	if err != nil {
		return fmt.Errorf("agentData.addr %q: %w", s.addr, err)
	}
	if ip := net.ParseIP(host); host != "localhost" && (ip == nil || !ip.IsLoopback()) {
		return fmt.Errorf("agentData.addr %q must be a loopback address", s.addr)
	}
	ln, err := net.Listen("tcp", s.addr)
	if err != nil {
		return fmt.Errorf("agent data endpoint: %w", err)
	}
	srv := &http.Server{Handler: s.Handler(), ReadHeaderTimeout: 5 * time.Second}
	go func() {
		<-ctx.Done()
		shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutdown)
	}()
	go func() {
		if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
			s.log.Errorf("Agent data endpoint stopped: %v", err)
		}
	}()
	s.log.Infof("Agent data endpoint (sensor history, asset states) listening on %s", s.addr)
	return nil
}

// Request is what the MCP servers send: the digital twin, its token and
// the call's arguments.
type Request struct {
	GroupID       string `json:"group_id"`
	DigitalTwinID string `json:"digital_twin_id"`
	Token         string `json:"token"`

	Sensor   string `json:"sensor,omitempty"`
	Field    string `json:"field,omitempty"`
	From     string `json:"from,omitempty"`
	To       string `json:"to,omitempty"`
	Interval string `json:"interval,omitempty"` // auto, 15m, 1h, raw
	Limit    int    `json:"limit,omitempty"`
	// Asset narrows the sensors (or names the asset whose state is
	// asked): its uid, its description, or "current" (the digital twin's).
	Asset string `json:"asset,omitempty"`

	// The chart's fields (several components of a sensor), title and
	// time zone (IANA name; default: the container's).
	Fields   []string `json:"fields,omitempty"`
	Title    string   `json:"title,omitempty"`
	Timezone string   `json:"timezone,omitempty"`

	// Time chart: limits to draw, and whether to mark the extremes
	// (default: with a single field).
	Thresholds   []Threshold `json:"thresholds,omitempty"`
	MarkExtremes *bool       `json:"mark_extremes,omitempty"`

	// Spectrum: band (Hz), resolution (Hz), logarithmic PSD axis.
	FreqMin    float64 `json:"freq_min,omitempty"`
	FreqMax    float64 `json:"freq_max,omitempty"`
	Resolution float64 `json:"resolution,omitempty"`
	LogScale   *bool   `json:"log_scale,omitempty"`

	// Distribution (kind histogram | boxplot), comparison (kind periods |
	// sensors) and heat map (layout weekday | day).
	Kind      string   `json:"kind,omitempty"`
	Bins      int      `json:"bins,omitempty"`
	Period    string   `json:"period,omitempty"`
	Statistic string   `json:"statistic,omitempty"` // avg, max, min, sum, count
	Sensors   []string `json:"sensors,omitempty"`
	Layout    string   `json:"layout,omitempty"`

	// geo_data (geo.go): the geo set, its slide (empty: the only one that has it), the variable (empty: all), the point
	// (lon and lat, or Asset), the time, the area (bbox west, south, east, north; or a radius in metres around the
	// point), a threshold, and over: what the area takes of the times (empty: the time at; max, min or mean of all)
	Set       string    `json:"set,omitempty"`
	Slide     string    `json:"slide,omitempty"`
	Variable  string    `json:"variable,omitempty"`
	Lon       *float64  `json:"lon,omitempty"`
	Lat       *float64  `json:"lat,omitempty"`
	At        string    `json:"at,omitempty"`
	Bbox      []float64 `json:"bbox,omitempty"`
	Radius    float64   `json:"radius,omitempty"`
	Threshold *float64  `json:"threshold,omitempty"`
	Over      string    `json:"over,omitempty"`

	// Under narrows the sensors or assets to those below a node of the asset graph: a folder or an asset (its
	// subassets too), by its path ("North/Electric"), node uid, asset uid or name. SensorType narrows the sensors of
	// folder statistics to one type.
	Under      string `json:"under,omitempty"`
	SensorType string `json:"sensor_type,omitempty"`

	// Correlation: the second variable (default: the same sensor).
	YSensor string `json:"y_sensor,omitempty"`
	YAsset  string `json:"y_asset,omitempty"`
	YField  string `json:"y_field,omitempty"`
}

// call is a checked request: the group and the digital twin.
type call struct {
	Request
	groupUid  string
	dtAssetID string
	// the digital twin's name: users and models call its asset by it
	dtDescription string
	// what it reaches of the group (nil: all)
	reach *common.Reach
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

func (s *Service) readCall(w http.ResponseWriter, r *http.Request) (*call, bool) {
	var req Request
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request")
		return nil, false
	}
	return s.checkCall(r.Context(), w, req)
}

// checkCall checks a request's token and that its digital twin is still in its group.
func (s *Service) checkCall(ctx context.Context, w http.ResponseWriter, req Request) (*call, bool) {
	agent, mac, _ := strings.Cut(req.Token, ".")
	if !hmac.Equal([]byte(s.agentMac(req.GroupID, req.DigitalTwinID, agent)), []byte(mac)) {
		writeError(w, http.StatusForbidden, "invalid token for this digital twin")
		return nil, false
	}
	group := s.source.GetGroup(req.GroupID)
	dt := s.source.GetDigitalTwin(req.DigitalTwinID)
	if group == nil || dt == nil || dt.GroupId != req.GroupID {
		writeError(w, http.StatusNotFound, "the digital twin is no longer in this group")
		return nil, false
	}
	c := &call{Request: req, groupUid: group.GroupUID, dtAssetID: dt.AssetId, dtDescription: dt.Description}
	if reachOf, _ := s.reaches.Load(agent); reachOf != nil && reachOf.(ReachFunc) != nil {
		reach, err := reachOf.(ReachFunc)(ctx)
		if err != nil {
			writeError(w, http.StatusServiceUnavailable, "what this user may see could not be read now: try again later")
			return nil, false
		}
		c.reach = reach
	}
	return c, true
}

// groupAssets returns the assets of the call's group, the digital twin's
// first.
// conceptualOrEmpty: "conceptual" is said; physical, the usual, is left out
func conceptualOrEmpty(nature string) string {
	if nature == "conceptual" {
		return nature
	}
	return ""
}

func (s *Service) groupAssets(c *call) []AssetInfo {
	var out []AssetInfo
	paths := s.cachedPaths(c.GroupID)
	hasOwn := false
	for _, a := range s.source.GetAssetsByGroupId(c.GroupID) {
		if a == nil || a.GroupId != c.GroupID || !c.reach.Asset(a.AssetUid) {
			continue
		}
		own := a.Id == c.dtAssetID
		hasOwn = hasOwn || own
		out = append(out, AssetInfo{Uid: a.AssetUid, Description: a.Description, Type: a.AssetType, OfDigitalTwin: own,
			Lon: a.Longitude, Lat: a.Latitude, Path: paths[a.AssetUid], Nature: conceptualOrEmpty(a.Nature)})
	}
	// The digital twin's asset missing from the flows manager's assets: its
	// sensors (asked to admin_api) still say which it is.
	if !hasOwn && c.dtAssetID != "" {
		s.sensorsMu.Lock()
		cached := s.sensors[c.GroupID].sensors
		s.sensorsMu.Unlock()
		for _, sn := range cached {
			if sn != nil && sn.AssetId == c.dtAssetID && sn.AssetUid != "" && c.reach.Asset(sn.AssetUid) {
				out = append(out, AssetInfo{Uid: sn.AssetUid, Description: c.dtDescription, OfDigitalTwin: true})
				break
			}
		}
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].OfDigitalTwin != out[j].OfDigitalTwin {
			return out[i].OfDigitalTwin
		}
		return out[i].Uid < out[j].Uid
	})
	return out
}

// digitalTwinAsset is the digital twin's own asset, nil when it has none.
func digitalTwinAsset(assets []AssetInfo) *AssetInfo {
	for _, a := range assets {
		if a.OfDigitalTwin {
			return &a
		}
	}
	return nil
}

// groupSensors returns the sensors of the call's group, the digital twin's
// asset's first.
func (s *Service) groupSensors(ctx context.Context, c *call) ([]SensorInfo, error) {
	s.sensorsMu.Lock()
	cached, ok := s.sensors[c.GroupID]
	s.sensorsMu.Unlock()
	raw := cached.sensors
	if !ok || s.now().Sub(cached.at) > sensorsTTL {
		fetched, err := s.source.SensorsInGroup(ctx, c.GroupID)
		if err != nil {
			if !ok {
				return nil, fmt.Errorf("the group's sensors could not be read: %w", err)
			}
			s.log.Warnf("Agent data: group %s sensors not refreshed: %v", c.GroupID, err)
		} else {
			raw = fetched
			s.sensorsMu.Lock()
			s.sensors[c.GroupID] = cachedSensors{at: s.now(), sensors: fetched}
			s.sensorsMu.Unlock()
		}
	}

	assets := map[string]*common.Asset{}
	for _, a := range s.source.GetAssetsByGroupId(c.GroupID) {
		if a != nil {
			assets[a.Id] = a
		}
	}
	out := make([]SensorInfo, 0, len(raw))
	for _, sn := range raw {
		if sn == nil || sn.GroupId != c.GroupID || !c.reach.Asset(sn.AssetUid) {
			continue
		}
		out = append(out, newSensorInfo(sn, assets, c.dtAssetID))
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].OfDigitalTwin != out[j].OfDigitalTwin {
			return out[i].OfDigitalTwin
		}
		if out[i].AssetUid != out[j].AssetUid {
			return out[i].AssetUid < out[j].AssetUid
		}
		return out[i].Ref < out[j].Ref
	})
	return out, nil
}

// callSensor resolves the call's sensor, among those of its asset when
// the call names one.
func (s *Service) callSensor(ctx context.Context, c *call) (SensorInfo, error) {
	sensors, err := s.groupSensors(ctx, c)
	if err != nil {
		return SensorInfo{}, err
	}
	if strings.TrimSpace(c.Asset) != "" {
		asset, err := resolveAsset(s.groupAssets(c), c.Asset, c.dtDescription)
		if err != nil {
			return SensorInfo{}, err
		}
		var own []SensorInfo
		for _, sn := range sensors {
			if sn.AssetUid == asset.Uid {
				own = append(own, sn)
			}
		}
		if len(own) == 0 {
			return SensorInfo{}, fmt.Errorf("the asset %s has no sensors", asset.name())
		}
		if strings.TrimSpace(c.Sensor) == "" && len(own) == 1 {
			return own[0], nil
		}
		sensors = own
	}
	return resolveSensor(sensors, c.Sensor)
}

// sensorAndField resolves the call's sensor and field.
func (s *Service) sensorAndField(ctx context.Context, c *call) (SensorInfo, Field, error) {
	sn, err := s.callSensor(ctx, c)
	if err != nil {
		return SensorInfo{}, Field{}, err
	}
	f, err := resolveField(sn, c.Field)
	return sn, f, err
}

func (s *Service) handleSensors(w http.ResponseWriter, r *http.Request) {
	c, ok := s.readCall(w, r)
	if !ok {
		return
	}
	sensors, err := s.groupSensors(r.Context(), c)
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	s.groupGraph(r.Context(), c) // the paths of the assets (nothing when admin_api has no asset graph)
	under := ""
	if strings.TrimSpace(c.Under) != "" {
		var err error
		if sensors, under, err = s.sensorsUnder(r.Context(), c, sensors); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"digital_twin_asset": digitalTwinAsset(s.groupAssets(c)),
		"sensors":            sensors,
		"asset_paths":        s.cachedPaths(c.GroupID),
		"under":              under,
	})
}

func (s *Service) handleStatistics(w http.ResponseWriter, r *http.Request) {
	c, ok := s.readCall(w, r)
	if !ok {
		return
	}
	from, to, err := callRange(c, s.now())
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	sn, f, err := s.sensorAndField(r.Context(), c)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	st, err := statistics(r.Context(), s.db, c.groupUid, sn, f, from, to)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"sensor": sn, "field": f, "from": from, "to": to, "statistics": st,
	})
}

func (s *Service) handleHistory(w http.ResponseWriter, r *http.Request) {
	c, ok := s.readCall(w, r)
	if !ok {
		return
	}
	from, to, err := callRange(c, s.now())
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if len(c.Fields) > 0 {
		s.historyOfFields(w, r, c, from, to)
		return
	}
	sn, f, err := s.sensorAndField(r.Context(), c)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	out := map[string]any{"sensor": sn, "field": f, "from": from, "to": to}

	if strings.EqualFold(strings.TrimSpace(c.Interval), "raw") {
		limit := c.Limit
		if limit <= 0 {
			limit = 200
		}
		if limit > MaxRawPoints {
			limit = MaxRawPoints
		}
		points, truncated, err := rawHistory(r.Context(), s.db, c.groupUid, sn, f, from, to, limit)
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		out["interval"] = "raw"
		out["points"] = points
		out["truncated"] = truncated // only the last `limit` values of the range
		writeJSON(w, http.StatusOK, out)
		return
	}

	interval, adjusted, err := bucketInterval(c.Interval, from, to)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	buckets, err := aggregatedHistory(r.Context(), s.db, c.groupUid, sn, f, from, to, interval)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	truncated := len(buckets) > MaxBuckets
	if truncated {
		buckets = buckets[:MaxBuckets]
	}
	out["interval"] = HumanInterval(interval)
	out["interval_adjusted"] = adjusted
	out["buckets"] = buckets
	out["truncated"] = truncated
	writeJSON(w, http.StatusOK, out)
}

// historyOfFields is the history of several fields of a sensor in one
// table: a row per message (raw) or per interval, a column per field. The
// fields of a message share its time, so they line up exactly.
func (s *Service) historyOfFields(w http.ResponseWriter, r *http.Request, c *call, from, to time.Time) {
	sn, err := s.callSensor(r.Context(), c)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	fields, err := chartFields(sn, c)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	out := map[string]any{"sensor": sn, "fields": fields, "from": from, "to": to}

	if strings.EqualFold(strings.TrimSpace(c.Interval), "raw") {
		limit := c.Limit
		if limit <= 0 {
			limit = 200
		}
		if limit > MaxRawPoints {
			limit = MaxRawPoints
		}
		rows, truncated, err := rawRows(r.Context(), s.db, c.groupUid, sn, fields, from, to, limit)
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		out["interval"] = "raw"
		out["rows"] = rows
		out["truncated"] = truncated
		writeJSON(w, http.StatusOK, out)
		return
	}

	interval, adjusted, err := bucketInterval(c.Interval, from, to)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	rows, err := aggregatedRows(r.Context(), s.db, c.groupUid, sn, fields, from, to, interval)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	truncated := len(rows) > MaxBuckets
	if truncated {
		rows = rows[:MaxBuckets]
	}
	out["interval"] = HumanInterval(interval)
	out["interval_adjusted"] = adjusted
	out["bucket_rows"] = rows
	out["truncated"] = truncated
	writeJSON(w, http.StatusOK, out)
}

func (s *Service) handleLatest(w http.ResponseWriter, r *http.Request) {
	c, ok := s.readCall(w, r)
	if !ok {
		return
	}
	sn, err := s.callSensor(r.Context(), c)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	count := c.Limit
	if count <= 0 {
		count = 1
	}
	if count > 50 {
		count = 50
	}
	msgs, err := latestMessages(r.Context(), s.db, c.groupUid, sn, count)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"sensor": sn, "messages": msgs})
}

// AssetState is an asset of the group with its state.
type AssetState struct {
	AssetInfo
	Status           string         `json:"status"`
	StateDescription string         `json:"state_description"`
	State            map[string]any `json:"state"`
	LastUpdated      *time.Time     `json:"last_updated,omitempty"`
}

func (s *Service) handleAssetStates(w http.ResponseWriter, r *http.Request) {
	c, ok := s.readCall(w, r)
	if !ok {
		return
	}
	rows, err := assetStates(r.Context(), s.db, c.groupUid)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.groupGraph(r.Context(), c) // the paths of the assets

	assets := s.groupAssets(c)
	// One asset (uid, description or "current"); none: all of them.
	if strings.TrimSpace(c.Asset) != "" {
		a, err := resolveAsset(assets, c.Asset, c.dtDescription)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		assets = []AssetInfo{a}
	}
	// The assets below a folder or an asset of the asset graph
	if strings.TrimSpace(c.Under) != "" {
		set, _, err := s.assetsUnder(r.Context(), c)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		kept := assets[:0:0]
		for _, a := range assets {
			if set[a.Uid] {
				kept = append(kept, a)
			}
		}
		assets = kept
	}

	out := make([]AssetState, 0, len(assets))
	for _, a := range assets {
		st := AssetState{
			AssetInfo:        a,
			Status:           "Unknown",
			StateDescription: common.DefaultAssetStateDescription,
			State:            map[string]any{},
		}
		if row, ok := rows[a.Uid]; ok {
			if row.State != nil {
				st.State = row.State
			}
			st.LastUpdated = row.LastUpdated
			if v, ok := st.State["status"].(string); ok && v != "" {
				st.Status = v
			}
			if v, ok := st.State["state_description"].(string); ok && v != "" {
				st.StateDescription = v
			}
		}
		out = append(out, st)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"digital_twin_asset": digitalTwinAsset(s.groupAssets(c)),
		"assets":             out,
	})
}
