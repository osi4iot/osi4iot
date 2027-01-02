package nodes

import (
	"context"
	"encoding/json"
	"fmt"
	"pipelines/common"
	"pipelines/logger"
	"pipelines/message"
	"pipelines/utils"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"github.com/nats-io/nats.go"
)

type ListenNode struct {
	BaseNode
	ListenTo string
	Topics   []string
	// the measurements of the subassets (listenSubassets.go)
	subassetsData bool
	warn          onceWarner
	roleFailed    atomic.Int64 // when a role could not be read (maySimulate), in ms
}

var posibleListenToForListenNode = []string{
	"Generic nats",
	"Generic mqtt",
	"Topic reference",
	listenToSubassetsGeolocation,
}

func CreateListenNode(node common.NodeData, fm common.Manager, p common.Pipeline) (*ListenNode, error) {
	listenTo, ok := node.Settings["listenTo"].(string)
	if !ok || listenTo == "" {
		fm.Log().Errorf("ListenNode %s: 'listenTo' setting is required", node.NodeUid)
		return nil, fmt.Errorf("listenTo setting is required")
	}

	// Validate listenTo
	if !slices.Contains(posibleListenToForListenNode, listenTo) {
		fm.Log().Errorf("ListenNode %s: invalid 'listenTo' setting", node.NodeUid)
		return nil, fmt.Errorf("invalid 'listenTo' setting: %s", listenTo)
	}

	singleTopic, ok := node.Settings["topic"].(string)
	if listenTo == listenToSubassetsGeolocation {
		// the subjects come from the subassets (listenSubassets.go)
		singleTopic, ok = "-", true
	}
	if !ok || singleTopic == "" {
		fm.Log().Errorf("ListenNode %s: 'topic' setting is required", node.NodeUid)
		return nil, fmt.Errorf("topic setting is required")
	}
	var topics []string

	switch listenTo {
	case "Generic nats", "Generic mqtt":
		if listenTo == "Generic mqtt" {
			singleTopic = strings.ReplaceAll(singleTopic, "/", ".")
		}
		if err := genericSubjectProblem(fm, p, node.Limited, singleTopic, false); err != nil {
			fm.Log().Errorf("ListenNode %s: %v", node.NodeUid, err)
			return nil, err
		}
		topics = append(topics, singleTopic)
	case "Topic reference":
		topicRef := singleTopic
		if topicRef == allDev2pdbOfSubassets {
			// the subjects come from the subassets (listenSubassets.go)
		} else if topicRef == "all_dev2pdb" {
			topicsMap := fm.GetTopicsByAssetId(p.GetAssetId())
			for _, topicInstance := range topicsMap {
				if topicInstance != nil && strings.HasPrefix(topicInstance.TopicType, "dev2pdb") {
					topic := utils.TopicToNatsSubject(topicInstance.TopicType, topicInstance.GroupUid, topicInstance.TopicUid)
					topics = append(topics, topic)
				}
			}
		} else {
			group := fm.GetGroup(p.GetGroupId())
			if group == nil {
				fm.Log().Errorf("ListenNode %s: group with ID %s not found", node.NodeUid, p.GetGroupId())
				return nil, fmt.Errorf("group with ID %s not found", p.GetGroupId())
			}

			if group.IsAdminGroup && strings.HasPrefix(topicRef, "system_") {
				topicsMap := fm.GetTopicsByAssetId(p.GetAssetId())
				topicInstance, ok := topicsMap[topicRef]
				if !ok || topicInstance == nil {
					fm.Log().Errorf("ListenNode %s: topic reference '%s' not found", node.NodeUid, topicRef)
					return nil, fmt.Errorf("topic reference '%s' not found", topicRef)
				}
				topic := utils.SystemMonitoringNatsSubject(topicInstance.Description)
				topics = append(topics, topic)
			} else {
				topicInstance := fm.GetTopicByTopicRef(p.GetAssetId(), p.GetDigitalTwinId(), topicRef)
				if topicInstance == nil {
					fm.Log().Errorf("ListenNode %s: topic reference '%s' not found", node.NodeUid, topicRef)
					return nil, fmt.Errorf("topic reference '%s' not found", topicRef)
				}
				topic := utils.TopicToNatsSubject(topicInstance.TopicType, topicInstance.GroupUid, topicInstance.TopicUid)
				topics = append(topics, topic)
			}
		}
	}

	logTopic := fm.GetTopicByTopicRef(p.GetAssetId(), p.GetDigitalTwinId(), "dtmlog")
	logSubject := utils.TopicToNatsSubject(logTopic.TopicType, logTopic.GroupUid, logTopic.TopicUid)

	return &ListenNode{
		subassetsData: listenTo == "Topic reference" && singleTopic == allDev2pdbOfSubassets,
		BaseNode: BaseNode{
			NodeUid:    node.NodeUid,
			Name:       node.Name,
			Xpos:       node.Xpos,
			Ypos:       node.Ypos,
			NumOutputs: node.NumOutputs,
			Settings:   node.Settings,
			Debug:      node.Debug,
			Type:       "Listen",
			LogSubject: logSubject,
			Fm:         fm,
			Pipeline:   p,
			Cancel:     nil,
			Ctx:        nil,
			status:     common.NodeStatusCreated,
		},
		ListenTo: listenTo,
		Topics:   topics,
	}, nil
}

func (n *ListenNode) Start(ctx context.Context, log *logger.Logger, needReinitialization bool) {
	if n.GetStatus() == common.NodeStatusRunning {
		log.Infof("ListenNode %s is already running", n.NodeUid)
		return
	}

	nodectx, nodeCancel := context.WithCancel(ctx)
	n.Ctx = nodectx
	n.Cancel = nodeCancel

	n.SetStatus(common.NodeStatusRunning)
	log.Infof("Starting ListenNode with UID: %s", n.NodeUid)

	if n.ListenTo == listenToSubassetsGeolocation || n.subassetsData {
		n.wg.Add(1)
		go n.runSubassets(nodectx, log)
		return
	}

	for _, topic := range n.Topics {
		log.Infof("Subscribing to topic: %s", topic)
		n.wg.Add(1)
		go n.handleNatsSubscription(log, topic, n.processNatsMessage)
		// the chat topics (sim2llm) and that of the simulator (sim2dtm) also come from each user's own copy,
		// which says who sends them (utils.UserChatSubject)
		if n.ListenTo == "Topic reference" && utils.HasUserChatCopy(topic) {
			n.wg.Add(1)
			go n.handleNatsSubscription(log, utils.AllUsersChatSubject(topic), n.processNatsMessage)
		}
	}
}

// chatSender says who sent a message of a chat topic: the user of its
// per-user subject, else nobody. It returns the topic subject, without
// the user part.
func (n *ListenNode) chatSender(subject string) (string, *common.Sender) {
	if n.ListenTo != "Topic reference" {
		return subject, nil
	}
	for _, topic := range n.Topics {
		if !utils.HasUserChatCopy(topic) {
			continue
		}
		if user, ok := utils.UserOfChatSubject(subject, topic); ok {
			return topic, &common.Sender{User: user, Source: common.SenderSourceNats, At: time.Now()}
		}
	}
	return subject, nil
}

// maySimulate says whether the simulator of a user reaches this tab: a View tab, that of any member of the group whose role
// has the simulators; an Operate one, that of who may change the digital twin.
func (n *ListenNode) maySimulate(sender *common.Sender) bool {
	if n.inViewTab() {
		// without admin_api it goes on: NATS asked for the role when the user connected. And it is not asked for with
		// each message, which would wait
		if time.Since(time.UnixMilli(n.roleFailed.Load())) < roleRetry {
			return true
		}
		role, ok := n.roleOfSender(sender)
		if !ok {
			n.roleFailed.Store(time.Now().UnixMilli())
		}
		return !ok || role.MaySimulate()
	}
	role, ok := n.roleOfSender(sender)
	return ok && role.IsEditor()
}

// how long a View tab does not ask for the roles again after it could not
const roleRetry = 30 * time.Second

func (n *ListenNode) roleOfSender(sender *common.Sender) (common.MemberRole, bool) {
	ctx, cancel := context.WithTimeout(n.Ctx, 10*time.Second)
	defer cancel()
	role, err := n.Fm.GetGroupRole(ctx, n.GetGroupId(), n.Pipeline.GetDigitalTwinId(), sender.User)
	if err != nil {
		n.warn.warn(&n.BaseNode, fmt.Sprintf("The role of a user could not be read: %v", err))
		return role, false
	}
	return role, true
}

// simulationSender marks the sender as who simulates for itself, with what its browser says in the headers.
func simulationSender(sender *common.Sender, header nats.Header) {
	sender.Simulation = true
	if window := header.Get(utils.SimWindowHeader); len(window) <= 40 {
		sender.Window = window
	}
	if seq, err := strconv.ParseInt(header.Get(utils.SimSeqHeader), 10, 64); err == nil && seq > 0 {
		sender.Seq = seq
	}
}

func (n *ListenNode) processNatsMessage(msg *nats.Msg, log *logger.Logger) error {
	contentType := "application/json"
	jsonStructure := "object"

	if msg.Header != nil {
		if ct := msg.Header.Get("Content-Type"); ct != "" {
			contentType = ct
		}
		if js := msg.Header.Get("Json-Structure"); js != "" {
			jsonStructure = js
		}
	}

	outMsg, err := n.buildMessageFromNats(msg, contentType, jsonStructure)
	if err != nil {
		return fmt.Errorf("failed to build message for node %s: %w", n.NodeUid, err)
	}
	// Who asks in a chat topic: the "userName" of the payload is only
	// what the publisher wrote, so it is the user of the subject or none.
	if topic, sender := n.chatSender(msg.Subject); sender != nil || utils.HasUserChatCopy(msg.Subject) ||
		strings.HasPrefix(msg.Subject, utils.UserChatSubjectPrefix+".") {
		if m, ok := outMsg.(*message.Message); ok {
			m.Topic = topic
		}
		// the Stop button of the chat and the answers to the cards: the AI agents read them apart (aiAgentStop.go, aiAgentConfirm.go)
		if sender != nil && strings.HasPrefix(topic, "sim2llm.") && (isChatStop(outMsg.GetPayload()) || isChatConfirm(outMsg.GetPayload())) {
			return nil
		}
		// (NATS refuses its questions since it connects again: a role of the group may have taken the chat from it meanwhile)
		if sender != nil && strings.HasPrefix(topic, "sim2llm.") {
			if role, ok := n.roleOfSender(sender); !ok || !role.MayChat() {
				return nil
			}
		}
		outMsg.SetSender(sender)
		if payload := outMsg.GetPayload(); payload != nil {
			if sender != nil {
				payload["userName"] = sender.User
			} else {
				delete(payload, "userName")
			}
		}
		if sender != nil && utils.IsSimulatorTopic(topic) {
			if !n.maySimulate(sender) {
				return nil
			}
			simulationSender(sender, msg.Header)
		}
	}
	addMissingTimestamp(outMsg, messageTimestamp(msg.Header, time.Now()))

	if msg.Reply != "" {
		timeoutMs := int64(30000)
		if msg.Header != nil {
			if v := msg.Header.Get("Reply-Timeout-Ms"); v != "" {
				if parsed, err := strconv.ParseInt(v, 10, 64); err == nil {
					timeoutMs = parsed
				}
			}
		}
		outMsg.SetReplyContext(&common.ReplyContext{
			Subject:   msg.Reply,
			ExpiresAt: time.Now().Add(time.Duration(timeoutMs) * time.Millisecond),
		})
	}

	n.sendToOutputs(outMsg, log)
	return nil
}

func (n *ListenNode) buildMessageFromNats(msg *nats.Msg, contentType, jsonStructure string) (common.Message, error) {
	switch contentType {
	case "application/json":
		switch jsonStructure {
		case "array":
			var rawArray []map[string]any
			if err := json.Unmarshal(msg.Data, &rawArray); err != nil {
				return nil, fmt.Errorf("failed to unmarshal JSON array: %w", err)
			}
			outMsg := message.NewMessage(msg.Subject, map[string]any{
				"rows": rawArray,
			}, nil, contentType, nil)
			outMsg.JsonStructure = jsonStructure
			return outMsg, nil

		default:
			var rawMessage map[string]any
			if err := json.Unmarshal(msg.Data, &rawMessage); err != nil {
				return nil, fmt.Errorf("failed to unmarshal JSON object: %w", err)
			}
			return message.NewMessage(msg.Subject, rawMessage, nil, contentType, nil), nil
		}

	default:
		outMsg := message.NewMessage(msg.Subject, payloadFromHeaders(msg.Header), nil, contentType, &common.File{
			Name:        msg.Subject,
			ContentType: contentType,
			Data:        msg.Data,
		})
		outMsg.JsonStructure = jsonStructure
		return outMsg, nil
	}
}

// payloadFromHeaders gives a binary message (an image, an audio clip...) the
// fields that came with it as "Payload-<Field>" headers: "Payload-Language: es"
// -> payload["language"] = "es". The sender can attach data to a file this
// way (for example the language of a recording for the Transcriptor node).
func payloadFromHeaders(header nats.Header) map[string]any {
	payload := map[string]any{}
	for key, values := range header {
		if len(values) == 0 || len(key) <= len("payload-") || !strings.EqualFold(key[:len("payload-")], "payload-") {
			continue
		}
		field := key[len("payload-"):]
		payload[strings.ToLower(field[:1])+field[1:]] = values[0]
	}
	return payload
}

// messageTimestamp is the time of a message received from NATS: the
// "X-Capture-Ts" header (milliseconds since 1970, sent for example with the
// audio of the "Mobile audio" sensor) or else the time it was received.
func messageTimestamp(header nats.Header, received time.Time) time.Time {
	if header != nil {
		if v := header.Get("X-Capture-Ts"); v != "" {
			if ms, err := strconv.ParseInt(v, 10, 64); err == nil && ms > 0 {
				return time.UnixMilli(ms)
			}
		}
	}
	return received
}

// addMissingTimestamp gives a "timestamp" field (RFC 3339, UTC) to the
// messages that come without one: an object, each row of an array or the
// payload of a binary message. Messages that already have it keep theirs. So
// every message of a pipeline carries the time of its data and the topics
// "with timestamp" (dev2pdb_wt) are no longer needed.
func addMissingTimestamp(msg common.Message, ts time.Time) {
	value := ts.UTC().Format(time.RFC3339Nano)
	payload := msg.GetPayload()
	if payload == nil {
		return
	}
	if rows, ok := payload["rows"].([]map[string]any); ok && msg.GetJsonStructure() == "array" {
		for _, row := range rows {
			if _, exists := row["timestamp"]; !exists && row != nil {
				row["timestamp"] = value
			}
		}
		return
	}
	if _, exists := payload["timestamp"]; !exists {
		payload["timestamp"] = value
	}
}
