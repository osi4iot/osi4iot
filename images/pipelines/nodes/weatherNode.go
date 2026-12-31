package nodes

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"sync"
	"time"

	"pipelines/common"
	"pipelines/function_library"
	"pipelines/geo"
	"pipelines/logger"
)

// WeatherNode asks Open-Meteo for a forecast (weatherLogic.go) every period, in the pipeline's leader, and when a
// message comes (at most once a minute): it saves it as a geo set of its slide and sends its series at the centre.
type WeatherNode struct {
	BaseNode
	cfg *weatherConfig
	// when it last asked (in this replica: a new leader asks at once)
	mu    sync.Mutex
	asked time.Time
	busy  bool
	// the thresholds of GloFAS of the cell of the river, and when they were fitted
	glofas glofasFit
}

type glofasFit struct {
	lon, lat   float64
	thresholds map[int]float64
	years      int
	at         time.Time
}

const (
	weatherTimeout = 2 * time.Minute
	// the steps of ECMWF: one or two hundred requests of some MB
	ecmwfTimeout = 6 * time.Minute
	// a request of CDS may wait in its queue
	era5Timeout = 10 * time.Minute
)

func CreateWeatherNode(node common.NodeData, fm common.Manager, p common.Pipeline) (*WeatherNode, error) {
	cfg, err := parseWeatherConfig(node.Settings)
	if err != nil {
		fm.Log().Errorf("WeatherNode %s: %v", node.NodeUid, err)
		return nil, fmt.Errorf("Weather node: %w", err)
	}
	return &WeatherNode{BaseNode: newSignalBase(node, fm, p, "Weather"), cfg: cfg}, nil
}

func (n *WeatherNode) Start(ctx context.Context, log *logger.Logger, needReinitialization bool) {
	if !n.startSignalNode(ctx, log, n.processMessage) {
		return
	}
	n.runLeaderClock(30*time.Second, func(now time.Time) {
		n.mu.Lock()
		due := now.Sub(n.asked) >= n.cfg.Period
		n.mu.Unlock()
		if due {
			n.ask(nil, log)
		}
	})
}

// processMessage asks again now (unless it asked less than a minute ago).
func (n *WeatherNode) processMessage(msg common.Message, log *logger.Logger) error {
	n.mu.Lock()
	recent := time.Since(n.asked) < weatherMinAsk
	n.mu.Unlock()
	if recent {
		n.HandleInfo("Weather: asked less than a minute ago")
		return nil
	}
	return n.ask(msg, log)
}

// centre is the point of the grid: the asset of the digital twin, or the node's
func (n *WeatherNode) centre() (float64, float64, error) {
	if n.cfg.Center == "point" {
		return n.cfg.Lon, n.cfg.Lat, nil
	}
	asset := n.Fm.GetAssetById(n.GetAssetId())
	if asset == nil || (asset.Longitude == 0 && asset.Latitude == 0) {
		return 0, 0, errors.New("the asset of the digital twin has no position: give the node a point")
	}
	return asset.Longitude, asset.Latitude, nil
}

func (n *WeatherNode) ask(from common.Message, log *logger.Logger) error {
	n.mu.Lock()
	if n.busy {
		n.mu.Unlock()
		return nil
	}
	n.busy, n.asked = true, time.Now()
	n.mu.Unlock()
	defer func() {
		n.mu.Lock()
		n.busy = false
		n.mu.Unlock()
	}()
	timeout := weatherTimeout
	switch n.cfg.Source {
	case sourceEcmwf:
		timeout = ecmwfTimeout
	case sourceEra5:
		timeout = era5Timeout
	}
	ctx, cancel := context.WithTimeout(n.Ctx, timeout)
	defer cancel()
	payload, err := n.forecast(ctx)
	if err != nil {
		n.HandleError(fmt.Errorf("Weather: %w", err))
		return err
	}
	n.sendToOutput(emitMessage(from, "weather", payload), 0, log)
	return nil
}

// get asks a provider: the status and the body (at most aemetMaxBytes)
func (n *WeatherNode) get(ctx context.Context, url string, header map[string]string) (int, []byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return 0, nil, err
	}
	for k, v := range header {
		req.Header.Set(k, v)
	}
	res, err := n.Fm.GetFunctionHttpClient().Do(req)
	if err != nil {
		// (its address may have the key of the organization)
		return 0, nil, function_library.WithoutURL(err)
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, aemetMaxBytes))
	return res.StatusCode, data, err
}

// the key of the organization for a provider; required: an error without it
func (n *WeatherNode) key(ctx context.Context, provider string, required bool) (string, error) {
	key, err := n.Fm.GetGeoProviderKey(ctx, n.GetOrgId(), provider)
	if err != nil {
		return "", err
	}
	if key != "" && n.inViewTab() {
		return "", fmt.Errorf("the organization has a key of %s, whose quota is that of its account: a View tab does not use it. Put the node in an Operate tab, and send its result to this one with Link nodes", provider)
	}
	if key == "" && required {
		return "", fmt.Errorf("the organization has no key of %s: the administrator of its account writes it in Account admin › Providers and lets the organization use it", provider)
	}
	return key, nil
}

// forecast asks, saves the set and gives the payload of the message.
func (n *WeatherNode) forecast(ctx context.Context) (map[string]any, error) {
	lon, lat, err := n.centre()
	if err != nil {
		return nil, err
	}
	switch n.cfg.Source {
	case sourceObservation:
		return n.observation(ctx, lon, lat)
	case sourceWarnings:
		return n.warnings(ctx, lon, lat)
	case sourceGlofas:
		return n.glofasForecast(ctx, lon, lat)
	}
	grid, err := geo.Around(lon, lat, n.cfg.RadiusKm*1000, n.cfg.Cells, n.cfg.Cells)
	if err != nil {
		return nil, err
	}
	if n.cfg.Source == sourceEcmwf || n.cfg.Source == sourceEra5 {
		read := n.ecmwf
		if n.cfg.Source == sourceEra5 {
			read = n.era5
		}
		set, err := read(ctx, grid)
		if err != nil {
			return nil, err
		}
		payload := map[string]any{
			"source": set.Source, "issued": set.Issued.Format(time.RFC3339), "lon": lon, "lat": lat,
			"first": set.Times[0].Format(time.RFC3339), "last": set.Times[len(set.Times)-1].Format(time.RFC3339),
			"series": weatherSeries(set, lon, lat), "attribution": set.Attribution,
		}
		if n.cfg.Source == sourceEcmwf {
			// the run of the model: its first time
			payload["run"] = payload["first"]
		}
		return payload, n.saveSet(ctx, set, payload)
	}
	key, err := n.key(ctx, "openmeteo", false)
	if err != nil {
		return nil, err
	}
	var points []openMeteoPoint
	for _, u := range n.cfg.weatherURLs(grid, key) {
		status, data, err := n.get(ctx, u, nil)
		if err != nil {
			return nil, fmt.Errorf("Open-Meteo did not answer: %w", err)
		}
		batch, err := parseOpenMeteo(data)
		if err != nil {
			return nil, err
		}
		if status != http.StatusOK {
			return nil, fmt.Errorf("Open-Meteo answered %d", status)
		}
		points = append(points, batch...)
	}
	set, err := n.cfg.weatherSet(grid, points, time.Now())
	if err != nil {
		return nil, err
	}
	payload := map[string]any{
		"source": set.Source, "issued": set.Issued.Format(time.RFC3339), "lon": lon, "lat": lat,
		"series": weatherSeries(set, lon, lat), "attribution": set.Attribution,
	}
	return payload, n.saveSet(ctx, set, payload)
}

// ecmwf reads the last published run of the open data of ECMWF (weatherEcmwf.go)
func (n *WeatherNode) ecmwf(ctx context.Context, grid geo.Grid) (*geo.Set, error) {
	return n.cfg.ecmwfFetch(ctx, n.get, grid, time.Now())
}

// era5 reads the reanalysis ERA5 from CDS with the key of the organization (weatherEra5.go)
func (n *WeatherNode) era5(ctx context.Context, grid geo.Grid) (*geo.Set, error) {
	key, err := n.key(ctx, "cds", true)
	if err != nil {
		return nil, err
	}
	return n.cfg.era5Fetch(ctx, n.Fm.GetFunctionHttpClient(), key, grid, time.Now())
}

// glofasForecast asks for the forecast of the ensemble and, once in 30 days, the reanalysis that gives the thresholds
func (n *WeatherNode) glofasForecast(ctx context.Context, lon, lat float64) (map[string]any, error) {
	key, err := n.key(ctx, "openmeteo", false)
	if err != nil {
		return nil, err
	}
	ask := func(u string) (*floodAnswer, error) {
		status, data, err := n.get(ctx, u, nil)
		if err != nil {
			return nil, fmt.Errorf("the Flood API of Open-Meteo did not answer: %w", err)
		}
		a, err := parseFlood(data)
		if err != nil {
			return nil, err
		}
		if status != http.StatusOK {
			return nil, fmt.Errorf("the Flood API of Open-Meteo answered %d", status)
		}
		return a, nil
	}
	forecast, err := ask(n.cfg.glofasForecastURL(lon, lat, key))
	if err != nil {
		return nil, err
	}
	n.mu.Lock()
	fit := n.glofas
	n.mu.Unlock()
	var warning string
	if fit.thresholds == nil || time.Since(fit.at) > glofasKeep || fit.lon != forecast.Lon || fit.lat != forecast.Lat {
		retro, err := ask(glofasRetroURL(forecast.Lon, forecast.Lat, key, time.Now()))
		if err == nil {
			var thresholds map[int]float64
			var years int
			thresholds, years, err = glofasThresholds(retro)
			if err == nil {
				fit = glofasFit{lon: forecast.Lon, lat: forecast.Lat, thresholds: thresholds, years: years, at: time.Now()}
				n.mu.Lock()
				n.glofas = fit
				n.mu.Unlock()
			}
		}
		if err != nil {
			// the forecast without its thresholds
			warning = err.Error()
			fit = glofasFit{}
		}
	}
	payload := glofasPayload(forecast, fit.thresholds, fit.years, time.Now())
	payload["centre"] = map[string]any{"lon": lon, "lat": lat}
	if warning != "" {
		payload["reason"] = "no return periods: " + warning
	}
	return payload, nil
}

// saveSet saves the set in the node's slide (when it has one) and says how in the payload
func (n *WeatherNode) saveSet(ctx context.Context, set *geo.Set, payload map[string]any) error {
	if n.cfg.Slide == "" {
		return nil
	}
	version, reason, err := function_library.SaveGeoSet(ctx, n, n.Fm, set, n.cfg.Slide)
	if err != nil {
		return fmt.Errorf("the set could not be saved in the slide %s: %w", n.cfg.Slide, err)
	}
	payload["slide"], payload["set"], payload["version"], payload["saved"] = n.cfg.Slide, set.Name, version, reason == ""
	if reason != "" {
		payload["reason"] = reason
	}
	return nil
}

// aemet asks AEMET for one of its products: the envelope, and then its data
func (n *WeatherNode) aemet(ctx context.Context, path string) ([]byte, error) {
	key, err := n.key(ctx, "aemet", true)
	if err != nil {
		return nil, err
	}
	header := map[string]string{"api_key": key, "Accept": "application/json"}
	status, data, err := n.get(ctx, aemetBase+path, header)
	if err != nil {
		return nil, fmt.Errorf("AEMET did not answer: %w", err)
	}
	address, err := aemetEnvelope(status, data)
	if err != nil {
		return nil, err
	}
	status, data, err = n.get(ctx, address, nil)
	if err != nil {
		return nil, fmt.Errorf("AEMET did not give its data: %w", err)
	}
	if status != http.StatusOK {
		return nil, fmt.Errorf("AEMET answered %d for its data", status)
	}
	return data, nil
}

func (n *WeatherNode) observation(ctx context.Context, lon, lat float64) (map[string]any, error) {
	data, err := n.aemet(ctx, "/observacion/convencional/todas")
	if err != nil {
		return nil, err
	}
	records, err := parseAemetObservation(data)
	if err != nil {
		return nil, err
	}
	radius := n.cfg.RadiusKm * 1000
	stations := aemetStations(records, lon, lat, radius)
	payload := map[string]any{"source": "aemet:observation", "issued": time.Now().UTC().Format(time.RFC3339), "lon": lon, "lat": lat,
		"stations": aemetStationsPayload(stations, n.cfg.aemetVariables()), "attribution": "© AEMET"}
	grid, err := geo.Around(lon, lat, radius, n.cfg.Cells, n.cfg.Cells)
	if err != nil {
		return nil, err
	}
	set, reason, err := n.cfg.aemetObservationSet(grid, stations, time.Now())
	if err != nil {
		return nil, err
	}
	if set == nil {
		payload["saved"], payload["reason"] = false, reason
		return payload, nil
	}
	payload["series"] = weatherSeries(set, lon, lat)
	return payload, n.saveSet(ctx, set, payload)
}

func (n *WeatherNode) warnings(ctx context.Context, lon, lat float64) (map[string]any, error) {
	data, err := n.aemet(ctx, "/avisos_cap/ultimoelaborado/area/"+n.cfg.Area)
	if err != nil {
		return nil, err
	}
	files, err := capFiles(data)
	if err != nil {
		return nil, err
	}
	payload := warningsPayload(parseAemetWarnings(files, lon, lat, time.Now()))
	payload["source"], payload["area"], payload["lon"], payload["lat"] = "aemet:warnings", n.cfg.Area, lon, lat
	payload["issued"], payload["attribution"] = time.Now().UTC().Format(time.RFC3339), "© AEMET"
	return payload, nil
}
