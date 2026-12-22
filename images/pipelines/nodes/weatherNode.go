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
}

const weatherTimeout = 2 * time.Minute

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
	ctx, cancel := context.WithTimeout(n.Ctx, weatherTimeout)
	defer cancel()
	payload, err := n.forecast(ctx)
	if err != nil {
		n.HandleError(fmt.Errorf("Weather: %w", err))
		return err
	}
	n.sendToOutput(emitMessage(from, "weather", payload), 0, log)
	return nil
}

// forecast asks, saves the set and gives the payload of the message.
func (n *WeatherNode) forecast(ctx context.Context) (map[string]any, error) {
	lon, lat, err := n.centre()
	if err != nil {
		return nil, err
	}
	grid, err := geo.Around(lon, lat, n.cfg.RadiusKm*1000, n.cfg.Cells, n.cfg.Cells)
	if err != nil {
		return nil, err
	}
	client := n.Fm.GetFunctionHttpClient()
	var points []openMeteoPoint
	for _, u := range n.cfg.weatherURLs(grid) {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
		if err != nil {
			return nil, err
		}
		res, err := client.Do(req)
		if err != nil {
			return nil, fmt.Errorf("Open-Meteo did not answer: %w", err)
		}
		data, err := io.ReadAll(io.LimitReader(res.Body, 64<<20))
		res.Body.Close()
		if err != nil {
			return nil, err
		}
		batch, err := parseOpenMeteo(data)
		if err != nil {
			return nil, err
		}
		if res.StatusCode != http.StatusOK {
			return nil, fmt.Errorf("Open-Meteo answered %d", res.StatusCode)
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
	if n.cfg.Slide != "" {
		version, reason, err := function_library.SaveGeoSet(ctx, n, n.Fm, set, n.cfg.Slide)
		if err != nil {
			return nil, fmt.Errorf("the forecast could not be saved in the slide %s: %w", n.cfg.Slide, err)
		}
		payload["slide"], payload["set"], payload["version"], payload["saved"] = n.cfg.Slide, set.Name, version, reason == ""
		if reason != "" {
			payload["reason"] = reason
		}
	}
	return payload, nil
}
