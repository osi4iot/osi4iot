package nodes

import (
	"context"
	"encoding/json"
	"fmt"
	"sync"

	"pipelines/common"
	"pipelines/iotdb"
	"pipelines/logger"
	nats_pkg "pipelines/nats"

	"github.com/nats-io/nats.go"
)

func CreateNode(
	ctx context.Context,
	node common.NodeData,
	log *logger.Logger,
	fm common.Manager,
	p common.Pipeline,
) (common.Node, error) {
	var newNode common.Node
	var err error

	switch node.Type {
	case "Listen":
		newNode, err = CreateListenNode(node, fm, p)
	case "Inject":
		newNode, err = CreateInjectNode(node, fm, p)
	case "Trigger":
		newNode, err = CreateTriggerNode(node, fm, p)
	case "Delay":
		newNode, err = CreateDelayNode(node, fm, p)
	case "Splitter":
		newNode, err = CreateSplitterNode(node, fm, p)
	case "Function":
		newNode, err = CreateFuncNode(node, fm, p)
	case "TelegramListen":
		orgId := p.GetOrgId()
		org := fm.GetOrg(orgId)
		if org == nil {
			log.Errorf("Organization with ID %s not found for TelegramListen node %s", orgId, node.NodeUid)
			return nil, fmt.Errorf("organization with ID %s not found", orgId)
		}
		newNode, err = CreateTelegramListenNode(node, fm, p, org)
	case "TelegramSend":
		newNode, err = CreateTelegramSendNode(node, fm, p)
	case "Transcriptor":
		newNode, err = CreateTranscriptorNode(node, fm, p)
	case "Translator":
		newNode, err = CreateTranslatorNode(node, fm, p)
	case "Text2Speech":
		newNode, err = CreateText2SpeechNode(node, fm, p)
	case "Email":
		newNode, err = CreateEmailNode(node, fm, p)
	case "AiAgent":
		newNode, err = CreateAiAgentNode(ctx, node, fm, p)
	case "AiTool":
		newNode, err = CreateAiToolNode(node, fm, p)
	case "MlModel":
		node.Settings = cpuInViewTab(node)
		newNode, err = CreateMlmNode(node, fm, p)
	case "Publish":
		newNode, err = CreatePublishNode(node, fm, p)
	case "Batch":
		newNode, err = CreateBatchNode(node, fm, p)
	case "IoTDb":
		newNode, err = CreateIoTDbNode(node, fm, p)
	case "S3Storage":
		newNode, err = CreateS3StorageNode(node, fm, p)
	case "AssetState":
		newNode, err = CreateAssetStateNode(node, fm, p)
	case "Comment":
		newNode, err = CreateCommentNode(node, fm, p)
	case "Switch":
		newNode, err = CreateSwitchNode(node, fm, p)
	case "Deadband":
		newNode, err = CreateDeadbandNode(node, fm, p)
	case "Window":
		newNode, err = CreateWindowNode(node, fm, p)
	case "Join":
		newNode, err = CreateJoinNode(node, fm, p)
	case "Watchdog":
		newNode, err = CreateWatchdogNode(node, fm, p)
	case "Alarm":
		newNode, err = CreateAlarmNode(node, fm, p)
	case "MachineState":
		newNode, err = CreateMachineStateNode(node, fm, p)
	case "Rainflow":
		newNode, err = CreateRainflowNode(node, fm, p)
	case "Vibration":
		newNode, err = CreateVibrationNode(node, fm, p)
	case "Anomaly":
		newNode, err = CreateAnomalyNode(node, fm, p)
	case "PoseEstimation":
		node.Settings = cpuInViewTab(node)
		newNode, err = CreatePoseEstimationNode(node, fm, p)
	case "Totalizer":
		newNode, err = CreateTotalizerNode(node, fm, p)
	case "OEE":
		newNode, err = CreateOEENode(node, fm, p)
	case "Degradation":
		newNode, err = CreateDegradationNode(node, fm, p)
	case "Approval":
		newNode, err = CreateApprovalNode(node, fm, p)
	case "Action":
		newNode, err = CreateActionNode(node, fm, p)
	case "FemRunner":
		newNode, err = CreateFemRunnerNode(node, fm, p)
	case "FemResults":
		newNode, err = CreateFemResultsNode(node, fm, p)
	case "Weather":
		newNode, err = CreateWeatherNode(node, fm, p)
	case "SensorField":
		newNode, err = CreateSensorFieldNode(node, fm, p)
	case "Raster":
		newNode, err = CreateRasterNode(node, fm, p)
	case "LinkIn":
		newNode, err = CreateLinkInNode(node, fm, p)
	case "LinkOut":
		newNode, err = CreateLinkOutNode(node, fm, p)
	default:
		log.Errorf("Unknown node type: %s", node.Type)
		newNode, err = nil, fmt.Errorf("unknown node type: %s", node.Type)
	}

	return newNode, err
}

type BaseNode struct {
	NodeUid    string         `json:"nodeUid"`
	Name       string         `json:"name"`
	Type       string         `json:"type"`
	Xpos       float64        `json:"x"`
	Ypos       float64        `json:"y"`
	NumOutputs int            `json:"numOutputs"`
	Settings   map[string]any `json:"settings"`
	Debug      string         `json:"debug"` // Indicates if debug mode is enabled

	Pipeline   common.Pipeline
	LogSubject string
	Fm         common.Manager
	Ctx        context.Context
	Cancel     context.CancelFunc

	status      common.NodeStatus
	statusMutex sync.RWMutex
	wg          sync.WaitGroup
}

func (n *BaseNode) GetUid() string {
	return n.NodeUid
}

func (n *BaseNode) GetDigitalTwinId() string {
	return n.Pipeline.GetDigitalTwinId()
}

func (n *BaseNode) GetDigitalTwinUid() string {
	return n.Pipeline.GetDigitalTwinUid()
}

func (n *BaseNode) GetOrgId() string {
	return n.Pipeline.GetOrgId()
}

func (n *BaseNode) GetOrgHash() string {
	return n.Pipeline.GetOrgHash()
}

func (n *BaseNode) GetGroupId() string {
	return n.Pipeline.GetGroupId()
}

func (n *BaseNode) GetAssetId() string {
	return n.Pipeline.GetAssetId()
}

func (n *BaseNode) GetNodeInputWires() []*common.Wire {
	return n.Pipeline.GetNodeInputWires(n.NodeUid)
}

func (n *BaseNode) GetNodeOutputWires() [][]*common.Wire {
	return n.Pipeline.GetNodeOutputWires(n.NodeUid)
}

func (n *BaseNode) GetNodeContext() context.Context {
	return n.Ctx
}

func (n *BaseNode) GetName() string {
	return n.Name
}

func (n *BaseNode) GetType() string {
	return n.Type
}

func (n *BaseNode) GetXpos() float64 {
	return n.Xpos
}

func (n *BaseNode) GetYpos() float64 {
	return n.Ypos
}

func (n *BaseNode) GetSettings() map[string]any {
	if n.Settings == nil {
		return make(map[string]any)
	}
	return n.Settings
}

func (n *BaseNode) GetStatus() common.NodeStatus {
	n.statusMutex.RLock()
	defer n.statusMutex.RUnlock()
	return n.status
}

func (n *BaseNode) IsRunning() bool {
	return n.GetStatus() == common.NodeStatusRunning
}

func (n *BaseNode) IsStopped() bool {
	return n.GetStatus() == common.NodeStatusStopped
}

func (n *BaseNode) Stop(log *logger.Logger) {
	if n.GetStatus() == common.NodeStatusStopped {
		log.Infof("Node %s is already stopped", n.NodeUid)
		return
	}

	if n.Cancel != nil {
		n.Cancel()
	}
	n.wg.Wait()
	n.SetStatus(common.NodeStatusStopped)
	log.Infof("Node %s stopped successfully", n.NodeUid)
}

func (n *BaseNode) SetStatus(status common.NodeStatus) {
	n.statusMutex.Lock()
	defer n.statusMutex.Unlock()
	n.status = status
}

func (n *BaseNode) HandleError(err error) {
	if n.LogSubject == "" {
		n.Fm.Log().Errorf("Node %s encountered an error but no log subject is set", n.NodeUid)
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
		n.Fm.NatsPublish(n.LogSubject, logJSON)
	} else {
		n.Fm.Log().Errorf("Failed to marshal log error data for node %s: %v", n.NodeUid, marshallErr)
	}
}

func (n *BaseNode) HandleDebug(message common.Message, outputIndex int) {
	if n.LogSubject == "" {
		n.Fm.Log().Errorf("Node %s has no log subject set", n.NodeUid)
		return
	}

	logData := common.PipelineLog{
		Level:       "debug",
		Component:   "node",
		Name:        n.Name,
		Uid:         n.NodeUid,
		Message:     "Debug message sent to output",
		OutputIndex: outputIndex,
		// big lists (a model's input tensor) summarised: the log must fit in a NATS message
		Payload: debugPayload(message.GetPayload()),
	}

	if logJSON, marshallErr := json.Marshal(logData); marshallErr == nil {
		if err := n.Fm.NatsPublish(n.LogSubject, logJSON); err != nil {
			n.Fm.Log().Warnf("Node %s: debug log not published (%d bytes): %v", n.NodeUid, len(logJSON), err)
		}
	} else {
		n.Fm.Log().Errorf("Failed to marshal log data for node %s: %v", n.NodeUid, marshallErr)
	}
}

func (n *BaseNode) HandleInfo(msg string) {
	if n.LogSubject == "" {
		n.Fm.Log().Errorf("Node %s has no log subject set", n.NodeUid)
		return
	}

	logData := common.PipelineLog{
		Level:       "info",
		Component:   "node",
		Name:        n.Name,
		Uid:         n.NodeUid,
		Description: "Info message from node",
		Message:     msg,
	}

	if logJSON, marshallErr := json.Marshal(logData); marshallErr == nil {
		n.Fm.NatsPublish(n.LogSubject, logJSON)
	} else {
		n.Fm.Log().Errorf("Failed to marshal info log data for node %s: %v", n.NodeUid, marshallErr)
	}
}

// HandleWarn sends a warning to the pipeline logs: something to look at
// that did not stop the node (level "warning").
func (n *BaseNode) HandleWarn(msg string) {
	if n.LogSubject == "" {
		n.Fm.Log().Errorf("Node %s has no log subject set", n.NodeUid)
		return
	}

	logData := common.PipelineLog{
		Level:       "warning",
		Component:   "node",
		Name:        n.Name,
		Uid:         n.NodeUid,
		Description: "Warning from node",
		Message:     msg,
	}

	if logJSON, marshallErr := json.Marshal(logData); marshallErr == nil {
		n.Fm.NatsPublish(n.LogSubject, logJSON)
	} else {
		n.Fm.Log().Errorf("Failed to marshal warning log data for node %s: %v", n.NodeUid, marshallErr)
	}
}

func (n *BaseNode) GetNumOutputs() int {
	return n.NumOutputs
}

func (n *BaseNode) GetDebug() string {
	if n.Debug == "" {
		return "off"
	}
	return n.Debug
}

func (n *BaseNode) handleInputWires(log *logger.Logger, processor func(common.Message, *logger.Logger) error) {
	nodeInputWires := n.GetNodeInputWires()

	if len(nodeInputWires) == 0 {
		return
	}

	for i, wire := range nodeInputWires {
		n.wg.Add(1)
		go func(channelIndex int, inputWire *common.Wire) {
			defer n.wg.Done()
			defer func() {
				log.Infof("Node channel %s goroutine terminated for UID: %s", channelIndex, n.NodeUid)
			}()

			for {
				select {
				case <-n.Ctx.Done():
					log.Infof("Stopping Node channel %s with UID: %s", channelIndex, n.NodeUid)
					return
				case msg, ok := <-inputWire.Channel:
					if !ok {
						log.Infof("Channel %d closed for Node with UID: %s", channelIndex, n.NodeUid)
						return
					}

					run := msg.GetRun()
					if n.GetStatus() != common.NodeStatusRunning {
						log.Infof("Node %s not running, discarding message on channel %s", n.NodeUid, channelIndex)
						run.Release()
						continue
					}

					// the CPU it takes counts for its digital twin (cpuUsage.go)
					if err := n.measured(func() (err error) {
						defer common.Recovered(&err, log, "node "+n.Type+" "+n.NodeUid)
						return processor(msg, log)
					}); err != nil {
						n.HandleError(err)
						run.Fail(n.nodeError(err))
					}
					run.Release()
				}
			}
		}(i, wire)
	}
}

// nodeError is an error of the node as the list of the actions says it.
func (n *BaseNode) nodeError(err error) string {
	name := n.Name
	if name == "" {
		name = n.Type
	}
	return name + ": " + err.Error()
}

// put sends a message on a wire; without room for it, it is dropped. false: the node was stopped.
func (n *BaseNode) put(wire *common.Wire, msg common.Message, outputIndex int, log *logger.Logger) bool {
	run := msg.GetRun() // (once sent, the message is of the next node)
	run.Hold()
	select {
	case wire.Channel <- msg:
		return true
	case <-n.Ctx.Done():
		run.Release()
		return false
	default:
		n.dropped(wire, outputIndex, log)
		run.Fail("a message was dropped: the next node had too many waiting")
		run.Release()
		return true
	}
}

func (n *BaseNode) sendToOutputs(msg common.Message, log *logger.Logger) {
	nodeOutputWires := n.GetNodeOutputWires()
	for outputIndex, wireArray := range nodeOutputWires {
		// the debug log before sending: once sent, the next node may be changing the message
		if n.Debug == "on" && len(wireArray) > 0 {
			n.HandleDebug(msg, outputIndex)
		}
		for idx, wire := range wireArray {
			var outMsg common.Message
			if idx > 0 || outputIndex > 0 {
				outMsg = msg.Clone()
			} else {
				outMsg = msg
			}
			if n.personOf(outMsg) != "" {
				n.sendPersonal(wire, outMsg)
				continue
			}
			if !n.put(wire, outMsg, outputIndex, log) {
				log.Infof("Context cancelled while sending message from node %s", n.NodeUid)
				return
			}
		}
	}
}

func (n *BaseNode) handleNatsSubscription(log *logger.Logger, subject string, messageHandler func(*nats.Msg, *logger.Logger) error) {
	defer n.wg.Done()
	defer n.SetStatus(common.NodeStatusStopped)

	queueName := fmt.Sprintf("node_%s", n.NodeUid)
	sub, err := n.Fm.NatsQueueSubscribe(subject, queueName, func(msg *nats.Msg) {
		if err := func() (err error) {
			defer common.Recovered(&err, log, "node "+n.Type+" "+n.NodeUid)
			return messageHandler(msg, log)
		}(); err != nil {
			n.HandleError(err)
		}
	})

	if err != nil {
		log.Errorf("Failed to subscribe Node with UID %s: %v", n.NodeUid, err)
		n.HandleError(fmt.Errorf("failed to subscribe: %w", err))
		return
	}

	<-n.Ctx.Done()
	log.Infof("Stopping Node with UID: %s", n.NodeUid)
	if err := sub.Unsubscribe(); err != nil {
		log.Errorf("Failed to unsubscribe Node with UID %s: %v", n.NodeUid, err)
	}
}

func (n *BaseNode) IsLeader() bool {
	return n.Pipeline.GetLeaderElector().IsLeader()
}

func (n *BaseNode) GetDigitalTwinKvStore(digitalTwinId string) (*nats_pkg.KVStore, error) {
	kvStore := n.Fm.GetDigitalTwinKvStore(digitalTwinId)
	if kvStore == nil {
		return nil, fmt.Errorf("failed to get KV store for digital twin %s", digitalTwinId)
	}
	return kvStore, nil
}

func (n *BaseNode) GetGroupKvStore(groupId string) (*nats_pkg.KVStore, error) {
	kvStore := n.Fm.GetGroupKvStore(groupId)
	if kvStore == nil {
		return nil, fmt.Errorf("failed to get KV store for group %s", groupId)
	}
	return kvStore, nil
}

// Asset states are kept in the IoT DB (patroni_metrics, iot_data.assetState):
// the AssetState node writes them and the AssetState and TelegramListen
// nodes read them. An asset whose state has never been set has none there;
// it is returned with the "Unknown" status.

// unknownAssetState is the state of an asset that has none stored.
func unknownAssetState() map[string]any {
	return map[string]any{
		"status":            "Unknown",
		"state_description": common.DefaultAssetStateDescription,
	}
}

// GetAssetState returns the state of an asset of the group (groupUid).
func (n *BaseNode) GetAssetState(assetUid string, groupUid string) (map[string]any, error) {
	pool := n.Fm.GetDbReadPool()
	if pool == nil {
		return nil, fmt.Errorf("the IoT DB is not available")
	}
	if reach, err := n.reach(); err != nil {
		return nil, err
	} else if !reach.Asset(assetUid) {
		return nil, fmt.Errorf("the asset %s is not of this digital twin, and this tab is limited to its own", assetUid)
	}
	state, err := iotdb.GetStateFromAssetState(n.GetNodeContext(), pool, groupUid, assetUid)
	if err != nil {
		return nil, err
	}
	if len(state) == 0 {
		return unknownAssetState(), nil
	}
	return state, nil
}

// GetAssetStatesInGroup returns the states of all the assets of the node's
// group (groupUid), by asset UID; the assets without a stored state have
// the "Unknown" status.
func (n *BaseNode) GetAssetStatesInGroup(groupUid string, log *logger.Logger) (map[string]map[string]any, error) {
	pool := n.Fm.GetDbReadPool()
	if pool == nil {
		return nil, fmt.Errorf("the IoT DB is not available")
	}
	assetStates, err := iotdb.GetAssetStatesByGroup(n.GetNodeContext(), pool, groupUid)
	if err != nil {
		return nil, err
	}
	if assetStates == nil {
		assetStates = make(map[string]map[string]any)
	}
	reach, err := n.reach()
	if err != nil {
		return nil, err
	}
	for assetUid, state := range assetStates {
		if !reach.Asset(assetUid) {
			delete(assetStates, assetUid)
			continue
		}
		if state == nil {
			assetStates[assetUid] = unknownAssetState()
		}
	}
	for _, asset := range n.Fm.GetAssetsByGroupId(n.Pipeline.GetGroupId()) {
		if asset == nil || !reach.Asset(asset.AssetUid) {
			continue
		}
		if _, ok := assetStates[asset.AssetUid]; !ok {
			assetStates[asset.AssetUid] = unknownAssetState()
		}
	}
	return assetStates, nil
}
