package flows_manager

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"pipelines/common"
	"pipelines/nodes"
	"pipelines/utils"
	"strings"
	"sync"
	"time"

	leader_election "pipelines/leader_election"
)

type Pipeline struct {
	OrgId                  string
	OrgHash                string
	GroupId                string
	AssetId                string
	DigitalTwinId          string
	DigitalTwinUid         string
	DigitalTwinDescription string
	Fm                     *FlowsManager
	Status                 common.PipelineStatus
	NodesData              map[string]*common.NodeData
	Wires                  map[string]*common.Wire
	Nodes                  map[string]common.Node
	NodeOutputWires        map[string][][]*common.Wire // key: "nodeID" -> [][]*Wire (wires that leave the node)
	NodeInputWires         map[string][]*common.Wire   // key: "nodeID" -> []*Wire (wires that arrive at the node)
	NodeOutputByIndex      map[string][]*common.Wire   // key: "nodeID:outputIndex" -> []*Wire
	LeaderElector          *leader_election.LeaderElector
	RequiresGpu            bool // created only on GPU replicas
	mu                     sync.RWMutex
	statusPublisherCancel  context.CancelFunc
	statusPublisherWg      sync.WaitGroup
	tabStatus              map[string]common.PipelineStatus // by the uid of the tab, of the enabled ones
	electing               bool                             // the leader elector runs (its Start is not to be called twice)
	stopForgetting         context.CancelFunc               // ends forgetOldState
}

type PipelineCreationError struct {
	ErrorMessages []string
}

func (p *PipelineCreationError) Error() string {
	return fmt.Sprintf("Pipeline creation failed with %d errors:\n%s",
		len(p.ErrorMessages), strings.Join(p.ErrorMessages, "\n"))
}

func (p *PipelineCreationError) AddErrorMsg(errMsg string) {
	p.ErrorMessages = append(p.ErrorMessages, errMsg)
}

func (fm *FlowsManager) createPipeline(
	ctx context.Context,
	digitalTwin *common.DigitalTwin,
	org *common.Org,
	action string,
) *Pipeline {
	pipelineData := &common.PipelineData{
		OrgId:                  digitalTwin.OrgId,
		OrgHash:                org.OrgHash,
		GroupId:                digitalTwin.GroupId,
		AssetId:                digitalTwin.AssetId,
		DigitalTwinId:          digitalTwin.Id,
		DigitalTwinUid:         digitalTwin.DigitalTwinUid,
		DigitalTwinDescription: digitalTwin.Description,
		FileData:               digitalTwin.PipelineFileData,
		FileName:               digitalTwin.PipelineFileName,
		FileLastModifDate:      digitalTwin.PipelineFileLastModifDate,
		RequiresGpu:            fm.usesGpuReplicas(digitalTwin),
	}

	pipeline, err := fm.createPipelineInstanceFromData(ctx, pipelineData)
	if err != nil {
		errorDetails := fmt.Sprintf("Failed to create pipeline for Digital Twin %s: %v", digitalTwin.Id, err)
		fm.log.Errorf("%s", errorDetails)
		pipeline.LogPipelineError("Pipeline creation failed", errorDetails)
		pipeline.SetStatus(ctx, common.PipelineStatusError)
	} else {
		msg := fmt.Sprintf("Pipeline of digital twin '%s' created successfully", digitalTwin.Description)
		fm.log.Info(msg)
		if action == "create" {
			pipeline.LogPipelineInfo(msg)
			pipeline.SetStatus(ctx, common.PipelineStatusCreated)
		}
	}

	return pipeline
}

func (fm *FlowsManager) createPipelineInstanceFromData(ctx context.Context, pd *common.PipelineData) (*Pipeline, error) {
	pipelineErrors := &PipelineCreationError{}

	pipeline := &Pipeline{
		OrgId:                  pd.OrgId,
		OrgHash:                pd.OrgHash,
		GroupId:                pd.GroupId,
		AssetId:                pd.AssetId,
		DigitalTwinId:          pd.DigitalTwinId,
		DigitalTwinUid:         pd.DigitalTwinUid,
		DigitalTwinDescription: pd.DigitalTwinDescription,
		RequiresGpu:            pd.RequiresGpu,
		Fm:                     fm,
		Status:                 common.PipelineStatusUnknown,
		NodesData:              make(map[string]*common.NodeData),
		Wires:                  make(map[string]*common.Wire),
		Nodes:                  make(map[string]common.Node),
		NodeOutputWires:        make(map[string][][]*common.Wire),
		NodeInputWires:         make(map[string][]*common.Wire),
		NodeOutputByIndex:      make(map[string][]*common.Wire),
		tabStatus:              make(map[string]common.PipelineStatus),
	}

	replicaIndex := fm.ReplicaIndex
	orgHash := pipeline.OrgHash
	elementType := "pipeline"
	elementID := pipeline.DigitalTwinUid
	kv := fm.GetLeaderKvStore()
	leaderElector, err := leader_election.NewLeaderElector(replicaIndex, orgHash, elementType, elementID, kv, 10*time.Second, fm.log)
	if err != nil {
		pipelineErrors.AddErrorMsg(fmt.Sprintf("Failed to create leader elector: %v", err))
	} else {
		pipeline.LeaderElector = leaderElector
	}

	tabs, err := common.ParsePipelineTabs(pd.FileData)
	if err != nil {
		fm.log.Errorf("Failed to unmarshal pipeline file data: %v", err)
		pipelineErrors.AddErrorMsg(err.Error())
	}
	pipelineErrors.ErrorMessages = append(pipelineErrors.ErrorMessages, pipeline.addTabs(ctx, tabs)...)

	if len(pipelineErrors.ErrorMessages) > 0 {
		return pipeline, pipelineErrors
	}
	return pipeline, nil
}

func (fm *FlowsManager) CreatePipelineWire(ctx context.Context, wire *common.Wire) *common.Wire {
	ctx, cancel := context.WithCancel(ctx)
	channel := make(chan common.Message, 10)
	newWire := &common.Wire{
		WireUid:         wire.WireUid,
		Name:            wire.Name,
		NodeIniUid:      wire.NodeIniUid,
		NodeEndUid:      wire.NodeEndUid,
		NiniOutputIndex: wire.NiniOutputIndex,
		Ctx:             ctx,
		Cancel:          cancel,
		BufferSize:      10,
		Channel:         channel,
	}
	return newWire

}

func (p *Pipeline) AddWire(newWire *common.Wire) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if _, exists := p.Wires[newWire.WireUid]; !exists {
		p.Wires[newWire.WireUid] = newWire
		err := p.addWireToPipelineUnsafe(newWire)
		if err != nil {
			p.Fm.log.Errorf("Failed to add wire %d to digital twin %s: %v", newWire.WireUid, p.DigitalTwinId, err)
		}
	} else {
		p.Fm.log.Warnf("Wire with UID %d already exists", newWire.WireUid)
	}
}

func (p *Pipeline) addWireToPipelineUnsafe(wire *common.Wire) error {
	// Validate that the node NodeIniId exists
	nodeIni := p.Nodes[wire.NodeIniUid]
	if nodeIni == nil {
		return fmt.Errorf("from node %s not found", wire.NodeIniUid)
	}

	// Validate that the node NodeEndId exists
	nodeEnd := p.Nodes[wire.NodeEndUid]
	if nodeEnd == nil {
		return fmt.Errorf("to node %s not found", wire.NodeEndUid)
	}

	// Validate that the output index is valid
	if wire.NiniOutputIndex >= nodeIni.GetNumOutputs() {
		return fmt.Errorf("output index %d exceeds node %s outputs (%d)",
			wire.NiniOutputIndex, wire.NodeIniUid, nodeIni.GetNumOutputs())
	}

	// Update NodeOutputByIndex
	outputIndexKey := makePipelineNodeOutputIndexKey(wire.NodeIniUid, wire.NiniOutputIndex)
	existingWires, exists := p.NodeOutputByIndex[outputIndexKey]
	if exists {
		existsWire := false
		for _, w := range existingWires {
			if w.WireUid == wire.WireUid {
				existsWire = true
				break
			}
		}
		if !existsWire {
			existingWires = append(existingWires, wire)
			p.NodeOutputByIndex[outputIndexKey] = existingWires
		}
	} else {
		// Create a new slice for this output index
		p.NodeOutputByIndex[outputIndexKey] = []*common.Wire{wire}
	}

	// Update indices
	p.updatePipelineWiresIndexUnsafe(wire, true)
	p.updatePipelineNodeWireIndicesUnsafe(wire, true)

	return nil
}

func (p *Pipeline) ClearChatMessagesHistory(ctx context.Context, userName string) {
	state2simTopic := p.Fm.GetTopicByTopicRef(p.GetAssetId(), p.GetDigitalTwinId(), "state2sim")
	state2simSubject := utils.TopicToNatsSubject(state2simTopic.TopicType, state2simTopic.GroupUid, state2simTopic.TopicUid)

	if state2simSubject == "" {
		p.Fm.Log().Errorf("No state2sim subject is set for digital twin %s", p.DigitalTwinId)
		return
	}

	kvStore := p.Fm.GetDigitalTwinKvStore(p.GetDigitalTwinId())
	// the conversation and its charts
	if err := utils.DeleteChatHistory(ctx, p.Fm.Log(), kvStore, userName, p.GetOrgHash(), p.GetDigitalTwinUid()); err != nil {
		p.Fm.Log().Warnf("Chat history of %s in digital twin %s not deleted: %v", userName, p.GetDigitalTwinId(), err)
	}
	// and the files the user attached to it
	if client, bucket := p.Fm.GetS3Client(), p.Fm.GetS3BucketName(); client != nil && bucket != "" {
		prefix := utils.ChatAttachmentsUserPrefix(p.GetOrgId(), p.GetGroupId(), p.GetDigitalTwinId(), userName)
		if err := utils.DeleteS3Prefix(ctx, client, bucket, prefix); err != nil {
			p.Fm.Log().Warnf("Chat attachments of %s in digital twin %s not deleted: %v", userName, p.GetDigitalTwinId(), err)
		}
		// and the Blender scene of the conversation
		prefix = utils.BlenderScenesUserPrefix(p.GetOrgId(), p.GetGroupId(), p.GetDigitalTwinId(), userName)
		if err := utils.DeleteS3Prefix(ctx, client, bucket, prefix); err != nil {
			p.Fm.Log().Warnf("Blender scene of %s in digital twin %s not deleted: %v", userName, p.GetDigitalTwinId(), err)
		}
	}

	var chatMessages []utils.ChatMessage = []utils.ChatMessage{}
	payload := ChatMessagesPayload{
		UserName:     userName,
		ChatMessages: chatMessages,
	}
	jsonData, err := json.Marshal(payload)
	if err != nil {
		p.Fm.Log().Errorf("failed to marshal message for digital twin %s: %w", p.GetDigitalTwinId(), err)
		return
	}
	err = p.Fm.NatsPublish(utils.UserInboxSubject(userName, state2simSubject), jsonData)
	if err != nil {
		p.Fm.Log().Errorf("failed to publish message for digital twin %s: %v", p.GetDigitalTwinId(), err)
		return
	}
}

func (p *Pipeline) CreateTelegramListenNodes(ctx context.Context, org *common.Org) error {
	nodesData := []*common.NodeData{}
	for _, node := range p.NodesData {
		if node.Type == "TelegramListen" {
			nodeUid := node.NodeUid
			if p.GetNode(nodeUid) != nil {
				continue
			}
			nodesData = append(nodesData, node)
		}
	}

	pipelineErrors := &PipelineCreationError{}
	for _, nodeData := range nodesData {
		newNode, err := nodes.CreateTelegramListenNode(*nodeData, p.Fm, p, org)
		if err != nil {
			errMsg := fmt.Sprintf("Failed to create node %s: %v.", nodeData.Name, err)
			pipelineErrors.AddErrorMsg(errMsg)
		} else {
			p.mu.Lock()
			p.Nodes[nodeData.NodeUid] = newNode
			p.mu.Unlock()
		}
	}
	if len(pipelineErrors.ErrorMessages) > 0 {
		return pipelineErrors
	}
	return nil
}

// createNode makes a node again. Not under the lock: the node reads its pipeline while it is made.
func (p *Pipeline) createNode(ctx context.Context, nodeUid string) (common.Node, error) {
	nodeData := p.GetNodeData(nodeUid)
	if nodeData == nil {
		return nil, fmt.Errorf("node data with UID %s not found", nodeUid)
	}
	newNode, err := nodes.CreateNode(ctx, *nodeData, p.Fm.log, p.Fm, p)
	if err != nil {
		return nil, err
	}
	p.mu.Lock()
	p.Nodes[nodeUid] = newNode
	p.mu.Unlock()
	return newNode, nil
}

func (p *Pipeline) DeleteWire(wireUid string) error {
	p.mu.Lock()
	defer p.mu.Unlock()

	wire := p.Wires[wireUid]
	if wire == nil {
		return common.ErrNotFound
	}

	// Remove from digital twin wires index
	p.updatePipelineWiresIndexUnsafe(wire, false)

	// Remove from node output and input wires
	p.updatePipelineNodeWireIndicesUnsafe(wire, false)

	// Remove from NodeOutputByIndex
	outputIndexKey := makePipelineNodeOutputIndexKey(wire.NodeIniUid, wire.NiniOutputIndex)
	wires, ok := p.NodeOutputByIndex[outputIndexKey]
	if ok {
		if len(wires) == 1 && wires[0].WireUid == wire.WireUid {
			delete(p.NodeOutputByIndex, outputIndexKey)
		} else {
			// Otherwise, remove the specific wire from the slice
			for i, w := range wires {
				if w.WireUid == wire.WireUid {
					wires = append(wires[:i], wires[i+1:]...)
					break
				}
			}
			p.NodeOutputByIndex[outputIndexKey] = wires
		}
	}

	return nil
}

func (p *Pipeline) GetAssetId() string {
	return p.AssetId
}

func (p *Pipeline) GetDigitalTwinDescription() string {
	return p.DigitalTwinDescription
}

func (p *Pipeline) GetDigitalTwinId() string {
	return p.DigitalTwinId
}

func (p *Pipeline) GetDigitalTwinUid() string {
	return p.DigitalTwinUid
}

func (p *Pipeline) GetGroupId() string {
	return p.GroupId
}

func (p *Pipeline) GetLeaderElector() common.LeaderElector {
	return p.LeaderElector
}

func (p *Pipeline) GetNode(nodeUid string) common.Node {
	p.mu.RLock()
	defer p.mu.RUnlock()
	if node, exists := p.Nodes[nodeUid]; exists {
		return node
	}

	return nil
}

// GetNodes returns the pipeline's nodes (a copy of the list: the pipeline may change meanwhile)
func (p *Pipeline) GetNodes() []common.Node {
	p.mu.RLock()
	defer p.mu.RUnlock()
	nodes := make([]common.Node, 0, len(p.Nodes))
	for _, node := range p.Nodes {
		nodes = append(nodes, node)
	}
	return nodes
}

func (p *Pipeline) GetNodeData(nodeUid string) *common.NodeData {
	p.mu.RLock()
	defer p.mu.RUnlock()
	if nodeData, exists := p.NodesData[nodeUid]; exists {
		return nodeData
	}
	return nil
}

func (p *Pipeline) GetNodeInputWires(nodeUid string) []*common.Wire {
	p.mu.RLock()
	defer p.mu.RUnlock()

	if inputWires, ok := p.NodeInputWires[nodeUid]; ok {
		result := make([]*common.Wire, len(inputWires))
		copy(result, inputWires)
		return result
	}
	return nil
}

func (p *Pipeline) GetNodeOutputIndex(nodeUid string, outputIndex int) []*common.Wire {
	p.mu.RLock()
	defer p.mu.RUnlock()

	indexKey := makePipelineNodeOutputIndexKey(nodeUid, outputIndex)
	if wires, ok := p.NodeOutputByIndex[indexKey]; ok {
		result := make([]*common.Wire, len(wires))
		copy(result, wires)
		return result
	}
	return nil
}

func (p *Pipeline) GetNodeOutputWires(nodeUid string) [][]*common.Wire {
	p.mu.RLock()
	defer p.mu.RUnlock()

	if outputWires, ok := p.NodeOutputWires[nodeUid]; ok {
		result := make([][]*common.Wire, len(outputWires))
		for i, wireSlice := range outputWires {
			result[i] = make([]*common.Wire, len(wireSlice))
			copy(result[i], wireSlice)
		}
		return result
	}
	return nil
}

func (p *Pipeline) GetOrgHash() string {
	return p.OrgHash
}

func (p *Pipeline) GetOrgId() string {
	return p.OrgId
}

func (p *Pipeline) GetPipelineWires() []*common.Wire {
	p.mu.RLock()
	defer p.mu.RUnlock()
	wires := make([]*common.Wire, 0, len(p.Wires))
	for _, wire := range p.Wires {
		wires = append(wires, wire)
	}
	return wires
}

func (p *Pipeline) GetReplicaIndexLeader(ctx context.Context) int {
	replicaIndexLeader := -1
	if p.LeaderElector != nil {
		replicaIndexLeader = p.LeaderElector.GetReplicaIndexLeader(ctx)
	}
	return replicaIndexLeader
}

func (p *Pipeline) GetStatus() common.PipelineStatus {
	p.mu.RLock()
	defer p.mu.RUnlock()
	return p.Status
}

func (p *Pipeline) getNodesSnapshot() map[string]common.Node {
	p.mu.RLock()
	defer p.mu.RUnlock()
	return maps.Clone(p.Nodes)
}

func (p *Pipeline) HandleNodeError(n *common.NodeData, err error) {
	logTopic := p.Fm.GetTopicByTopicRef(p.AssetId, p.DigitalTwinId, "dtmlog")
	logSubject := utils.TopicToNatsSubject(logTopic.TopicType, logTopic.GroupUid, logTopic.TopicUid)

	if logSubject == "" {
		p.Fm.Log().Errorf("Node %s encountered an error but no log subject is set", n.NodeUid)
		return
	}

	description := fmt.Sprintf("Error in a node type %s ", n.Type)
	logData := common.PipelineLog{
		Level:       "error",
		Component:   "node",
		Name:        n.Name,
		Uid:         n.NodeUid,
		Description: description,
		Message:     err.Error(),
	}

	if logJSON, marshallErr := json.Marshal(logData); marshallErr == nil {
		p.Fm.NatsPublish(logSubject, logJSON)
	} else {
		p.Fm.Log().Errorf("Failed to marshal log error data for node %s: %v", n.NodeUid, marshallErr)
	}
}

func (p *Pipeline) HasTelegramListenNodes() bool {
	hasTelegramListenNodes := false
	for _, node := range p.GetNodes() {
		if node.GetType() == "TelegramListen" {
			hasTelegramListenNodes = true
			break
		}
	}
	return hasTelegramListenNodes
}

func (p *Pipeline) HasTelegramListenNodesData() bool {
	hasTelegramListenNodes := false
	for _, node := range p.NodesData {
		if node.Type == "TelegramListen" {
			hasTelegramListenNodes = true
			break
		}
	}
	return hasTelegramListenNodes
}

func (p *Pipeline) LogPipelineError(description string, message string) {
	mustLog := false
	if p.LeaderElector != nil && p.LeaderElector.IsLeader() {
		mustLog = true
	} else if description == "Pipeline creation failed" && p.Fm.isPipelineErrorReporter(context.Background(), p.RequiresGpu) {
		mustLog = true
	}
	if !mustLog {
		return
	}

	var logData common.PipelineLog
	dtName := fmt.Sprintf("DT: %s", p.GetDigitalTwinDescription())
	logData = common.PipelineLog{
		Level:       "error",
		Component:   "pipeline",
		Name:        dtName,
		Uid:         p.GetDigitalTwinUid(),
		Description: description,
		Message:     message,
	}

	logTopic := p.Fm.GetTopicByTopicRef(p.GetAssetId(), p.GetDigitalTwinId(), "dtmlog")
	logSubject := utils.TopicToNatsSubject(logTopic.TopicType, logTopic.GroupUid, logTopic.TopicUid)

	if logJSON, marshallErr := json.Marshal(logData); marshallErr == nil {
		p.Fm.NatsPublish(logSubject, logJSON)
	} else {
		p.Fm.Log().Errorf("Failed to marshal error data for dt %s: %v", p.GetDigitalTwinUid(), marshallErr)
	}
}

func (p *Pipeline) LogPipelineInfo(message string) {
	if p.LeaderElector != nil && !p.LeaderElector.IsLeader() {
		return
	}

	var logData common.PipelineLog
	dtName := fmt.Sprintf("DT: %s", p.GetDigitalTwinDescription())
	logData = common.PipelineLog{
		Level:     "info",
		Component: "pipeline",
		Name:      dtName,
		Uid:       p.GetDigitalTwinUid(),
		Message:   message,
	}

	logTopic := p.Fm.GetTopicByTopicRef(p.GetAssetId(), p.GetDigitalTwinId(), "dtmlog")
	logSubject := utils.TopicToNatsSubject(logTopic.TopicType, logTopic.GroupUid, logTopic.TopicUid)

	if logJSON, marshallErr := json.Marshal(logData); marshallErr == nil {
		p.Fm.NatsPublish(logSubject, logJSON)
	} else {
		p.Fm.Log().Errorf("Failed to marshal info data for dt %s: %v", p.GetDigitalTwinUid(), marshallErr)
	}
}

func (p *Pipeline) PublishPipelineStatus(payload common.PipelineStatusMessage) {
	state2simTopic := p.Fm.GetTopicByTopicRef(p.GetAssetId(), p.GetDigitalTwinId(), "state2sim")
	state2simSubject := utils.TopicToNatsSubject(state2simTopic.TopicType, state2simTopic.GroupUid, state2simTopic.TopicUid)

	if state2simSubject == "" {
		p.Fm.Log().Errorf("No state2sim subject is set for digital twin %s", p.DigitalTwinId)
		return
	}

	jsonData, err := json.Marshal(payload)
	if err != nil {
		p.Fm.Log().Errorf("failed to marshal message for digital twin %s: %w", p.GetDigitalTwinId(), err)
		return
	}
	err = p.Fm.NatsPublish(state2simSubject, jsonData)
	if err != nil {
		p.Fm.Log().Errorf("failed to publish message for digital twin %s: %w", p.GetDigitalTwinId(), err)
		return
	}
}

// ChatMessagesPayload is a user's conversation. It goes to the user's
// inbox (utils.UserInboxSubject of the state2sim topic): only that user
// can read it.
type ChatMessagesPayload struct {
	UserName     string              `json:"userName"`
	ChatMessages []utils.ChatMessage `json:"chatMessages"`
}

// ChatChartPayload is a chart of a user's conversation.
type ChatChartPayload struct {
	UserName  string           `json:"userName"`
	ChatChart common.ChatChart `json:"chatChart"`
}

func (p *Pipeline) PublishChatMessages(ctx context.Context, userName string) {
	state2simTopic := p.Fm.GetTopicByTopicRef(p.GetAssetId(), p.GetDigitalTwinId(), "state2sim")
	state2simSubject := utils.TopicToNatsSubject(state2simTopic.TopicType, state2simTopic.GroupUid, state2simTopic.TopicUid)

	if state2simSubject == "" {
		p.Fm.Log().Errorf("No state2sim subject is set for digital twin %s", p.DigitalTwinId)
		return
	}
	userSubject := utils.UserInboxSubject(userName, state2simSubject)

	kvStore := p.Fm.GetDigitalTwinKvStore(p.GetDigitalTwinId())
	key := utils.GetFullChatMessageKvStoreKey(userName, p.GetOrgHash(), p.GetDigitalTwinUid())

	storedMessages, mcpToolCallsArray, chartsArray, err := utils.GetChatHistory(ctx, p.Fm.Log(), kvStore, key, userName)
	if err != nil {
		p.Fm.Log().Errorf("Failed to get current chat messages for user %s: %v", userName, err)
		return
	}

	var chatMessages []utils.ChatMessage
	for index, msg := range storedMessages {
		chatMessages = append(chatMessages, utils.ChatMessage{
			Message:      msg.Content,
			UserName:     userName,
			Sender:       string(msg.Role),
			McpToolCalls: mcpToolCallsArray[index],
			Charts:       chartsArray[index],
			Translation:  msg.Translation,
			Attachments:  msg.Attachments,
		})
	}

	payload := ChatMessagesPayload{
		UserName:     userName,
		ChatMessages: chatMessages,
	}
	jsonData, err := json.Marshal(payload)
	if err != nil {
		p.Fm.Log().Errorf("failed to marshal message for digital twin %s: %w", p.GetDigitalTwinId(), err)
		return
	}
	err = p.Fm.NatsPublish(userSubject, jsonData)
	if err != nil {
		p.Fm.Log().Errorf("failed to publish message for digital twin %s: %v", p.GetDigitalTwinId(), err)
		return
	}
}

// PublishChatChart sends a chart of a user's conversation to the user's
// inbox (as PublishChatMessages), when it asks for it (queryChatChart).
func (p *Pipeline) PublishChatChart(ctx context.Context, userName, chartId string) {
	state2simTopic := p.Fm.GetTopicByTopicRef(p.GetAssetId(), p.GetDigitalTwinId(), "state2sim")
	if state2simTopic == nil {
		return
	}
	state2simSubject := utils.TopicToNatsSubject(state2simTopic.TopicType, state2simTopic.GroupUid, state2simTopic.TopicUid)
	kvStore := p.Fm.GetDigitalTwinKvStore(p.GetDigitalTwinId())
	if kvStore == nil || !utils.IsChartID(chartId) {
		return
	}
	chart, err := utils.GetChatChart(ctx, kvStore, userName, p.GetOrgHash(), p.GetDigitalTwinUid(), chartId)
	if err != nil {
		p.Fm.Log().Warnf("Chart %s of %s in digital twin %s: %v", chartId, userName, p.GetDigitalTwinId(), err)
		return
	}
	jsonData, err := json.Marshal(ChatChartPayload{UserName: userName, ChatChart: chart})
	if err != nil {
		return
	}
	if err := p.Fm.NatsPublish(utils.UserInboxSubject(userName, state2simSubject), jsonData); err != nil {
		p.Fm.Log().Errorf("failed to publish chart %s for digital twin %s: %v", chartId, p.GetDigitalTwinId(), err)
	}
}

func (p *Pipeline) publishStatus(ctx context.Context) {
	if p.LeaderElector != nil && p.LeaderElector.IsLeader() {
		p.PublishPipelineStatus(p.statusMessage(ctx))
	}
}

func (p *Pipeline) ResetNode(ctx context.Context, nodeUid string) error {
	_, err := p.createNode(ctx, nodeUid)
	return err
}

func (p *Pipeline) RestartNode(ctx context.Context, nodeUid string) error {
	node, err := p.createNode(ctx, nodeUid)
	if err != nil {
		return err
	}
	startTime := time.Now()
	node.Start(ctx, p.Fm.log, false)

	if waitFor(ctx, func() bool { return node.GetStatus() == common.NodeStatusRunning }) {
		p.Fm.log.Infof("Node %s in digital twin %s has been restarted successfully (took %v)", node.GetName(), p.DigitalTwinId, time.Since(startTime))
		p.refreshStatus(ctx)
	} else {
		errMsg := fmt.Sprintf("Timeout while waiting for node %s to restart in digital twin %s.", node.GetName(), p.DigitalTwinId)
		p.Fm.log.Warnf("%s", errMsg)
		p.LogPipelineError("Pipeline start failed", errMsg)
	}
	return nil
}

// SetStatus sets the status of the pipeline and of all its tabs.
func (p *Pipeline) SetStatus(ctx context.Context, status common.PipelineStatus) {
	p.mu.Lock()
	for tabUid := range p.tabStatus {
		p.tabStatus[tabUid] = status
	}
	p.Status = status
	p.mu.Unlock()
	p.PublishPipelineStatus(p.statusMessage(ctx))
}

func (p *Pipeline) statusMessage(ctx context.Context) common.PipelineStatusMessage {
	leader := p.GetReplicaIndexLeader(ctx)
	p.mu.RLock()
	defer p.mu.RUnlock()
	message := common.PipelineStatusMessage{PipelineStatus: p.Status.String(), ReplicaIndexLeader: leader}
	if len(p.tabStatus) > 0 {
		message.Tabs = make(map[string]string, len(p.tabStatus))
		for tabUid, status := range p.tabStatus {
			message.Tabs[tabUid] = status.String()
		}
	}
	return message
}

func (p *Pipeline) Start(ctx context.Context, needReinitialization bool) {
	if len(p.getNodesSnapshot()) == 0 {
		return
	}
	p.startTabs(ctx, nil, needReinitialization)
}

// pruneAssetStateProjections removes the entries of the asset state written
// by nodes of the digital twin that no longer write them.
func (p *Pipeline) pruneAssetStateProjections(ctx context.Context) {
	nodes.PruneAssetStateProjections(ctx, p.Fm, p, p.GetNodes())
}

func (p *Pipeline) StartStatusPublisher(ctx context.Context) {
	if p.statusPublisherCancel != nil {
		p.Fm.Log().Warn("Status publisher already running for pipeline")
		return
	}

	ctx, cancel := context.WithCancel(ctx)
	p.statusPublisherCancel = cancel

	p.statusPublisherWg.Add(1)
	go func() {
		defer common.Survive(p.Fm.Log(), "status of a pipeline")
		defer p.statusPublisherWg.Done()

		ticker := time.NewTicker(1 * time.Second)
		defer ticker.Stop()

		// Publish immediately at the start
		p.publishStatus(ctx)

		for {
			select {
			case <-ctx.Done():
				p.Fm.Log().Infof("Stopping status publisher for pipeline DigitalTwin: %s", p.GetDigitalTwinId())
				return
			case <-ticker.C:
				p.publishStatus(ctx)
			}
		}
	}()

	p.Fm.Log().Infof("Started status publisher for pipeline DigitalTwin: %s", p.GetDigitalTwinId())
}

func (p *Pipeline) Stop(ctx context.Context, action string) error {
	if len(p.getNodesSnapshot()) == 0 {
		return fmt.Errorf("no nodes data available to stop pipeline")
	}
	defer p.stopElecting(ctx)

	if !p.stopNodes(ctx, p.getNodesSnapshot()) {
		p.Fm.log.Warnf("Timeout while waiting for nodes to stop in digital twin %s", p.GetDigitalTwinId())
		p.LogPipelineError("Pipeline stop failed", "Timeout while waiting for nodes to stop")
		p.SetStatus(ctx, common.PipelineStatusError)
		return fmt.Errorf("timeout while waiting for nodes to stop in digital twin %s", p.GetDigitalTwinId())
	}
	p.Fm.log.Infof("All nodes in digital twin %s have stopped", p.GetDigitalTwinId())
	switch action {
	case "stop":
		p.SetStatus(ctx, common.PipelineStatusStopped)
		p.LogPipelineInfo("Pipeline stopped successfully")
	case "telegram_stopped":
		p.SetStatus(ctx, common.PipelineStatusError)
		p.LogPipelineError("Pipeline stopped by change in Telegram bot settings", "The Telegram bot settings have changed, so the pipeline has been stopped.")
	case "delete":
		p.SetStatus(ctx, common.PipelineStatusDeleted)
		p.LogPipelineInfo("Pipeline deleted successfully")
	}
	return nil
}

// StopStatusPublisher() stops the periodic status publisher goroutine.
func (p *Pipeline) StopStatusPublisher() {
	if p.statusPublisherCancel == nil {
		return
	}

	p.Fm.Log().Infof("Requesting stop for status publisher DigitalTwin: %s", p.GetDigitalTwinId())

	// Cancelar el contexto
	p.statusPublisherCancel()

	// Esperar a que termine la goroutine
	p.statusPublisherWg.Wait()

	// Limpiar referencias
	p.statusPublisherCancel = nil

	p.Fm.Log().Infof("Status publisher stopped DigitalTwin: %s", p.GetDigitalTwinId())
}

func (p *Pipeline) updatePipelineNodeWireIndicesUnsafe(wire *common.Wire, add bool) {
	// Update input wires for the destination node
	inputKey := wire.NodeEndUid
	inputWires := p.NodeInputWires[inputKey]

	// Update output wires for the source node
	outputKey := wire.NodeIniUid
	outputWires := p.NodeOutputWires[outputKey]

	if add {
		currentNumOutputs := len(outputWires)
		if currentNumOutputs < (wire.NiniOutputIndex + 1) {
			for i := currentNumOutputs; i < (wire.NiniOutputIndex + 1); i++ {
				outputWires = append(outputWires, []*common.Wire{})
			}
		}
		outputWires[wire.NiniOutputIndex] = append(outputWires[wire.NiniOutputIndex], wire)

		// Add to input wires
		inputWires = append(inputWires, wire)
	} else {
		// Remove from output wires
		for i, wireArray := range outputWires {
			for j, w := range wireArray {
				if w.WireUid == wire.WireUid {
					// Remove the wire from the specific output index. An output left without wires keeps its place:
					// removing it would move the next outputs to the index before theirs.
					outputWires[i] = append(outputWires[i][:j], outputWires[i][j+1:]...)
					break
				}
			}
		}
		// Remove from input wires
		for i, w := range inputWires {
			if w.WireUid == wire.WireUid {
				inputWires = append(inputWires[:i], inputWires[i+1:]...)
				break
			}
		}
	}

	p.NodeOutputWires[outputKey] = outputWires
	p.NodeInputWires[inputKey] = inputWires
}

func (p *Pipeline) updatePipelineWiresIndexUnsafe(wire *common.Wire, add bool) {
	wires := p.Wires
	if add {
		// Verify that the wire does not already exist
		for _, w := range wires {
			if w.WireUid == wire.WireUid {
				return // Already exists
			}
		}
		wires[wire.WireUid] = wire
	} else {
		// Remove by ID
		delete(wires, wire.WireUid)
	}
}

func makePipelineNodeOutputIndexKey(nodeUID string, outputIndex int) string {
	return fmt.Sprintf("outidx:%s:%d", nodeUID, outputIndex)
}
