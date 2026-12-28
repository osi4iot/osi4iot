package flows_manager

import (
	"context"
	"pipelines/common"

	nats_pkg "pipelines/nats"
)

func (fm *FlowsManager) GetGroups() []*common.Group {
	var groups []*common.Group
	fm.Groups.Range(func(key, value interface{}) bool {
		if group, ok := value.(*common.Group); ok {
			groups = append(groups, group)
		}
		return true
	})
	return groups
}

func (fm *FlowsManager) GetGroup(groupId string) *common.Group {
	groupIdStr := groupId
	if group, ok := fm.Groups.Load(groupIdStr); ok {
		return group.(*common.Group)
	} else {
		fm.log.Error("Group with ID %s not found", groupId)
	}
	return nil
}

func (fm *FlowsManager) AddGroup(ctx context.Context, group *common.Group) {
	groupIdStr := group.Id
	if _, ok := fm.Groups.Load(groupIdStr); !ok {
		org := fm.GetOrg(group.OrgId)
		if org == nil {
			fm.log.Error("Org with ID %s not found for Group %s", group.OrgId, group.Id)
			return
		}
		kv, err := nats_pkg.CreateGroupKeyValueStore(ctx, org.OrgHash, group.GroupUID, fm.log, fm.JetStream, fm.NumStreamReplicas)
		if err != nil {
			fm.log.Error("Failed to create KeyValue store for Group %s: %v", group.Id, err)
		} else {
			group.KvStore = kv
		}

		fm.Groups.Store(groupIdStr, group)
	} else {
		fm.log.Error("Group with ID %s already exists", group.Id)
	}
}

func (fm *FlowsManager) AddGroups(ctx context.Context, groups []*common.Group) {
	for _, group := range groups {
		fm.AddGroup(ctx, group)
	}
}

func (fm *FlowsManager) UpdateGroup(group *common.Group) error {
	groupIdStr := group.Id
	if value, ok := fm.Groups.Load(groupIdStr); ok {
		// The group comes from admin_api without its KV store (json:"-"):
		// it keeps the one it had, or the group's nodes would lose it.
		if current, ok := value.(*common.Group); ok && current != nil && group.KvStore == nil {
			group.KvStore = current.KvStore
		}
		fm.Groups.Store(groupIdStr, group)
		return nil
	} else {
		fm.log.Error("Group with ID %s not found", group.Id)
		return common.ErrNotFound
	}
}

func (fm *FlowsManager) DeleteGroup(ctx context.Context, groupId string) error {
	var mlModelsToDelete []string
	fm.MLModels.Range(func(key, value interface{}) bool {
		if mlModel, ok := value.(*common.MLModel); ok { // Asumindo que value es *MLModel
			if mlModel.GroupId == groupId {
				mlModelsToDelete = append(mlModelsToDelete, mlModel.Id)
			}
		}
		return true
	})
	for _, mlModelId := range mlModelsToDelete {
		mlModelIdStr := mlModelId
		fm.MLModels.Delete(mlModelIdStr)
	}

	var digitalTwinsToDelete []string
	fm.DigitalTwins.Range(func(key, value interface{}) bool {
		if digitalTwin, ok := value.(*common.DigitalTwin); ok { // Asumindo que value es *DigitalTwin
			if digitalTwin.GroupId == groupId {
				digitalTwinsToDelete = append(digitalTwinsToDelete, digitalTwin.Id)
			}
		}
		return true
	})
	for _, digitalTwinId := range digitalTwinsToDelete {
		fm.DeleteDigitalTwin(ctx, digitalTwinId)
	}

	groupIdStr := groupId
	if _, ok := fm.Groups.Load(groupIdStr); ok {
		fm.Groups.Delete(groupIdStr)
	}

	return nil
}

func (fm *FlowsManager) GetGroupKvStore(groupId string) *nats_pkg.KVStore {
	group := fm.GetGroup(groupId)
	if group == nil {
		fm.log.Errorf("Group with ID %s not found", groupId)
		return nil
	}
	return group.KvStore
}
