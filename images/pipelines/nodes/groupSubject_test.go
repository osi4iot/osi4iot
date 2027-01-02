package nodes

import (
	"context"
	"testing"
	"time"

	"pipelines/common"
	"pipelines/message"

	"github.com/nats-io/nats.go"
)

type subjectsManager struct {
	*twinManager
	sent []string
}

func (m *subjectsManager) GetGroup(string) *common.Group { return &common.Group{GroupUID: "g1"} }
func (m *subjectsManager) NatsPublishWithHeaders(subject string, _ nats.Header, _ []byte) error {
	m.sent = append(m.sent, subject)
	return nil
}

type subjectsPipeline struct{ twinPipeline }

func (*subjectsPipeline) GetAssetId() string { return "a" }

// A pipeline that was saved before this rule does not start the node either (the rule: utils.GroupSubjectProblem), and an
// answer only goes to an inbox or to the group.
func TestNodesKeepToTheirGroup(t *testing.T) {
	_, twin, _ := tabAgent(t)
	m := &subjectsManager{twinManager: twin}
	p := &subjectsPipeline{}
	for _, c := range []struct {
		mode, topic string
		ok          bool
	}{
		{"Generic nats", "dev2dtm.Group_g1.Topic_a", true},
		{"Generic mqtt", "dev2dtm/Group_g1/Topic_a", true},
		{"Generic nats", "dev2dtm.Group_g2.Topic_a", false},
		{"Generic mqtt", "dev2dtm/Group_g2/Topic_a", false},
		{"Generic nats", "user.eva.sim2dtm.Group_g1.Topic_a", false},
		{"Generic nats", ">", false},
	} {
		data := common.NodeData{NodeUid: "n", Settings: map[string]any{"listenTo": c.mode, "publishTo": c.mode, "topic": c.topic}}
		if _, err := CreateListenNode(data, m, p); (err == nil) != c.ok {
			t.Errorf("listen %s %s: %v", c.mode, c.topic, err)
		}
		if _, err := CreatePublishNode(data, m, p); (err == nil) != c.ok {
			t.Errorf("publish %s %s: %v", c.mode, c.topic, err)
		}
	}

	reply, err := CreatePublishNode(common.NodeData{NodeUid: "n", Settings: map[string]any{"publishTo": "Reply"}}, m, p)
	if err != nil {
		t.Fatal(err)
	}
	reply.Ctx = context.Background()
	for subject, ok := range map[string]bool{"_INBOX.abc": true, "_INBOX_U_eva.abc": true, "dtm2dev.Group_g2.Topic_a": false} {
		m.sent = nil
		msg := message.NewMessageFromPayload(map[string]any{"x": 1})
		msg.SetReplyContext(&common.ReplyContext{Subject: subject, ExpiresAt: time.Now().Add(time.Minute)})
		if err := reply.processMessage(msg, m.Log()); (err == nil) != ok || (len(m.sent) == 1) != ok {
			t.Errorf("the answer to %s: %v %v", subject, err, m.sent)
		}
	}
}
