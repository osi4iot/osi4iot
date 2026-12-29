package flows_manager

import (
	"context"
	"encoding/json"

	"pipelines/common"
)

// llmNodes are the types of the nodes that take a model of the organization when they are made.
var llmNodes = map[string]bool{"AiAgent": true, "Translator": true, "Transcriptor": true, "Text2Speech": true}

// applyLlmPolicyChange makes again the running pipelines with nodes of LLM, when the models of their organization or a key
// of its providers change, or LLM is enabled or disabled: what was taken away is not used any more. A pipeline that somebody
// stopped is left so.
func (fm *FlowsManager) applyLlmPolicyChange(ctx context.Context, dts []*common.DigitalTwin) {
	for _, dt := range dts {
		if !hasLlmNodes(dt.PipelineFileData) {
			continue
		}
		start := dt.Pipeline == nil || dt.Pipeline.GetStatus() != common.PipelineStatusStopped
		fm.log.Infof("The LLM models of digital twin %s changed: updating its pipeline", dt.Id)
		fm.remakePipelineInDigitalTwin(ctx, dt.Id, start)
	}
}

func hasLlmNodes(pipelineFileData string) bool {
	if pipelineFileData == "" {
		return false
	}
	var nodes []common.PipelineNode
	if err := json.Unmarshal([]byte(pipelineFileData), &nodes); err != nil {
		return false
	}
	for _, node := range nodes {
		if llmNodes[node.Type] {
			return true
		}
	}
	return false
}
