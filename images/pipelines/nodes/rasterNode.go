package nodes

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"sync"
	"time"

	"pipelines/common"
	"pipelines/function_library"
	"pipelines/geo"
	"pipelines/geotiff"
	"pipelines/logger"
)

// RasterNode reads its raster (rasterLogic.go) at the start in the leader, with each message and every period, and
// saves it as a geo set of its slide.
type RasterNode struct {
	BaseNode
	cfg   *rasterConfig
	mu    sync.Mutex
	asked time.Time
	busy  bool
}

const rasterTimeout = 5 * time.Minute

func CreateRasterNode(node common.NodeData, fm common.Manager, p common.Pipeline) (*RasterNode, error) {
	cfg, err := parseRasterConfig(node.Settings)
	if err != nil {
		fm.Log().Errorf("RasterNode %s: %v", node.NodeUid, err)
		return nil, fmt.Errorf("Raster node: %w", err)
	}
	return &RasterNode{BaseNode: newSignalBase(node, fm, p, "Raster"), cfg: cfg}, nil
}

func (n *RasterNode) Start(ctx context.Context, log *logger.Logger, needReinitialization bool) {
	if !n.startSignalNode(ctx, log, n.processMessage) {
		return
	}
	n.runLeaderClock(30*time.Second, func(now time.Time) {
		n.mu.Lock()
		due := (n.asked.IsZero() && n.cfg.AtStart) ||
			(n.cfg.EveryHours > 0 && now.Sub(n.asked) >= time.Duration(n.cfg.EveryHours*float64(time.Hour)))
		n.mu.Unlock()
		if due {
			n.read(nil, log)
		}
	})
}

func (n *RasterNode) processMessage(msg common.Message, log *logger.Logger) error {
	n.mu.Lock()
	recent := time.Since(n.asked) < weatherMinAsk
	n.mu.Unlock()
	if recent {
		n.HandleInfo("Raster: read less than a minute ago")
		return nil
	}
	return n.read(msg, log)
}

func (n *RasterNode) centre() (float64, float64, error) {
	if n.cfg.Center == "point" {
		return n.cfg.Lon, n.cfg.Lat, nil
	}
	asset := n.Fm.GetAssetById(n.GetAssetId())
	if asset == nil || (asset.Longitude == 0 && asset.Latitude == 0) {
		return 0, 0, errors.New("the asset of the digital twin has no position: give the node a point")
	}
	return asset.Longitude, asset.Latitude, nil
}

func (n *RasterNode) read(from common.Message, log *logger.Logger) error {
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
	ctx, cancel := context.WithTimeout(n.Ctx, rasterTimeout)
	defer cancel()
	payload, err := n.raster(ctx)
	if err != nil {
		n.HandleError(fmt.Errorf("Raster: %w", err))
		return err
	}
	n.sendToOutput(emitMessage(from, "raster", payload), 0, log)
	return nil
}

func (n *RasterNode) raster(ctx context.Context) (map[string]any, error) {
	lon, lat, err := n.centre()
	if err != nil {
		return nil, err
	}
	grid, err := n.cfg.grid(lon, lat)
	if err != nil {
		return nil, err
	}
	values, source, err := readRaster(ctx, n.Fm.GetFunctionHttpClient(), n.cfg, grid)
	if err != nil {
		return nil, err
	}
	set, err := n.cfg.rasterSet(grid, values, source, time.Now())
	if err != nil {
		return nil, err
	}
	fi, fj, _ := grid.Index(lon, lat)
	payload := map[string]any{
		"source": source, "lon": lon, "lat": lat, "crs": grid.CRS, "cells": grid.Cells(), "resolution": n.cfg.ResolutionM,
		"variable": n.cfg.Variable, "units": n.cfg.Units, "atCenter": nanToNil(grid.Bilinear(values, fi, fj)),
		"attribution": set.Attribution,
	}
	for k, v := range rasterStats(values) {
		payload[k] = v
	}
	if n.cfg.Slide != "" {
		version, reason, err := function_library.SaveGeoSet(ctx, n, n.Fm, set, n.cfg.Slide)
		if err != nil {
			return nil, fmt.Errorf("the set could not be saved in the slide %s: %w", n.cfg.Slide, err)
		}
		payload["slide"], payload["set"], payload["version"], payload["saved"] = n.cfg.Slide, set.Name, version, reason == ""
		if reason != "" {
			payload["reason"] = reason
		}
	}
	return payload, nil
}

func nanToNil(v float64) any {
	if math.IsNaN(v) {
		return nil
	}
	return v
}

// readRaster reads the values of the source at the cells of the grid, and says what it read
func readRaster(ctx context.Context, client *http.Client, c *rasterConfig, grid geo.Grid) ([]float32, string, error) {
	switch c.Source {
	case rasterCopernicus:
		tiles := copernicusTiles(grid.Bounds())
		if len(tiles) > rasterMaxTiles {
			return nil, "", fmt.Errorf("the area covers %d tiles of Copernicus DEM: at most %d", len(tiles), rasterMaxTiles)
		}
		var out []float32
		for _, name := range tiles {
			r, err := geotiff.NewRangeReader(ctx, client, fmt.Sprintf(copernicusDEM, name), nil, rasterMaxBytes)
			if errors.Is(err, geotiff.ErrNotFound) {
				// the sea: no tile
				continue
			}
			if err != nil {
				return nil, "", fmt.Errorf("Copernicus DEM: %w", err)
			}
			values, err := resampleFrom(r, grid)
			if err != nil {
				return nil, "", fmt.Errorf("Copernicus DEM %s: %w", name, err)
			}
			out = merge(out, values)
		}
		if out == nil {
			out = make([]float32, grid.Cells())
		}
		// the sea, where there are no tiles
		for i, v := range out {
			if math.IsNaN(float64(v)) {
				out[i] = 0
			}
		}
		return out, "copernicus-dem:glo30", nil
	case rasterIGN:
		u, err := ignURL(grid, c.ResolutionM)
		if err != nil {
			return nil, "", err
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
		if err != nil {
			return nil, "", err
		}
		res, err := client.Do(req)
		if err != nil {
			return nil, "", fmt.Errorf("the IGN did not answer: %w", err)
		}
		defer res.Body.Close()
		data, err := io.ReadAll(io.LimitReader(res.Body, rasterMaxBytes+1))
		if err != nil {
			return nil, "", err
		}
		if res.StatusCode != http.StatusOK || len(data) < 8 || (string(data[:2]) != "II" && string(data[:2]) != "MM") {
			text := string(data[:min(len(data), 300)])
			return nil, "", fmt.Errorf("the WCS of the IGN answered %d: %s", res.StatusCode, text)
		}
		values, err := resampleFrom(bytes.NewReader(data), grid)
		if err != nil {
			return nil, "", fmt.Errorf("the MDT of the IGN: %w", err)
		}
		return values, "ign-mdt", nil
	default:
		r, err := geotiff.NewRangeReader(ctx, client, c.URL, nil, rasterMaxBytes)
		if err != nil {
			return nil, "", err
		}
		values, err := resampleFrom(r, grid)
		if err != nil {
			return nil, "", err
		}
		return values, "url", nil
	}
}

func resampleFrom(r io.ReaderAt, grid geo.Grid) ([]float32, error) {
	f, err := geotiff.Open(r)
	if err != nil {
		return nil, err
	}
	return f.Resample(grid)
}

// merge fills the cells without a value of a with those of b
func merge(a, b []float32) []float32 {
	if a == nil {
		return b
	}
	for i, v := range a {
		if math.IsNaN(float64(v)) {
			a[i] = b[i]
		}
	}
	return a
}
