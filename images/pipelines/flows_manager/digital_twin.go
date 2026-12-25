package flows_manager

import (
	"context"
	"encoding/json"
	"fmt"
	"pipelines/common"
	nats_pkg "pipelines/nats"
	"pipelines/nodes"
	"pipelines/utils"
	"strconv"
	"strings"

	"github.com/nats-io/nats.go"
)

func (fm *FlowsManager) GetDigitalTwins() []*common.DigitalTwin {
	var digitalTwins []*common.DigitalTwin
	fm.DigitalTwins.Range(func(key, value interface{}) bool {
		digitalTwins = append(digitalTwins, value.(*common.DigitalTwin))
		return true
	})
	return digitalTwins
}

func (fm *FlowsManager) GetDigitalTwin(digitalTwinId int) *common.DigitalTwin {
	digitalTwinIdStr := strconv.Itoa(digitalTwinId)
	if digitalTwin, ok := fm.DigitalTwins.Load(digitalTwinIdStr); ok {
		return digitalTwin.(*common.DigitalTwin)
	}
	return nil
}

func (fm *FlowsManager) GetDigitalTwinsInOrg(orgId int) []*common.DigitalTwin {
	var digitalTwins []*common.DigitalTwin
	fm.DigitalTwins.Range(func(key, value interface{}) bool {
		digitalTwin := value.(*common.DigitalTwin)
		if digitalTwin.OrgId == orgId {
			digitalTwins = append(digitalTwins, digitalTwin)
		}
		return true
	})

	return digitalTwins
}

func (fm *FlowsManager) AddDigitalTwin(ctx context.Context, digitalTwin *common.DigitalTwin, createPipeline bool) {
	digitalTwinIdStr := strconv.Itoa(digitalTwin.Id)
	if _, ok := fm.DigitalTwins.Load(digitalTwinIdStr); !ok {
		org := fm.GetOrg(digitalTwin.OrgId)
		if org == nil {
			fm.log.Error("Org with ID %d not found for Digital Twin %d", digitalTwin.OrgId, digitalTwin.Id)
			return
		}
		kv, err := nats_pkg.CreateDigitalTwinKeyValueStore(ctx, org.OrgHash, digitalTwin.DigitalTwinUid, fm.log, fm.JetStream, fm.NumStreamReplicas)
		if err != nil {
			fm.log.Error("Failed to create KeyValue store for Digital Twin %d: %v", digitalTwin.Id, err)
		} else {
			digitalTwin.KvStore = kv
		}

		if createPipeline && !fm.canRunPipeline(digitalTwin) {
			// At start-up the GPU replicas may simply not be up yet, so
			// no "no GPU" error is announced from here.
			digitalTwin.Pipeline = nil
			fm.skipPipelineOnThisReplica(ctx, digitalTwin, false)
		} else if createPipeline {
			digitalTwin.Pipeline = fm.createPipeline(ctx, digitalTwin, org, "create")
			digitalTwin.PipelineStatusSubscription = fm.SetPipelineStatusSubscription(ctx, digitalTwin)
		} else {
			digitalTwin.Pipeline = nil
		}
		fm.DigitalTwins.Store(digitalTwinIdStr, digitalTwin)
		// the Telegram channel of its chat (chat_telegram.go)
		fm.SyncChatTelegramChannel(ctx, digitalTwin)
	} else {
		fm.log.Error("Digital Twin with ID %d already exists", digitalTwin.Id)
	}
}

func (fm *FlowsManager) AddDigitalTwins(ctx context.Context, digitalTwins []*common.DigitalTwin) {
	for _, digitalTwin := range digitalTwins {
		fm.AddDigitalTwin(ctx, digitalTwin, true)
	}
}

func (fm *FlowsManager) CreatePipelineInDigitalTwin(ctx context.Context, digitalTwinId int) {
	fm.log.Infof("Creating pipeline for digital twin %d", digitalTwinId)

	digitalTwin := fm.GetDigitalTwin(digitalTwinId)
	if digitalTwin == nil {
		fm.log.Errorf("Digital twin %d not found", digitalTwinId)
		return
	}

	if !fm.canRunPipeline(digitalTwin) {
		fm.skipPipelineOnThisReplica(ctx, digitalTwin, true)
		return
	}

	if digitalTwin.Pipeline != nil {
		digitalTwin.Pipeline.StopStatusPublisher()
		digitalTwin.Pipeline.Stop(ctx, "create")
	}
	// The old subscription answers for the old pipeline object (it is
	// captured when subscribing), or is the no-GPU handler: replace it.
	if digitalTwin.PipelineStatusSubscription != nil {
		digitalTwin.PipelineStatusSubscription.Unsubscribe()
		digitalTwin.PipelineStatusSubscription = nil
	}
	org := fm.GetOrg(digitalTwin.OrgId)
	if org == nil {
		fm.log.Errorf("Organization with ID %d not found for digital twin %d", digitalTwin.OrgId, digitalTwinId)
		return
	}
	digitalTwin.Pipeline = fm.createPipeline(ctx, digitalTwin, org, "create")
	digitalTwin.PipelineStatusSubscription = fm.SetPipelineStatusSubscription(ctx, digitalTwin)
	digitalTwin.Pipeline.Start(ctx, true)
	digitalTwin.Pipeline.StartStatusPublisher(ctx)
}

func (fm *FlowsManager) UpdatePipelineInDigitalTwin(ctx context.Context, digitalTwinId int) {
	fm.remakePipelineInDigitalTwin(ctx, digitalTwinId, true)
}

// remakePipelineInDigitalTwin makes the pipeline of a digital twin again from its data; start: and starts it (else it is
// left stopped)
func (fm *FlowsManager) remakePipelineInDigitalTwin(ctx context.Context, digitalTwinId int, start bool) {
	fm.log.Infof("Updating pipeline for digital twin %d", digitalTwinId)

	digitalTwin := fm.GetDigitalTwin(digitalTwinId)
	if digitalTwin == nil {
		fm.log.Errorf("Digital twin %d not found", digitalTwinId)
		return
	}

	if !fm.canRunPipeline(digitalTwin) {
		fm.skipPipelineOnThisReplica(ctx, digitalTwin, true)
		return
	}

	if digitalTwin.Pipeline != nil {
		digitalTwin.Pipeline.StopStatusPublisher()
		digitalTwin.Pipeline.Stop(ctx, "update")
	}
	// The old subscription answers for the old pipeline object (it is
	// captured when subscribing), or is the no-GPU handler: replace it.
	if digitalTwin.PipelineStatusSubscription != nil {
		digitalTwin.PipelineStatusSubscription.Unsubscribe()
		digitalTwin.PipelineStatusSubscription = nil
	}
	org := fm.GetOrg(digitalTwin.OrgId)
	if org == nil {
		fm.log.Errorf("Organization with ID %d not found for digital twin %d", digitalTwin.OrgId, digitalTwinId)
		return
	}
	digitalTwin.Pipeline = fm.createPipeline(ctx, digitalTwin, org, "update")
	digitalTwin.PipelineStatusSubscription = fm.SetPipelineStatusSubscription(ctx, digitalTwin)
	if start {
		digitalTwin.Pipeline.Start(ctx, false)
	} else {
		digitalTwin.Pipeline.SetStatus(ctx, common.PipelineStatusStopped)
	}
	digitalTwin.Pipeline.StartStatusPublisher(ctx)
}

// SetPipelineStatusSubscription answers what the viewers of the digital
// twin ask on its sim2state topic. The pipeline status, to anyone who may
// publish there. The chat history and its charts, only on the user's own
// copy of the topic (utils.UserChatSubject): the user is the one in the
// subject, never a field of the message, and the answer goes to that
// user's inbox.
func (fm *FlowsManager) SetPipelineStatusSubscription(ctx context.Context, digitalTwin *common.DigitalTwin) *common.SubscriptionGroup {
	p := digitalTwin.Pipeline
	sim2stateTopic := fm.GetTopicByTopicRef(p.GetAssetId(), p.GetDigitalTwinId(), "sim2state")
	if sim2stateTopic == nil {
		fm.log.Errorf("No sim2state topic is set for digital twin %d", digitalTwin.Id)
		return nil
	}
	sim2stateSubject := utils.TopicToNatsSubject(sim2stateTopic.TopicType, sim2stateTopic.GroupUid, sim2stateTopic.TopicUid)

	handle := func(msg *nats.Msg, userName string) {
		// the voice of the chat (nodes/chatVoice.go): only on the user's own subject, answered apart (an
		// audio takes seconds to transcribe or to synthesize)
		if msg.Header != nil && msg.Header.Get(nodes.ChatVoiceRequestHeader) != "" {
			if userName == "" {
				fm.log.Warnf("Digital twin %d: voice request ignored, it came on %s and not on the user's subject",
					digitalTwin.Id, msg.Subject)
				return
			}
			common.Go(fm.log, "chat voice", func() { nodes.HandleChatVoiceRequest(ctx, fm, digitalTwin.Id, msg, userName) })
			return
		}
		var rawMessage map[string]interface{}
		if err := json.Unmarshal(msg.Data, &rawMessage); err != nil {
			fm.log.Errorf("failed to unmarshal message for digital twin %d: %v", digitalTwin.Id, err)
			return
		}
		action, _ := rawMessage["action"].(string)
		switch action {
		case "queryPipelineStatus":
			pipelineStatus := p.GetStatus().String()
			replicaIndexLeader := p.GetReplicaIndexLeader(ctx)
			payload := common.PipelineStatusMessage{
				PipelineStatus:     pipelineStatus,
				ReplicaIndexLeader: replicaIndexLeader,
			}
			p.PublishPipelineStatus(payload)
		case "queryChatMessages", "queryChatChart", "queryRemoveChatMessages":
			if userName == "" {
				fm.log.Warnf("Digital twin %d: %s ignored, it came on %s and not on the user's subject (%s)",
					digitalTwin.Id, action, msg.Subject, utils.AllUsersChatSubject(sim2stateSubject))
				return
			}
			switch action {
			case "queryChatMessages":
				p.PublishChatMessages(ctx, userName)
			case "queryChatChart":
				if chartId, _ := rawMessage["chartId"].(string); chartId != "" {
					p.PublishChatChart(ctx, userName, chartId)
				}
			case "queryRemoveChatMessages":
				p.ClearChatMessagesHistory(ctx, userName)
			}
		}
	}

	queueName := fmt.Sprintf("pipeline_status_%s", digitalTwin.DigitalTwinUid)
	sub, err := fm.NatsQueueSubscribe(sim2stateSubject, queueName, func(msg *nats.Msg) {
		handle(msg, "")
	})
	if err != nil {
		fm.log.Errorf("Failed to subscribe to status subject for digital twin %d: %v", digitalTwin.Id, err)
		return nil
	}
	userSub, err := fm.NatsQueueSubscribe(utils.AllUsersChatSubject(sim2stateSubject), queueName, func(msg *nats.Msg) {
		userName, ok := utils.UserOfChatSubject(msg.Subject, sim2stateSubject)
		if !ok {
			fm.log.Warnf("Digital twin %d: message on %s without a valid user", digitalTwin.Id, msg.Subject)
			return
		}
		handle(msg, userName)
	})
	if err != nil {
		fm.log.Errorf("Failed to subscribe to the users' status subject for digital twin %d: %v", digitalTwin.Id, err)
	}
	return common.NewSubscriptionGroup(sub, userSub)
}

func (fm *FlowsManager) DeleteDigitalTwin(ctx context.Context, digitalTwinId int) error {
	digitalTwinIdStr := strconv.Itoa(digitalTwinId)
	if entry, ok := fm.DigitalTwins.Load(digitalTwinIdStr); ok {
		digitalTwin := entry.(*common.DigitalTwin)
		fm.StopChatTelegramChannel(digitalTwinId)
		if digitalTwin.PipelineStatusSubscription != nil {
			digitalTwin.PipelineStatusSubscription.Unsubscribe()
		}
		if digitalTwin.Pipeline != nil {
			digitalTwin.Pipeline.StopStatusPublisher()
			digitalTwin.Pipeline.Stop(ctx, "delete")
		}
		fm.DigitalTwins.Delete(digitalTwinIdStr)
		fm.DeleteDigitalTwinTopicsRefByDTid(digitalTwinId)

		// Its Parquet FEM results in the bucket, those of the root of its
		// folder (before slides had models) and of its slides (admin_api
		// removes the rest of the digital twin's files).
		if err := fm.deleteFemResultsParquet(ctx, digitalTwin, "", ""); err != nil {
			fm.log.Errorf("Digital twin %d: %v", digitalTwinId, err)
		}
		if fm.S3Client != nil && fm.S3BucketName != "" {
			slides := fmt.Sprintf("org_data/org_%d/group_%d/digitalTwin_%d/slides/", digitalTwin.OrgId, digitalTwin.GroupId, digitalTwin.Id)
			if err := utils.DeleteS3Prefix(ctx, fm.S3Client, fm.S3BucketName, slides); err != nil {
				fm.log.Errorf("Digital twin %d: %v", digitalTwinId, err)
			}
		}

		return nil
	}
	return common.ErrNotFound
}

func (fm *FlowsManager) UpdateDigitalTwin(updatedDigitalTwin *common.DigitalTwin) error {
	digitalTwinIdStr := strconv.Itoa(updatedDigitalTwin.Id)
	if entry, ok := fm.DigitalTwins.Load(digitalTwinIdStr); ok {
		digitalTwin := entry.(*common.DigitalTwin)
		digitalTwin.Description = updatedDigitalTwin.Description
		digitalTwin.Type = updatedDigitalTwin.Type
		digitalTwin.DashboardID = updatedDigitalTwin.DashboardID
		digitalTwin.MaxNumResFemFiles = updatedDigitalTwin.MaxNumResFemFiles
		digitalTwin.ChatAssistantEnabled = updatedDigitalTwin.ChatAssistantEnabled
		digitalTwin.ChatAssistantLanguage = updatedDigitalTwin.ChatAssistantLanguage
		digitalTwin.ChatAssistantSecondLanguage = updatedDigitalTwin.ChatAssistantSecondLanguage
		digitalTwin.ChatAssistantVoiceLanguage = updatedDigitalTwin.ChatAssistantVoiceLanguage
		digitalTwin.ChatMobileVoiceEnabled = updatedDigitalTwin.ChatMobileVoiceEnabled
		digitalTwin.ChatTelegramChatId = updatedDigitalTwin.ChatTelegramChatId
		digitalTwin.DigitalTwinSimulationFormat = updatedDigitalTwin.DigitalTwinSimulationFormat
		digitalTwin.DashboardURL = updatedDigitalTwin.DashboardURL
		digitalTwin.SensorsRef = updatedDigitalTwin.SensorsRef
		digitalTwin.PipelineFileName = updatedDigitalTwin.PipelineFileName
		digitalTwin.PipelineFileLastModifDate = updatedDigitalTwin.PipelineFileLastModifDate
		digitalTwin.PipelineFileData = updatedDigitalTwin.PipelineFileData
		digitalTwin.PipelineRequiresGpu = updatedDigitalTwin.PipelineRequiresGpu

		fm.DigitalTwins.Store(digitalTwinIdStr, digitalTwin)
		// its chat may have got, changed or lost its Telegram chat
		fm.SyncChatTelegramChannel(context.Background(), digitalTwin)
		return nil
	}
	return common.ErrNotFound
}

func (fm *FlowsManager) GetDigitalTwinKvStore(digitalTwinId int) *nats_pkg.KVStore {
	digitalTwin := fm.GetDigitalTwin(digitalTwinId)
	if digitalTwin == nil {
		return nil
	}
	return digitalTwin.KvStore
}

func (fm *FlowsManager) AddDigitalTwinTopicsRef(digitalTwinTopics []*common.DigitalTwinTopic) {
	for _, digitalTwinTopic := range digitalTwinTopics {
		topicIdStr := strconv.Itoa(digitalTwinTopic.TopicId)
		value, ok := fm.Topics.Load(topicIdStr)
		if !ok {
			fm.log.Errorf("Topic with ID %d does not exist", digitalTwinTopic.TopicId)
			return
		}
		topic := value.(*common.Topic)
		key := makeDigitalTwinTopicRefKey(digitalTwinTopic.DigitalTwinId, digitalTwinTopic.TopicRef)
		if _, exists := fm.DigitalTwinTopicsRef.Load(key); !exists {
			fm.DigitalTwinTopicsRef.Store(key, topic)
			fm.log.Infof("Added Digital Twin Topic Reference: %s", key)
		} else {
			fm.log.Warnf("Digital Twin Topic Reference already exists: %s", key)
		}
	}
}

func (fm *FlowsManager) AddDigitalTwinTopicRef(digitalTwinId int, topicRef string, topicId int) error {
	topicIdStr := strconv.Itoa(topicId)
	value, ok := fm.Topics.Load(topicIdStr)
	if !ok {
		fm.log.Errorf("Topic with ID %d does not exist", topicId)
		return common.ErrNotFound
	}
	topic := value.(*common.Topic)
	key := makeDigitalTwinTopicRefKey(digitalTwinId, topicRef)
	if _, exists := fm.DigitalTwinTopicsRef.Load(key); !exists {
		fm.DigitalTwinTopicsRef.Store(key, topic)
		fm.log.Infof("Added Digital Twin Topic Reference: %s", key)
		return nil
	}
	fm.log.Warn("Digital Twin Topic Reference already exists: %s", key)
	return common.ErrAlreadyExists
}

func (fm *FlowsManager) GetTopicByADigitalTwinId(digitalTwinId int, topicRef string) *common.Topic {
	indexKey := makeDigitalTwinTopicRefKey(digitalTwinId, topicRef)
	if value, ok := fm.DigitalTwinTopicsRef.Load(indexKey); ok {
		return value.(*common.Topic)
	}
	return nil
}

func (fm *FlowsManager) GetTopicsByDigitalTwinId(digitalTwinId int) map[string]*common.Topic {
	topicsMap := make(map[string]*common.Topic)
	prefix := "dt:" + strconv.Itoa(digitalTwinId) + ":" // Assuming format is "dt:<digitalTwinId>:topicRef:<topicRef>"
	fm.DigitalTwinTopicsRef.Range(func(key, value interface{}) bool {
		digitalTwinTopicRefKey := key.(string)
		if strings.HasPrefix(digitalTwinTopicRefKey, prefix) {
			topic := value.(*common.Topic)
			topicRef := strings.Split(digitalTwinTopicRefKey, ":")[3] // Assuming format is "dt:<digitalTwinId>:topicRef:<topicRef>"
			topicsMap[topicRef] = topic
		}
		return true
	})
	return topicsMap
}

func (fm *FlowsManager) DeleteDigitalTwinTopicsRefByDTid(digitalTwinId int) error {
	var digitalTwinTopicRefKeysToDelete []common.DigitalTwinTopic
	prefix := "dt:" + strconv.Itoa(digitalTwinId) + ":" // Assuming format is "dt:<digitalTwinId>:topicRef:<topicRef>"
	fm.DigitalTwinTopicsRef.Range(func(key, value interface{}) bool {
		digitalTwinTopicRefKey := key.(string)
		if strings.HasPrefix(digitalTwinTopicRefKey, prefix) {
			topic := value.(*common.Topic)
			digitalTwinTopic := common.DigitalTwinTopic{
				DigitalTwinId: digitalTwinId,
				TopicRef:      strings.Split(digitalTwinTopicRefKey, ":")[3], // Assuming format is "dt:<digitalTwinId>:topicRef:<topicRef>"
				TopicId:       topic.Id,
			}
			digitalTwinTopicRefKeysToDelete = append(digitalTwinTopicRefKeysToDelete, digitalTwinTopic)
		}
		return true
	})

	for _, topic := range digitalTwinTopicRefKeysToDelete {
		fm.DeleteDigitalTwinTopicRef(topic.DigitalTwinId, topic.TopicRef)
	}
	return nil
}

func (fm *FlowsManager) DeleteDigitalTwinTopicRef(digitalTwinId int, topicRef string) error {
	key := makeDigitalTwinTopicRefKey(digitalTwinId, topicRef)
	if _, ok := fm.DigitalTwinTopicsRef.Load(key); ok {
		fm.DigitalTwinTopicsRef.Delete(key)
		return nil
	}
	return common.ErrNotFound
}

func (fm *FlowsManager) GetNumOfNodesOfPipeline(digitalTwin *common.DigitalTwin) int {
	numNodes := 0
	var pipelineNodes []common.PipelineNode
	if err := json.Unmarshal([]byte(digitalTwin.PipelineFileData), &pipelineNodes); err != nil {
		fm.log.Errorf("Failed to unmarshal pipeline file data: %v", err)
	}
	numNodes = len(pipelineNodes)

	return numNodes
}

func (fm *FlowsManager) CheckIfNodeExistInPipelineFile(digitalTwin *common.DigitalTwin, node *common.NodeData) bool {
	var pipelineNodes []common.PipelineNode
	if err := json.Unmarshal([]byte(digitalTwin.PipelineFileData), &pipelineNodes); err != nil {
		fm.log.Errorf("Failed to unmarshal pipeline file data: %v", err)
		return false
	}

	for _, n := range pipelineNodes {
		if n.Name == node.NodeUid && n.Type == node.Type {
			return true
		}
	}
	return false
}

func (fm *FlowsManager) GetS3DigitalTwinFolderInfo(ctx context.Context, groupId int, digitalTwinId int, folder string, slideId, fem string) []*common.S3FolderFileInfo {
	return fm.Admin.GetS3DigitalTwinFolderInfo(ctx, groupId, digitalTwinId, folder, slideId, fem)
}

func makeDigitalTwinTopicRefKey(digitalTwinId int, topicRef string) string {
	return fmt.Sprintf("dt:%d:topicRef:%s", digitalTwinId, topicRef)
}
