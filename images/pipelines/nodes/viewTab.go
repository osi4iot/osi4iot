package nodes

import (
	"context"
	"fmt"
	"maps"
	"strings"
	"time"

	"pipelines/common"
	"pipelines/function_library"
	nats_pkg "pipelines/nats"
	"pipelines/utils"
)

// The nodes in the tabs of a pipeline (docs/pestanas_pipeline.md §4 and §6.1). In a View tab several people simulate at the
// same time, each one with its own values: what a node remembers of the messages (Delay, Batch, Join, Window, Deadband,
// Trigger) is kept for each person, a user in a window of its browser (common.Sender.Person), and forgotten 10 minutes after
// its last message. In an Operate tab there is one state, that of the digital twin.

// personStateExpires is how long the state of the nodes of who simulates stays after its last message.
const personStateExpires = 10 * time.Minute

func (n *BaseNode) tabData() *common.NodeData {
	if n.Pipeline == nil {
		return nil
	}
	return n.Pipeline.GetNodeData(n.NodeUid)
}

func (n *BaseNode) inViewTab() bool {
	data := n.tabData()
	return data != nil && data.TabClass == common.PipelineTabView
}

// GetTabUid is the tab of the node.
func (n *BaseNode) GetTabUid() string {
	if data := n.tabData(); data != nil {
		return data.TabUid
	}
	return ""
}

// personOf is whose state a message changes: "" the common one.
func (n *BaseNode) personOf(msg common.Message) string {
	if msg == nil {
		return ""
	}
	person := msg.GetSender().Person()
	if person == "" || !n.inViewTab() {
		return ""
	}
	return person
}

// cpuInViewTab are the settings of a node that runs a model, in a View tab: on the CPU, also in a replica with a GPU.
func cpuInViewTab(node common.NodeData) map[string]any {
	if node.TabClass != common.PipelineTabView {
		return node.Settings
	}
	settings := maps.Clone(node.Settings)
	if settings == nil {
		settings = map[string]any{}
	}
	settings["executionProvider"] = ProviderCPU
	return settings
}

// ---- the KV keys of the state of each person ----

func personsPrefix(orgHash, digitalTwinUid string) string {
	return fmt.Sprintf("org_%s.dt_%s.person.", orgHash, digitalTwinUid)
}

// personKey is the KV key of a state of the node for a person; name is that of the state: "batch_<uid of the node>".
func (n *BaseNode) personKey(person, name string) string {
	return personsPrefix(n.GetOrgHash(), n.GetDigitalTwinUid()) + person + "." + name
}

// personKeys are the keys of a state of the node (name, or name and what follows) of the people that simulate.
func (n *BaseNode) personKeys(ctx context.Context, kv *nats_pkg.KVStore, name string) ([]string, error) {
	if !n.inViewTab() {
		return nil, nil
	}
	prefix := personsPrefix(n.GetOrgHash(), n.GetDigitalTwinUid())
	keys, err := kv.ListKeys(ctx, prefix)
	if err != nil {
		return nil, err
	}
	var found []string
	for _, key := range keys {
		_, rest, _ := strings.Cut(strings.TrimPrefix(key, prefix), ".")
		if rest == name || strings.HasPrefix(rest, name+".") {
			found = append(found, key)
		}
	}
	return found, nil
}

// personOfKey is the person of a key of personKey ("" if it is another key).
func (n *BaseNode) personOfKey(key string) string {
	rest, ok := strings.CutPrefix(key, personsPrefix(n.GetOrgHash(), n.GetDigitalTwinUid()))
	if !ok {
		return ""
	}
	person, _, _ := strings.Cut(rest, ".")
	return person
}

// ForgetOldState removes from the KV of a digital twin what its View tabs remember of the people that do not simulate any
// more, and the tabStore that nobody uses. The leader does it, once in a while.
func ForgetOldState(ctx context.Context, kv *nats_pkg.KVStore, orgHash, digitalTwinUid string) error {
	return kv.DeleteOlder(ctx, map[string]time.Duration{
		personsPrefix(orgHash, digitalTwinUid):                       personStateExpires,
		function_library.TabStorePrefix(orgHash, digitalTwinUid, ""): function_library.TabStoreExpires,
	})
}

// memoryNodes are the types whose state is that of the last messages: "Reinitialize" clears it. The histories that other
// nodes add up (Totalizer, Rainflow, Degradation…) stay.
var memoryNodes = map[string]string{"Batch": "batch", "Join": "join", "Window": "window", "Deadband": "deadband", "Trigger": "trigger"}

// ClearTabState forgets the tabStore of some tabs and the state of their nodes that remember messages.
func ClearTabState(ctx context.Context, kv *nats_pkg.KVStore, orgHash, digitalTwinUid string, tabUids map[string]bool, tabNodes []*common.NodeData) error {
	keys, err := kv.ListKeys(ctx, "")
	if err != nil {
		return err
	}
	var prefixes, names []string
	for tabUid := range tabUids {
		prefixes = append(prefixes, function_library.TabStorePrefix(orgHash, digitalTwinUid, tabUid))
	}
	twin := fmt.Sprintf("org_%s.dt_%s.", orgHash, digitalTwinUid)
	for _, node := range tabNodes {
		if kind := memoryNodes[node.Type]; kind != "" {
			name := kind + "_" + node.NodeUid
			names = append(names, name)
			prefixes = append(prefixes, twin+name, twin+"kvstore."+name)
		}
	}
	persons := personsPrefix(orgHash, digitalTwinUid)
	for _, key := range keys {
		gone := false
		for _, prefix := range prefixes {
			gone = gone || strings.HasPrefix(key, prefix)
		}
		if rest, ok := strings.CutPrefix(key, persons); ok {
			_, rest, _ = strings.Cut(rest, ".")
			for _, name := range names {
				gone = gone || strings.HasPrefix(rest, name)
			}
		}
		if gone {
			if err := ignoreNotFound(kv.DeleteEntry(ctx, key)); err != nil {
				return err
			}
		}
	}
	return nil
}

// ---- the last message of each person ----

// sendPersonal sends on a wire of a View tab a message of who simulates. When the node at its end does not keep up, the last
// message of each person waits, in the place of its earlier one, and those of the others are not touched: nobody loses the
// last value of its simulator.
func (n *BaseNode) sendPersonal(wire *common.Wire, msg common.Message) {
	// what a View tab shows is not a part of the action that is waited for
	msg.SetRun(nil)
	queue := &wire.Personal
	if !queue.Put(msg.GetSender().Person(), msg, wire.Channel) {
		return
	}
	ctx := n.Ctx
	go func() {
		defer common.Survive(n.Fm.Log(), "node "+n.Type+" "+n.NodeUid)
		for {
			next := queue.Next()
			if next == nil {
				return
			}
			select {
			case wire.Channel <- next:
			case <-ctx.Done():
				queue.Clear()
				return
			}
		}
	}()
}

// isSimulation says whether a message goes only to who simulates: the answers on dtm2sim, to its inbox.
func isSimulation(sender *common.Sender, subject string) bool {
	return sender.Person() != "" && utils.IsSimulationAnswer(subject)
}
