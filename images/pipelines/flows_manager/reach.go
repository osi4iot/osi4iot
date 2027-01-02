package flows_manager

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"slices"
	"sync"
	"time"

	"pipelines/agentdata/graphtext"
	"pipelines/common"
)

// What a limited tab and a person with a role by folders reach in a group (docs/roles_por_carpetas.md §5.2). Both are
// asked to admin_api and kept for half a minute.

const reachTTL = 30 * time.Second

type reachEntry struct {
	reach *common.Reach
	at    time.Time
}

type reachCache struct{ entries sync.Map }

func (c *reachCache) get(key string, ask func() (*common.Reach, error)) (*common.Reach, error) {
	if e, ok := c.entries.Load(key); ok && time.Since(e.(reachEntry).at) < reachTTL {
		return e.(reachEntry).reach, nil
	}
	reach, err := ask()
	if err != nil {
		return nil, err
	}
	c.entries.Store(key, reachEntry{reach: reach, at: time.Now()})
	return reach, nil
}

var personReaches, tabReaches reachCache

var errNoAdmin = errors.New("the platform administration is not available")

// PersonReach: see common.Manager.
func (fm *FlowsManager) PersonReach(ctx context.Context, groupId, login string) (*common.Reach, error) {
	return personReaches.get(groupId+"/"+login, func() (*common.Reach, error) {
		if fm.Admin == nil {
			return nil, errNoAdmin
		}
		return fm.Admin.GetGroupReach(ctx, groupId, login)
	})
}

// LimitedReach: see common.Manager.
func (fm *FlowsManager) LimitedReach(ctx context.Context, groupId, assetId, digitalTwinId string) (*common.Reach, error) {
	return tabReaches.get(groupId+"/"+digitalTwinId, func() (*common.Reach, error) {
		if fm.Admin == nil {
			return nil, errNoAdmin
		}
		graph, err := fm.Admin.GetAssetGraph(ctx, groupId)
		if err != nil {
			return nil, err
		}
		return limitedReach(graph, assetId, fm.GetTopicsByDigitalTwinId(digitalTwinId))
	})
}

func limitedReach(graph *graphtext.Graph, assetId string, twinTopics map[string]*common.Topic) (*common.Reach, error) {
	assets, topics := graphtext.Within(graph, assetId)
	if len(assets) == 0 {
		return nil, fmt.Errorf("the asset of the digital twin is not in the asset graph of its group")
	}
	for _, ref := range slices.Sorted(maps.Keys(twinTopics)) {
		topics = append(topics, twinTopics[ref].TopicUid)
	}
	reach := common.ReachOf(assets, topics)
	reach.RootAssetUid = assets[0]
	return reach, nil
}
