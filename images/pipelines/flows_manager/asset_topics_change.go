package flows_manager

import (
	"context"
	"pipelines/common"
	"strings"
)

// The nodes take the topics of the asset when they are created (the Listen node subscribes to them). In the asset graph
// the asset and its digital twin come first and its topics later, one by one: the pipelines that use a topic added to
// their asset, or removed from it, are made again.

const allDev2pdb = "all_dev2pdb"

// usesAssetTopic says whether a node takes a topic of its asset when it is created: by its reference in a setting, or
// with "all_dev2pdb".
func usesAssetTopic(node *common.NodeData, topicRef, topicType string) bool {
	if node == nil {
		return false
	}
	return hasSetting(node.Settings, func(value string) bool {
		return (topicRef != "" && value == topicRef) || (value == allDev2pdb && strings.HasPrefix(topicType, "dev2pdb"))
	})
}

func hasSetting(value any, is func(string) bool) bool {
	switch v := value.(type) {
	case string:
		return is(v)
	case map[string]any:
		for _, item := range v {
			if hasSetting(item, is) {
				return true
			}
		}
	case []any:
		for _, item := range v {
			if hasSetting(item, is) {
				return true
			}
		}
	}
	return false
}

// refreshPipelinesOfAssetTopic makes again the pipelines of the digital twins of an asset that use one of its topics,
// after it was added or removed. One the user stopped is left stopped.
func (fm *FlowsManager) refreshPipelinesOfAssetTopic(ctx context.Context, assetId int, topicRef, topicType string) {
	for _, digitalTwin := range fm.GetDigitalTwins() {
		if digitalTwin.AssetId != assetId || digitalTwin.Pipeline == nil {
			continue
		}
		pipeline, ok := digitalTwin.Pipeline.(*Pipeline)
		if !ok {
			continue
		}
		for _, node := range pipeline.NodesData {
			if usesAssetTopic(node, topicRef, topicType) {
				fm.log.Infof("The topic %s of the asset %d changed: the pipeline of digital twin %d uses it", topicRef, assetId, digitalTwin.Id)
				fm.remakePipelineInDigitalTwin(ctx, digitalTwin.Id, pipeline.GetStatus() != common.PipelineStatusStopped)
				break
			}
		}
	}
}

// deleteAssetRefsOfTopic removes the references of the assets to a topic, and says which they were
func (fm *FlowsManager) deleteAssetRefsOfTopic(topicId int) []common.AssetTopic {
	var refs []common.AssetTopic
	fm.AssetTopicsRef.Range(func(key, value any) bool {
		if topic, ok := value.(*common.Topic); ok && topic.Id == topicId {
			if assetId, topicRef, ok := parseAssetTopicRefKey(key.(string)); ok {
				refs = append(refs, common.AssetTopic{AssetId: assetId, TopicId: topicId, TopicRef: topicRef})
			}
		}
		return true
	})
	for _, ref := range refs {
		fm.DeleteAssetTopicRef(ref.AssetId, ref.TopicRef)
	}
	return refs
}
