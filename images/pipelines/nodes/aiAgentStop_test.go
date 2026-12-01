package nodes

import (
	"context"
	"testing"
	"time"

	"pipelines/common"
	"pipelines/llmagent"
	"pipelines/logger"
)

func TestPromptStops(t *testing.T) {
	var s promptStops
	now := time.Now()
	user := func(name string, at time.Time) *common.Sender {
		return &common.Sender{User: name, Source: common.SenderSourceNats, At: at}
	}
	parent, stopNode := context.WithCancel(context.Background())
	defer stopNode()
	ana, anaDone := s.begin(parent, user("ana", now))
	ana2, _ := s.begin(parent, user("ana", now.Add(time.Second)))
	eva, evaDone := s.begin(parent, user("eva", now))
	bot, _ := s.begin(parent, &common.Sender{User: "ana", Source: common.SenderSourceTelegram, At: now})
	nobody, _ := s.begin(parent, nil)
	if n := s.stop("ana", now.Add(2*time.Second)); n != 2 || !promptStopped(ana) || !promptStopped(ana2) {
		t.Error(n)
	}
	for _, ctx := range []context.Context{eva, bot, nobody} {
		if ctx.Err() != nil {
			t.Error("somebody else's prompt was stopped")
		}
	}
	// one that was waiting in the wire when the user stopped, and the next question
	if late, _ := s.begin(parent, user("ana", now.Add(time.Second))); !promptStopped(late) {
		t.Error("it goes on")
	}
	next, _ := s.begin(parent, user("ana", now.Add(3*time.Second)))
	unknown, _ := s.begin(parent, user("ana", time.Time{}))
	if next.Err() != nil || unknown.Err() != nil {
		t.Error("the next question was stopped")
	}
	// what has ended does not count
	evaDone()
	anaDone()
	if n := s.stop("eva", now); n != 0 || promptStopped(eva) || len(s.working["eva"]) != 0 {
		t.Error(n)
	}
	// the node stops: it is not the user
	stopNode()
	if next.Err() == nil || promptStopped(next) {
		t.Error("the node")
	}
}

// A prompt stopped while it waits for the agent is told to the user, and the agent does not get it.
func TestSendPromptStopped(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	n := &AiAgentNode{agentIn: make(chan llmagent.Prompt)}
	n.Ctx, n.status = ctx, common.NodeStatusRunning
	var sent []common.Message
	n.Pipeline = stopPipeline{}
	n.sendAnswer = func(m common.Message, _ *logger.Logger) { sent = append(sent, m) }
	sender := &common.Sender{User: "ana", Source: common.SenderSourceNats, At: time.Now()}
	for _, before := range []bool{false, true} {
		sent = nil
		promptCtx, done := n.stops.begin(ctx, sender)
		if before {
			n.stops.stop("ana", time.Now())
		} else {
			time.AfterFunc(30*time.Millisecond, func() { n.stops.stop("ana", time.Now()) })
		}
		if err := n.deliver(llmagent.Prompt{UserName: "ana", Ctx: promptCtx, Done: done}, sender, logger.NewLogger()); err != nil {
			t.Fatal(err)
		}
		if len(sent) != 1 || sent[0].GetPayload()["stopped"] != true || sent[0].GetSender() != sender || n.pendingUser != "" {
			t.Errorf("%v", sent)
		}
		sender = &common.Sender{User: "ana", Source: common.SenderSourceNats, At: time.Now()}
	}
	if len(n.stops.working) != 0 {
		t.Error("it is still noted")
	}
}

type stopPipeline struct{ common.Pipeline }

func TestIsChatStop(t *testing.T) {
	for _, p := range []map[string]any{nil, {}, {"stop": "true"}, {"stop": false}, {"message": "stop"}} {
		if isChatStop(p) {
			t.Error(p)
		}
	}
	if !isChatStop(map[string]any{"stop": true, "message": ""}) {
		t.Error("stop")
	}
}
