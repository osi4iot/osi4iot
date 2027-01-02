package nodes

import (
	"context"
	"errors"
	"testing"

	"pipelines/common"
)

type limitedManager struct {
	common.Manager
	tab, person *common.Reach
	err         error
}

func (m *limitedManager) GetGroup(string) *common.Group { return &common.Group{GroupUID: "g1"} }
func (m *limitedManager) LimitedReach(context.Context, string, string, string) (*common.Reach, error) {
	return m.tab, m.err
}
func (m *limitedManager) PersonReach(context.Context, string, string) (*common.Reach, error) {
	return m.person, m.err
}

type limitedPipeline struct {
	common.Pipeline
	limited bool
}

func (p *limitedPipeline) GetGroupId() string       { return "1" }
func (p *limitedPipeline) GetAssetId() string       { return "2" }
func (p *limitedPipeline) GetDigitalTwinId() string { return "7" }
func (p *limitedPipeline) GetNodeData(string) *common.NodeData {
	return &common.NodeData{Limited: p.limited}
}

func TestLimitedTab(t *testing.T) {
	tab := common.ReachOf([]string{"root"}, []string{"t1"})
	tab.RootAssetUid = "root"
	fm, p := &limitedManager{tab: tab}, &limitedPipeline{limited: true}
	n := &BaseNode{Fm: fm, Pipeline: p, NodeUid: "n"}

	if genericSubjectProblem(fm, p, true, "dev2pdb.Group_g1.Topic_t1", false) != nil || genericSubjectProblem(fm, p, true, "dev2pdb.Group_g1.>", false) == nil ||
		genericSubjectProblem(fm, p, false, "dev2pdb.Group_g1.>", false) != nil || genericSubjectProblem(fm, p, true, "dev2pdb.Group_g2.Topic_t1", false) == nil {
		t.Error("the generic subjects")
	}
	for subject, want := range map[string]bool{"_INBOX.x": true, "dtm2sim.Group_g1.Topic_t1": true, "dtm2sim.Group_g1.Topic_t2": false} {
		if n.mayReply(subject) != want {
			t.Errorf("reply to %s", subject)
		}
	}
	for topic, want := range map[string]bool{"Topic_t1": true, "dev2pdb.Group_g1.Topic_t1": true, "Topic_t2": false, "Topic_t1.x": false, "": false} {
		if (n.storeProblem(topic) == nil) != want {
			t.Errorf("store with %q", topic)
		}
	}
	fm.err = errors.New("no administration")
	if n.storeProblem("Topic_t1") == nil || n.mayReply("dtm2sim.Group_g1.Topic_t1") || genericSubjectProblem(fm, p, true, "dev2pdb.Group_g1.Topic_t1", false) == nil {
		t.Error("what is not known is not allowed")
	}
	p.limited = false
	if n.storeProblem("Topic_t2") != nil || !n.mayReply("dtm2sim.Group_g1.Topic_t2") {
		t.Error("a tab that is not limited")
	}
}

// What an agent reaches is what both its tab and the person that it answers do.
func TestAgentReach(t *testing.T) {
	fm := &limitedManager{person: common.ReachOf([]string{"a", "b"}, []string{"ta"})}
	agent := &AiAgentNode{}
	r := &agentReach{fm: fm, p: &limitedPipeline{}}
	r.node.Store(agent)
	if reach, err := r.now(t.Context()); err != nil || reach != nil {
		t.Errorf("of nobody: %v %v", reach, err)
	}
	agent.pendingSender = &common.Sender{User: "-100", Source: common.SenderSourceTelegram}
	if reach, _ := r.now(t.Context()); reach != nil {
		t.Error("a chat of Telegram is of the whole group")
	}
	agent.pendingSender = &common.Sender{User: "eva", Source: common.SenderSourceNats}
	if reach, _ := r.now(t.Context()); reach.Asset("c") || !reach.Asset("a") {
		t.Error("the folders of who asks")
	}
	r.limited, fm.tab = true, common.ReachOf([]string{"b", "c"}, []string{"ta", "tc"})
	if reach, _ := r.now(t.Context()); reach.Asset("a") || reach.Asset("c") || !reach.Asset("b") || reach.Topic("tc") || !reach.Topic("ta") {
		t.Errorf("in a limited tab: %+v", reach)
	}
	fm.err = errors.New("no administration")
	if _, err := r.now(t.Context()); err == nil {
		t.Error("what is not known is not allowed")
	}
}
