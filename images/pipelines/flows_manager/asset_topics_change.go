package flows_manager

import (
	"context"
	"pipelines/common"
	"strconv"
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

// updateTopicAndItsPipelines keeps a topic changed. With a new hash its subject is another one, and the nodes subscribed
// to the old one when they were created: the pipelines that use it are made again.
func (fm *FlowsManager) updateTopicAndItsPipelines(ctx context.Context, topic *common.Topic) {
	newHash, assetRefs, digitalTwinIds := fm.replaceTopic(topic)
	if !newHash {
		return
	}
	for _, ref := range assetRefs {
		fm.refreshPipelinesOfAssetTopic(ctx, ref.AssetId, ref.TopicRef, topic.TopicType)
	}
	// the topics of the digital twin itself (its logs, its status, its chat) are used by the whole pipeline
	for _, id := range digitalTwinIds {
		digitalTwin := fm.GetDigitalTwin(id)
		if digitalTwin == nil || digitalTwin.Pipeline == nil {
			continue
		}
		fm.log.Infof("The topic %d of digital twin %d has a new hash: its pipeline is made again", topic.Id, id)
		fm.remakePipelineInDigitalTwin(ctx, id, digitalTwin.Pipeline.GetStatus() != common.PipelineStatusStopped)
	}
}

// replaceTopic puts a topic changed where the old one was: in the list and in the references of the assets and of the
// digital twins (they keep the topic, not its id). It says whether its hash is new, and whose topic it is.
func (fm *FlowsManager) replaceTopic(topic *common.Topic) (newHash bool, assetRefs []common.AssetTopic, digitalTwinIds []int) {
	old := fm.GetTopic(topic.Id)
	if old == nil {
		return false, nil, nil
	}
	fm.UpdateTopic(topic)
	keysOf := func(refs *common.ShardedSyncMap) (keys []string) {
		refs.Range(func(key, value any) bool {
			if t, ok := value.(*common.Topic); ok && t.Id == topic.Id {
				keys = append(keys, key.(string))
			}
			return true
		})
		return keys
	}
	for _, key := range keysOf(fm.AssetTopicsRef) {
		fm.AssetTopicsRef.Store(key, topic)
		if assetId, topicRef, ok := parseAssetTopicRefKey(key); ok {
			assetRefs = append(assetRefs, common.AssetTopic{AssetId: assetId, TopicId: topic.Id, TopicRef: topicRef})
		}
	}
	for _, key := range keysOf(fm.DigitalTwinTopicsRef) {
		fm.DigitalTwinTopicsRef.Store(key, topic)
		// dt:<digitalTwinId>:topicRef:<topicRef>
		if parts := strings.SplitN(key, ":", 4); len(parts) == 4 {
			if id, err := strconv.Atoi(parts[1]); err == nil {
				digitalTwinIds = append(digitalTwinIds, id)
			}
		}
	}
	return old.TopicUid != topic.TopicUid, assetRefs, digitalTwinIds
}
