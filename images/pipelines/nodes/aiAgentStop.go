package nodes

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"time"

	"github.com/nats-io/nats.go"

	"pipelines/common"
	"pipelines/logger"
	"pipelines/message"
	"pipelines/utils"
)

// The Stop button of the chat. The viewer publishes {"stop": true} on the user's own copy
// of the sim2llm topic (utils.UserChatSubject), which says who asks: a user only stops
// their own questions. The Listen nodes do not let it into the flow, where it would wait
// behind the questions; every AiAgent node reads it apart, without a queue group, as the
// question may be being answered by any replica.

// promptStops are the prompts of a node being answered, or waiting for it.
type promptStops struct {
	mu      sync.Mutex
	since   map[string]time.Time // the last stop of each user
	working map[string]map[*promptWork]bool
}

type promptWork struct{ cancel context.CancelCauseFunc }

var errPromptStopped = errors.New("stopped by the user")

// begin notes a prompt of a sender: its context ends if the user stops it, or with
// parent. A prompt that arrived before the last stop of the user is born stopped.
func (s *promptStops) begin(parent context.Context, sender *common.Sender) (context.Context, func()) {
	ctx, cancel := context.WithCancelCause(parent)
	if !sender.IsPlatformUser() {
		return ctx, func() { cancel(nil) }
	}
	user, work := sender.User, &promptWork{cancel}
	s.mu.Lock()
	defer s.mu.Unlock()
	if !sender.At.IsZero() && sender.At.Before(s.since[user]) {
		cancel(errPromptStopped)
		return ctx, func() {}
	}
	if s.working == nil {
		s.working = map[string]map[*promptWork]bool{}
	}
	if s.working[user] == nil {
		s.working[user] = map[*promptWork]bool{}
	}
	s.working[user][work] = true
	return ctx, func() {
		cancel(nil)
		s.mu.Lock()
		defer s.mu.Unlock()
		if delete(s.working[user], work); len(s.working[user]) == 0 {
			delete(s.working, user)
		}
	}
}

// stop ends the prompts of a user, and tells how many there were.
func (s *promptStops) stop(user string, now time.Time) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.since == nil {
		s.since = map[string]time.Time{}
	}
	s.since[user] = now
	for w := range s.working[user] {
		w.cancel(errPromptStopped)
	}
	return len(s.working[user])
}

// promptStopped tells whether a prompt was stopped by its user (and not with the node).
func promptStopped(ctx context.Context) bool {
	return errors.Is(context.Cause(ctx), errPromptStopped)
}

// isChatStop tells whether a message of the chat asks to stop.
func isChatStop(payload map[string]any) bool {
	stop, _ := payload["stop"].(bool)
	return stop
}

// listenStops reads the stops of the chat's users until the node stops.
func (n *AiAgentNode) listenStops(log *logger.Logger) {
	topic := n.Fm.GetTopicByTopicRef(n.Pipeline.GetAssetId(), n.Pipeline.GetDigitalTwinId(), "sim2llm")
	if topic == nil {
		return
	}
	subject := utils.TopicToNatsSubject(topic.TopicType, topic.GroupUid, topic.TopicUid)
	sub, err := n.Fm.NatsSubscribe(utils.AllUsersChatSubject(subject), func(msg *nats.Msg) {
		user, ok := utils.UserOfChatSubject(msg.Subject, subject)
		var payload map[string]any
		if !ok || json.Unmarshal(msg.Data, &payload) != nil || !isChatStop(payload) {
			return
		}
		if count := n.stops.stop(user, time.Now()); count > 0 {
			log.Infof("AiAgentNode %s: %s stopped the question", n.NodeUid, user)
		}
	})
	if err != nil {
		log.Errorf("AiAgentNode %s: the Stop button of the chat will not work: %v", n.NodeUid, err)
		return
	}
	n.wg.Add(1)
	go func() {
		defer n.wg.Done()
		<-n.Ctx.Done()
		_ = sub.Unsubscribe()
	}()
}

// sendStopped tells the chat that a question was stopped.
func (n *AiAgentNode) sendStopped(sender *common.Sender, log *logger.Logger) {
	if sender == nil {
		return
	}
	n.setPendingAttachments(sender.User, nil)
	payload := utils.CreateCommonMessage(utils.ParseMessage("Stopped."), nil)
	payload["stopped"] = true
	out := message.NewMessageFromPayload(payload)
	out.SetSender(sender)
	if n.sendAnswer != nil { // tests
		n.sendAnswer(out, log)
		return
	}
	n.sendToOutputs(out, log)
}
