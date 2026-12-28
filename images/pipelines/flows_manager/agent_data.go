package flows_manager

import (
	"context"
	"errors"

	"pipelines/agentdata"
	"pipelines/agentdata/graphtext"
	"pipelines/common"
	"pipelines/utils"
)

// The agents' sensor_history and asset_state MCP servers read the IoT DB (and geo_data the geo sets of the slides)
// through pipelines (package agentdata): an endpoint on the loopback
// interface, a token per digital twin. This file wires it to the flows
// manager.

// startAgentData starts the endpoint; without the IoT DB, or when it does
// not start, the agents run without those MCP servers.
func (fm *FlowsManager) startAgentData(ctx context.Context, addr string) {
	if fm.DBReadPool == nil {
		fm.log.Warnf("Agent data endpoint not started: no IoT DB")
		return
	}
	service, err := agentdata.NewService(addr, fm.DBReadPool, fm, fm.log)
	if err == nil {
		err = service.Start(ctx)
	}
	if err != nil {
		fm.log.Errorf("Agent data endpoint not started (no sensor history or asset states for the agents): %v", err)
		return
	}
	if client, bucket := fm.GetS3Client(), fm.GetS3BucketName(); client != nil && bucket != "" {
		service.SetGeoStore(geoStore{fm: fm})
	}
	fm.AgentData = service
}

// geoStore reads the geo sets of the slides from the bucket, for the agents' geo_data MCP server
type geoStore struct{ fm *FlowsManager }

func (g geoStore) GetObject(ctx context.Context, key string) ([]byte, bool, error) {
	return utils.GetS3Object(ctx, g.fm.GetS3Client(), g.fm.GetS3BucketName(), key)
}

func (g geoStore) ListKeys(ctx context.Context, prefix string, limit int) ([]string, error) {
	return utils.ListS3Keys(ctx, g.fm.GetS3Client(), g.fm.GetS3BucketName(), prefix, limit)
}

// SensorsInGroup asks admin_api for a group's sensors (agentdata.Source).
func (fm *FlowsManager) SensorsInGroup(ctx context.Context, groupId string) ([]*common.Sensor, error) {
	return fm.Admin.GetSensorsInGroup(ctx, groupId)
}

// AssetGraph asks admin_api for a group's asset graph (agentdata.Source).
func (fm *FlowsManager) AssetGraph(ctx context.Context, groupId string) (*graphtext.Graph, error) {
	return fm.Admin.GetAssetGraph(ctx, groupId)
}

// AgentDataAccess returns the endpoint and the digital twin's token for its
// sensor_history and asset_state MCP servers.
func (fm *FlowsManager) AgentDataAccess(groupId, digitalTwinId string) (url string, token string, ok bool) {
	if fm.AgentData == nil {
		return "", "", false
	}
	return fm.AgentData.BaseURL(), fm.AgentData.DigitalTwinToken(groupId, digitalTwinId), true
}

// PeekAgentChart is a chart drawn for the digital twin, which stays to be
// taken (TakeAgentChart).
func (fm *FlowsManager) PeekAgentChart(digitalTwinId string, chartId string) (common.ChatChart, bool) {
	if fm.AgentData == nil {
		return common.ChatChart{}, false
	}
	return fm.AgentData.PeekChart(digitalTwinId, chartId)
}

// TakeAgentChart gives an AiAgent node a chart drawn for its digital twin
// by the sensor-chart tool, once.
func (fm *FlowsManager) TakeAgentChart(digitalTwinId string, chartId string) (common.ChatChart, bool) {
	if fm.AgentData == nil {
		return common.ChatChart{}, false
	}
	return fm.AgentData.TakeChart(digitalTwinId, chartId)
}

// DrawAgentChart draws a chart for an AiAgent node's own tools.
// KeepAgentImage: see common.Manager.
func (fm *FlowsManager) KeepAgentImage(digitalTwinId string, image common.ChatChart) (string, error) {
	if fm.AgentData == nil {
		return "", errors.New("the agents' charts are not available")
	}
	return fm.AgentData.KeepImage(digitalTwinId, image)
}

func (fm *FlowsManager) DrawAgentChart(digitalTwinId string, chart common.XYChart) (string, error) {
	if fm.AgentData == nil {
		return "", errors.New("the agents' charts are not available")
	}
	return fm.AgentData.DrawXY(digitalTwinId, chart)
}
