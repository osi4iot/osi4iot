package common

import (
	"encoding/json"
	"fmt"
	"strings"
)

// The tabs of the pipeline of a digital twin (docs/pestanas_pipeline.md). admin_api gives the whole pipeline as a JSON text
// (pipelineFileData), "" without nodes:
//
//	{"version": 2, "tabs": [{"tabUid", "name", "class", "enabled", "nodes"}]}
//
// The list of nodes of earlier versions is read as one Operate tab.

const (
	PipelineTabView    = "View"
	PipelineTabOperate = "Operate"
)

type PipelineTab struct {
	TabUid  string         `json:"tabUid"`
	Name    string         `json:"name"`
	Class   string         `json:"class"` // View or Operate
	Enabled bool           `json:"enabled"`
	Limited bool           `json:"limited"` // it only reaches the asset of its digital twin (Reach)
	Nodes   []PipelineNode `json:"nodes"`
}

// ParsePipelineTabs reads the tabs of a pipeline (none: "").
func ParsePipelineTabs(data string) ([]PipelineTab, error) {
	data = strings.TrimSpace(data)
	if data == "" {
		return nil, nil
	}
	if strings.HasPrefix(data, "[") {
		tab := PipelineTab{TabUid: "main", Name: "Main", Class: PipelineTabOperate, Enabled: true}
		if err := json.Unmarshal([]byte(data), &tab.Nodes); err != nil {
			return nil, fmt.Errorf("pipeline: %w", err)
		}
		return []PipelineTab{tab}, nil
	}
	var whole struct {
		Tabs []PipelineTab `json:"tabs"`
	}
	if err := json.Unmarshal([]byte(data), &whole); err != nil {
		return nil, fmt.Errorf("pipeline: %w", err)
	}
	return whole.Tabs, nil
}

// PipelineNodes are the nodes of all the tabs of a pipeline that run (not those of the disabled ones).
func PipelineNodes(data string) ([]PipelineNode, error) {
	tabs, err := ParsePipelineTabs(data)
	if err != nil {
		return nil, err
	}
	var nodes []PipelineNode
	for _, tab := range tabs {
		if tab.Enabled {
			nodes = append(nodes, tab.Nodes...)
		}
	}
	return nodes, nil
}
