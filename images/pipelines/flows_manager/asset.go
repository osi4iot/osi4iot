package flows_manager

import (
	"context"
	"fmt"
	"pipelines/common"
	"strconv"
	"strings"
)

func (fm *FlowsManager) GetAssets() []*common.Asset {
	var assets []*common.Asset
	fm.Assets.Range(func(key, value interface{}) bool {
		assets = append(assets, value.(*common.Asset))
		return true
	})
	return assets
}

func (fm *FlowsManager) GetAssetById(assetId int) *common.Asset {
	if asset, ok := fm.Assets.Load(strconv.Itoa(assetId)); ok {
		return asset.(*common.Asset)
	}
	return nil
}

// GetOrLoadAsset is GetAssetById, asking admin_api for an asset that is not
// known yet (one created after the service started, if the admin message
// that announces it was missed).
func (fm *FlowsManager) GetOrLoadAsset(ctx context.Context, groupId, assetId int) *common.Asset {
	if asset := fm.GetAssetById(assetId); asset != nil {
		return asset
	}
	if fm.Admin == nil || groupId == 0 || assetId == 0 {
		return nil
	}
	asset := fm.Admin.GetAsset(ctx, groupId, assetId)
	if asset == nil || asset.Id != assetId {
		return nil
	}
	fm.log.Infof("Asset %d (%s) loaded from admin_api", asset.Id, asset.AssetUid)
	fm.AddAsset(ctx, asset)
	return fm.GetAssetById(assetId)
}

func (fm *FlowsManager) GetAssetByUid(assetUid string) *common.Asset {
	var foundAsset *common.Asset
	fm.Assets.Range(func(key, value interface{}) bool {
		asset := value.(*common.Asset)
		if asset.AssetUid == assetUid {
			foundAsset = asset
			return false // stop iteration
		}
		return true // continue iteration
	})
	return foundAsset
}

func (fm *FlowsManager) GetAssetByShortUidAndGroupId(shortUid string, groupId int) *common.Asset {
	var foundAsset *common.Asset
	fm.Assets.Range(func(key, value interface{}) bool {
		asset := value.(*common.Asset)
		if strings.HasPrefix(asset.AssetUid, shortUid) && asset.GroupId == groupId {
			foundAsset = asset
			return false // stop iteration
		}
		return true // continue iteration
	})
	return foundAsset
}

func (fm *FlowsManager) AddAsset(ctx context.Context, asset *common.Asset) {
	assetIdStr := strconv.Itoa(asset.Id)
	// The asset's state lives in the IoT DB (AssetState node); an asset
	// without one there is shown with the "Unknown" status.
	if _, ok := fm.Assets.Load(assetIdStr); !ok {
		fm.Assets.Store(assetIdStr, asset)
	} else {
		fm.log.Warnf("Asset with ID %d already exists", asset.Id)
	}
}

func (fm *FlowsManager) AddAssets(ctx context.Context, assets []*common.Asset) {
	for _, asset := range assets {
		fm.AddAsset(ctx, asset)
	}
}

func (fm *FlowsManager) UpdateAsset(asset *common.Asset) error {
	assetIdStr := strconv.Itoa(asset.Id)
	if _, ok := fm.Assets.Load(assetIdStr); !ok {
		fm.log.Infof("Asset with ID %d was not known: added", asset.Id)
	}
	fm.Assets.Store(assetIdStr, asset)
	return nil
}

func (fm *FlowsManager) DeleteAsset(assetId int) error {
	var assetTopicsRefToDelete []common.AssetTopic
	var topicsToDelete []int
	prefix := "asset:" + strconv.Itoa(assetId) + ":" // Assuming format is "asset:<assetId>:topicRef:<topicRef>"
	fm.AssetTopicsRef.Range(func(key, value interface{}) bool {
		assetTopicKey := key.(string)
		if strings.HasPrefix(assetTopicKey, prefix) {
			topic := value.(*common.Topic)
			assetTopic := common.AssetTopic{
				AssetId:  assetId,
				TopicId:  topic.Id,
				TopicRef: strings.Split(assetTopicKey, ":")[3], // Assuming format is "asset:<assetId>:topicRef:<topicRef>"
			}
			assetTopicsRefToDelete = append(assetTopicsRefToDelete, assetTopic)
			topicsToDelete = append(topicsToDelete, topic.Id)
		}
		return true
	})

	for _, assetTopic := range assetTopicsRefToDelete {
		fm.DeleteAssetTopicRef(assetTopic.AssetId, assetTopic.TopicRef)
	}

	for _, topicId := range topicsToDelete {
		fm.DeleteTopic(topicId)
	}

	return nil
}

func (fm *FlowsManager) AddAssetTopicRef(assetId int, topicId int, topicRef string) {
	topicIdStr := strconv.Itoa(topicId)
	if value, ok := fm.Topics.Load(topicIdStr); ok {
		topic := value.(*common.Topic)
		key := makeAssetTopicRefKey(assetId, topicRef)
		if _, exists := fm.AssetTopicsRef.Load(key); !exists {
			fm.AssetTopicsRef.Store(key, topic)
			fm.log.Infof("Added Asset Topic Reference: %s", key)
		} else {
			fm.log.Warnf("Asset Topic Reference already exists: %s", key)
		}
	} else {
		fm.log.Errorf("Topic with ID %d does not exist", topicId)
	}
}

func (fm *FlowsManager) DeleteAssetTopic(assetId int, topicRef string) error {
	key := makeAssetTopicRefKey(assetId, topicRef)
	if _, ok := fm.AssetTopicsRef.Load(key); ok {
		fm.AssetTopicsRef.Delete(key)
		return nil
	}
	return common.ErrNotFound
}

func (fm *FlowsManager) DeleteAssetTopicRef(assetId int, topicRef string) error {
	key := makeAssetTopicRefKey(assetId, topicRef)
	if _, ok := fm.AssetTopicsRef.Load(key); ok {
		fm.AssetTopicsRef.Delete(key)
		return nil
	}
	return common.ErrNotFound
}

func (fm *FlowsManager) AddAssetTopicsRef(assetTopics []*common.AssetTopic) {
	for _, assetTopic := range assetTopics {
		topicIdStr := strconv.Itoa(assetTopic.TopicId)
		value, ok := fm.Topics.Load(topicIdStr)
		if !ok {
			fm.log.Errorf("Topic with ID %d does not exist", assetTopic.TopicId)
			return
		}
		topic := value.(*common.Topic)
		key := makeAssetTopicRefKey(assetTopic.AssetId, assetTopic.TopicRef)
		if _, exists := fm.AssetTopicsRef.Load(key); !exists {
			fm.AssetTopicsRef.Store(key, topic)
			fm.log.Infof("Added Asset Topic Reference: %s", key)
		} else {
			fm.log.Warn("Asset Topic Reference already exists: %s", key)
		}
	}
}

func (fm *FlowsManager) GetTopicByAssetId(assetId int, topicRef string) *common.Topic {
	indexKey := makeAssetTopicRefKey(assetId, topicRef)
	if value, ok := fm.AssetTopicsRef.Load(indexKey); ok {
		return value.(*common.Topic)
	}
	return nil
}

func (fm *FlowsManager) GetTopicsByAssetId(assetId int) map[string]*common.Topic {
	topicsMap := make(map[string]*common.Topic)
	prefix := "asset:" + strconv.Itoa(assetId) + ":" // Assuming format is "asset:<assetId>:topicRef:<topicRef>"

	fm.AssetTopicsRef.Range(func(key, value interface{}) bool {
		assetTopicRefKey := key.(string)
		if strings.HasPrefix(assetTopicRefKey, prefix) {
			parts := strings.Split(assetTopicRefKey, ":")
			topicRef := parts[3]
			topic := value.(*common.Topic)
			topicsMap[topicRef] = topic
		}
		return true
	})
	return topicsMap
}

func (fm *FlowsManager) GetAssetsByGroupId(groupId int) []*common.Asset {
	var assets []*common.Asset
	fm.Assets.Range(func(key, value interface{}) bool {
		asset := value.(*common.Asset)
		if asset.GroupId == groupId {
			assets = append(assets, asset)
		}
		return true
	})
	return assets
}

func makeAssetTopicRefKey(assetId int, topicRef string) string {
	return fmt.Sprintf("asset:%d:topicRef:%s", assetId, topicRef)
}

func parseAssetTopicRefKey(key string) (assetId int, topicRef string, ok bool) {
	parts := strings.SplitN(key, ":", 4)
	if len(parts) != 4 {
		return 0, "", false
	}
	assetId, err := strconv.Atoi(parts[1])
	return assetId, parts[3], err == nil
}
