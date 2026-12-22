package nodes

import (
	"context"
	"fmt"
	"math"
	"time"

	"pipelines/common"
	"pipelines/function_library"
	"pipelines/logger"
)

// SensorFieldNode keeps the points of its messages in the KV and, every period, takes a snapshot in the leader, makes
// the field of every snapshot kept (sensorFieldLogic.go), saves it in its slide and sends a summary.
type SensorFieldNode struct {
	BaseNode
	cfg   *sensorFieldConfig
	state *signalState
}

const sensorFieldStateKey = "points"

func CreateSensorFieldNode(node common.NodeData, fm common.Manager, p common.Pipeline) (*SensorFieldNode, error) {
	cfg, err := parseSensorFieldConfig(node.Settings)
	if err != nil {
		fm.Log().Errorf("SensorFieldNode %s: %v", node.NodeUid, err)
		return nil, fmt.Errorf("Sensor field node: %w", err)
	}
	n := &SensorFieldNode{BaseNode: newSignalBase(node, fm, p, "SensorField"), cfg: cfg}
	n.state = newSignalState(&n.BaseNode)
	return n, nil
}

func (n *SensorFieldNode) Start(ctx context.Context, log *logger.Logger, needReinitialization bool) {
	if !n.startSignalNode(ctx, log, n.processMessage) {
		return
	}
	n.runLeaderClock(20*time.Second, func(now time.Time) { n.tick(now, log) })
}

func (n *SensorFieldNode) processMessage(msg common.Message, log *logger.Logger) error {
	if n.state.handleReset(msg, log) {
		return nil
	}
	points, skipped := n.cfg.pointsOf(msg.GetTopic(), msg.GetPayload(), time.Now())
	if skipped > 0 {
		n.HandleInfo(fmt.Sprintf("Sensor field: %d points without position or values were left out", skipped))
	}
	if len(points) == 0 {
		return nil
	}
	return modifyState(n.Ctx, n.state, n.state.key(sensorFieldStateKey), func(s *sensorFieldState) (*sensorFieldState, error) {
		if s == nil {
			s = &sensorFieldState{}
		}
		s.add(points)
		return s, nil
	})
}

// tick takes the snapshot when its period has passed, and saves the field
func (n *SensorFieldNode) tick(now time.Time, log *logger.Logger) {
	var taken *sensorFieldState
	count := 0
	err := modifyState(n.Ctx, n.state, n.state.key(sensorFieldStateKey), func(s *sensorFieldState) (*sensorFieldState, error) {
		taken = nil
		if s == nil || now.Sub(time.UnixMilli(s.Last)) < n.cfg.Period {
			return s, nil
		}
		count = s.snapshot(now.UTC().Truncate(time.Minute), n.cfg.MaxAge, n.cfg.KeepTimes)
		copied := *s
		taken = &copied
		return s, nil
	})
	if err != nil {
		n.HandleError(fmt.Errorf("Sensor field: the state could not be kept: %w", err))
		return
	}
	if taken == nil {
		return
	}
	payload := map[string]any{"time": now.UTC().Truncate(time.Minute).Format(time.RFC3339), "points": count, "times": len(taken.History)}
	if len(taken.History) > 0 {
		if err := n.save(taken, payload); err != nil {
			n.HandleError(fmt.Errorf("Sensor field: %w", err))
			return
		}
	}
	n.sendToOutput(emitMessage(nil, "sensorField", payload), 0, log)
}

func (n *SensorFieldNode) save(s *sensorFieldState, payload map[string]any) error {
	assetLon, assetLat := math.NaN(), math.NaN()
	if n.cfg.Center == "asset" {
		asset := n.Fm.GetAssetById(n.GetAssetId())
		if asset == nil || (asset.Longitude == 0 && asset.Latitude == 0) {
			return fmt.Errorf("the asset of the digital twin has no position")
		}
		assetLon, assetLat = asset.Longitude, asset.Latitude
	}
	grid, err := n.cfg.grid(s.History, assetLon, assetLat)
	if err != nil {
		return err
	}
	set, err := n.cfg.set(grid, s.History, time.Now())
	if err != nil {
		return err
	}
	lon, lat := grid.ToLonLat(grid.Center(grid.Nx/2, grid.Ny/2))
	payload["lon"], payload["lat"], payload["series"] = lon, lat, weatherSeries(set, lon, lat)
	if n.cfg.Slide == "" {
		return nil
	}
	ctx, cancel := context.WithTimeout(n.Ctx, time.Minute)
	defer cancel()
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
