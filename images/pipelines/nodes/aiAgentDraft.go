package nodes

// What an AI agent proposes to change (docs/pestanas_pipeline.md §10): a tab of the pipeline or the data of a FEM model. It
// writes nothing: the proposal is checked here and goes in a card of the chat (aiAgentConfirm.go), and the browser of the user
// opens it as a draft, with the permissions of that user. A tab is deployed, and a version of a model saved, by an Editor.
//
// A card only has what changes: what was there, and its secrets, are not sent. It says on what it was made (the revision), so
// that it is not opened over something else.

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"math"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/dop251/goja"
	"github.com/osi4iot/fem_go_lib/fem"

	"pipelines/common"
)

const (
	// a draft waits for its user while the page is open: it is refused when what it was made on changes
	draftTTL = 24 * time.Hour
	// of a card: a message of NATS has at most 1 MB
	maxDraftBytes = 300 << 10
	maxTabNodes   = 200
	maxFemChanges = 40
	// a larger model is checked when its draft is opened
	maxFemCheckedElements = 200_000
	hiddenSetting         = "(hidden)"
)

// showDraft leaves a draft for the user who asks, whose card goes with the answer.
func (n *AiAgentNode) showDraft(ctx context.Context, card proposalCard) error {
	sender, err := n.promptPerson()
	if err != nil {
		return err
	}
	now := time.Now()
	card.Id, card.Expires = newProposalId(now), now.Add(draftTTL).UnixMilli()
	data, err := json.Marshal(card)
	if err != nil {
		return err
	}
	if len(data) > maxDraftBytes {
		return fmt.Errorf("it is too long (%d kB, %d at most): propose less at once", len(data)>>10, maxDraftBytes>>10)
	}
	n.pendingMu.Lock()
	asked := len(n.pendingCards)
	n.pendingMu.Unlock()
	if asked >= maxProposalsOfPrompt {
		return fmt.Errorf("there are already %d cards in this answer: no more", asked)
	}
	if err := n.countProposal(ctx, sender.User, now); err != nil {
		return err
	}
	n.pendingMu.Lock()
	defer n.pendingMu.Unlock()
	if n.pendingSender != sender {
		return errors.New("the question is over")
	}
	n.pendingCards = append(n.pendingCards, card)
	return nil
}

// promptEditor is the role of who asks in the chat, when it is an Editor of the group and its role lets it change what.
func (n *AiAgentNode) promptEditor(ctx context.Context, what string, may func(common.MemberRole) bool) (common.MemberRole, error) {
	sender, err := n.promptPerson()
	if err != nil {
		return common.MemberRole{}, err
	}
	role, err := n.roleOf(ctx, sender.User)
	if err != nil {
		return role, err
	}
	if !role.IsEditor() {
		return role, fmt.Errorf("only an Editor of the group can change %s: tell the user", what)
	}
	if !may(role) {
		return role, fmt.Errorf("the role %s of the user cannot change %s: tell the user", role.Group.Name, what)
	}
	return role, nil
}

func proposed(what, after string) map[string]any {
	return map[string]any{"state": "proposed", "saved": false,
		"note": what + " is NOT saved. The chat shows the user a card with what changes and a button to open it as a draft, below your answer: say in one or two " +
			"sentences what it does, and that they open it with the button and then " + after + ". Do not write the changes again in your answer."}
}

// ---------------------------------------------------------------- a tab of the pipeline

// tabProposal is a new tab, or what changes in one.
type tabProposal struct {
	TabUid   string     `json:"tabUid"`
	Revision int        `json:"revision"` // that it was made on; 0: a new tab
	Name     string     `json:"name"`
	Class    string     `json:"class"`
	Nodes    []nodeEdit `json:"nodes"`
	Removed  []string   `json:"removed,omitempty"` // uids
}

// nodeEdit is a new node, or how one is left. Settings is a JSON merge patch over those it has (a new node has none).
type nodeEdit struct {
	NodeUid    string              `json:"nodeUid"`
	Name       string              `json:"name"`
	Type       string              `json:"type"`
	X          float64             `json:"x"`
	Y          float64             `json:"y"`
	NumOutputs int                 `json:"numOutputs"`
	Settings   map[string]any      `json:"settings"`
	Wires      [][]common.WireData `json:"wires"`
}

// askedNode is a node as the model gives it.
type askedNode struct {
	Uid       string         `json:"uid"`
	Name      string         `json:"name"`
	NewName   string         `json:"new_name"`
	Type      string         `json:"type"`
	Settings  map[string]any `json:"settings"`
	Outputs   *int           `json:"outputs"`
	OutputsTo *[][]string    `json:"outputs_to"`
}

// how many outputs a new node of a type has (NodePalette.tsx), 1 for the others
var defaultOutputs = map[string]int{"Publish": 0, "Comment": 0, "Email": 0, "TelegramSend": 0, "LinkOut": 0, "Splitter": 2, "Watchdog": 2,
	"MachineState": 2, "PoseEstimation": 2, "FemResults": 2, "FemRunner": 3, "Approval": 4}

func outputsOf(nodeType string, settings map[string]any) int {
	if nodeType == "Switch" {
		if cfg, err := parseSwitchConfig(settings); err == nil {
			return cfg.numOutputs()
		}
	}
	// (one more output with a setting)
	for t, key := range map[string]string{"Deadband": "blockedOutput", "Watchdog": "passThrough", "Alarm": "statusOutput", "Anomaly": "anomaliesOutput", "Trigger": "separateOutput"} {
		if nodeType == t && settings[key] == true {
			if t == "Watchdog" {
				return 3
			}
			return 2
		}
	}
	if n, ok := defaultOutputs[nodeType]; ok {
		return n
	}
	return 1
}

func jsonArgument(args map[string]any, key string, to any) error {
	data, isText := args[key].(string)
	if !isText {
		if args[key] == nil {
			return nil
		}
		raw, err := json.Marshal(args[key])
		if err != nil {
			return err
		}
		data = string(raw)
	}
	if strings.TrimSpace(data) == "" {
		return nil
	}
	if err := json.Unmarshal([]byte(data), to); err != nil {
		return fmt.Errorf("%s is not valid: %w", key, explainJSON(data, err))
	}
	return nil
}

func hasHidden(v any) bool {
	switch v := v.(type) {
	case string:
		return v == hiddenSetting
	case map[string]any:
		for _, x := range v {
			if hasHidden(x) {
				return true
			}
		}
	case []any:
		return slices.ContainsFunc(v, hasHidden)
	}
	return false
}

// proposeTab is the proposal of some changes to a tab (nil: a new one), and the tab as it is left.
func proposeTab(was *twinTab, name, class string, asked []askedNode, remove []string) (*tabProposal, *common.PipelineTab, error) {
	p := &tabProposal{TabUid: newNodeUid(), Name: strings.TrimSpace(name), Class: class, Nodes: []nodeEdit{}}
	after := &common.PipelineTab{Enabled: true}
	if was != nil {
		p.TabUid, p.Revision, after.Enabled = was.TabUid, was.Revision, was.Enabled
		after.Nodes = slices.Clone(was.Nodes)
		if p.Name == "" {
			p.Name = was.Name
		}
		if p.Class == "" {
			p.Class = was.Class
		}
	}
	if p.Name == "" {
		return nil, nil, errors.New("a new tab needs a name")
	}
	if p.Class == "" {
		p.Class = common.PipelineTabView
	}
	after.TabUid, after.Name, after.Class = p.TabUid, p.Name, p.Class

	find := func(ref string) (int, error) {
		at := -1
		for i, x := range after.Nodes {
			if x.NodeUid == ref {
				return i, nil
			}
			if strings.EqualFold(x.Name, ref) {
				if at >= 0 {
					return -1, fmt.Errorf("several nodes are named %q: give the uid of one", ref)
				}
				at = i
			}
		}
		return at, nil
	}
	removed := map[string]bool{}
	for _, ref := range remove {
		i, err := find(ref)
		if err != nil {
			return nil, nil, err
		}
		if i < 0 {
			return nil, nil, fmt.Errorf("the tab has no node %q to remove", ref)
		}
		removed[after.Nodes[i].NodeUid] = true
		p.Removed = append(p.Removed, after.Nodes[i].NodeUid)
		after.Nodes = slices.Delete(after.Nodes, i, i+1)
	}

	patches := map[string]map[string]any{} // of each node that is new or changes
	isNew := map[string]bool{}
	targets := map[string][][]string{}
	for _, a := range asked {
		ref := a.Uid
		if ref == "" {
			ref = a.Name
		}
		if ref == "" {
			return nil, nil, errors.New("each node needs its name")
		}
		if hasHidden(a.Settings) {
			return nil, nil, fmt.Errorf("the settings of %q have the text %q, which is not its value: leave out what you do not change", ref, hiddenSetting)
		}
		i, err := find(ref)
		if err != nil {
			return nil, nil, err
		}
		if i < 0 {
			if a.Type == "" {
				return nil, nil, fmt.Errorf("the tab has no node %q; a new one needs its type", ref)
			}
			if a.Name == "" {
				return nil, nil, fmt.Errorf("the tab has no node with the uid %q", ref)
			}
			after.Nodes = append(after.Nodes, common.PipelineNode{NodeUid: newNodeUid(), Name: a.Name, Type: a.Type, Settings: "{}", Debug: "off"})
			i = len(after.Nodes) - 1
			isNew[after.Nodes[i].NodeUid] = true
		}
		x := &after.Nodes[i]
		if patches[x.NodeUid] != nil {
			return nil, nil, fmt.Errorf("the node %q is twice", ref)
		}
		if a.Type != "" && a.Type != x.Type {
			return nil, nil, fmt.Errorf("the node %q is of type %s, which does not change: remove it and add another one, with another name", x.Name, x.Type)
		}
		if a.NewName != "" {
			x.Name = a.NewName
		}
		patch := a.Settings
		if patch == nil {
			patch = map[string]any{}
		}
		patches[x.NodeUid] = patch
		var settings map[string]any
		if x.Settings != "" {
			if err := json.Unmarshal([]byte(x.Settings), &settings); err != nil {
				return nil, nil, fmt.Errorf("the settings of %q cannot be read: %w", x.Name, err)
			}
		}
		settings, _ = mergePatch(settings, patch).(map[string]any)
		text, err := json.Marshal(settings)
		if err != nil {
			return nil, nil, err
		}
		x.Settings = string(text)
		// the outputs follow the settings, but for those of the types that have as many as wanted. (The editor saves only as
		// many as have wires: what is saved is not how many there are)
		free := x.Type == "Function" || x.Type == "Splitter"
		x.NumOutputs = outputsOf(x.Type, settings)
		if free {
			x.NumOutputs = max(x.NumOutputs, len(x.Wires))
			if a.Outputs != nil {
				x.NumOutputs = *a.Outputs
			}
		}
		if a.OutputsTo != nil {
			targets[x.NodeUid] = *a.OutputsTo
			if free && a.Outputs == nil {
				x.NumOutputs = max(x.NumOutputs, len(*a.OutputsTo))
			}
		}
		if x.NumOutputs < 0 || x.NumOutputs > 50 {
			return nil, nil, fmt.Errorf("the node %q cannot have %d outputs", x.Name, x.NumOutputs)
		}
	}
	if len(after.Nodes) > maxTabNodes {
		return nil, nil, fmt.Errorf("a tab proposed has at most %d nodes", maxTabNodes)
	}

	for i := range after.Nodes {
		x := &after.Nodes[i]
		to, given := targets[x.NodeUid]
		if given {
			if len(to) > x.NumOutputs {
				return nil, nil, fmt.Errorf("the node %q has %d outputs, and outputs_to has %d", x.Name, x.NumOutputs, len(to))
			}
			x.Wires = nil
			for _, names := range to {
				ends := []common.WireData{}
				for _, name := range names {
					j, err := find(name)
					if err != nil {
						return nil, nil, err
					}
					if j < 0 {
						return nil, nil, fmt.Errorf("the output of %q goes to %q, which is not a node of the tab (between tabs, use LinkOut and LinkIn)", x.Name, name)
					}
					ends = append(ends, common.WireData{NodeEndUid: after.Nodes[j].NodeUid})
				}
				x.Wires = append(x.Wires, ends)
			}
		} else {
			// (those to what was removed go with it)
			wires := make([][]common.WireData, len(x.Wires))
			cut := false
			for k, ends := range x.Wires {
				wires[k] = slices.DeleteFunc(slices.Clone(ends), func(w common.WireData) bool { return removed[w.NodeEndUid] })
				cut = cut || len(wires[k]) < len(ends)
			}
			if x.Wires = wires; cut && patches[x.NodeUid] == nil {
				patches[x.NodeUid] = map[string]any{}
			}
		}
		if patches[x.NodeUid] != nil {
			// one list for each output
			if len(x.Wires) > x.NumOutputs {
				x.Wires = x.Wires[:x.NumOutputs]
			}
			for len(x.Wires) < x.NumOutputs {
				x.Wires = append(x.Wires, []common.WireData{})
			}
		}
	}
	placeNodes(after.Nodes, isNew)
	for _, x := range after.Nodes {
		if patch := patches[x.NodeUid]; patch != nil {
			p.Nodes = append(p.Nodes, nodeEdit{NodeUid: x.NodeUid, Name: x.Name, Type: x.Type, X: x.X, Y: x.Y, NumOutputs: x.NumOutputs, Settings: patch, Wires: x.Wires})
		}
	}
	if was != nil && len(p.Nodes) == 0 && len(p.Removed) == 0 && p.Name == was.Name && p.Class == was.Class {
		return nil, nil, errors.New("nothing changes")
	}
	if was == nil && len(p.Nodes) == 0 {
		return nil, nil, errors.New("a new tab needs its nodes")
	}
	return p, after, nil
}

func newNodeUid() string {
	var b [16]byte
	_, _ = rand.Read(b[:]) // (it never fails)
	return hex.EncodeToString(b[:])
}

// placeNodes gives the new nodes a place: after the one that leads to them, without covering any.
func placeNodes(nodes []common.PipelineNode, isNew map[string]bool) {
	const stepX, stepY = 200.0, 70.0
	placed := map[string]*common.PipelineNode{}
	sources := map[string][]string{}
	bottom := 60 - stepY
	for i := range nodes {
		x := &nodes[i]
		if !isNew[x.NodeUid] {
			placed[x.NodeUid] = x
			bottom = max(bottom, x.Y)
		}
		for _, ends := range x.Wires {
			for _, w := range ends {
				sources[w.NodeEndUid] = append(sources[w.NodeEndUid], x.NodeUid)
			}
		}
	}
	put := func(x *common.PipelineNode, px, py float64) {
		covers := func(o *common.PipelineNode) bool { return math.Abs(o.X-px) < stepX-20 && math.Abs(o.Y-py) < stepY-20 }
		for again := true; again; {
			again = false
			for _, o := range placed {
				if covers(o) {
					py, again = py+stepY, true
				}
			}
		}
		x.X, x.Y = px, py
		placed[x.NodeUid] = x
	}
	for left := len(isNew); left > 0; left-- {
		// the next one: that whose sources are all placed, or, in what is left, the first
		var next *common.PipelineNode
		for i := range nodes {
			x := &nodes[i]
			if placed[x.NodeUid] != nil {
				continue
			}
			ready := !slices.ContainsFunc(sources[x.NodeUid], func(uid string) bool { return placed[uid] == nil })
			if ready {
				next = x
				break
			}
			if next == nil {
				next = x
			}
		}
		if next == nil {
			return
		}
		px, py, led := 30.0, bottom+stepY, false
		for _, uid := range sources[next.NodeUid] {
			if s := placed[uid]; s != nil && (!led || s.X+stepX > px) {
				px, py, led = s.X+stepX, s.Y, true
			}
		}
		put(next, px, py)
	}
}

// what is made without opening anything: the others are only checked when they are deployed
var notMadeToCheck = []string{"AiAgent", "MlModel", "Transcriptor", "Translator", "Text2Speech", "Email", "TelegramListen", "TelegramSend"}

// nodeProblem is why a node would not start ("": it is not known).
func (n *AiAgentNode) nodeProblem(x common.PipelineNode, tab *common.PipelineTab) (problem string) {
	defer func() {
		if r := recover(); r != nil {
			problem = fmt.Sprintf("its settings cannot be read: %v", r)
		}
	}()
	var settings map[string]any
	if err := json.Unmarshal([]byte(x.Settings), &settings); err != nil {
		return err.Error()
	}
	if x.Type == "Function" {
		script, _ := settings["onMessageScript"].(string)
		if !strings.Contains(script, "process") {
			return "its onMessageScript must define function process(msg)"
		}
		for _, key := range []string{"onMessageScript", "onInitializationScript", "onStartScript"} {
			script, ok := settings[key].(string)
			if !ok && settings[key] != nil {
				return fmt.Sprintf("its setting %s must be text", key)
			}
			if _, err := goja.Compile(key, script, false); err != nil {
				return err.Error()
			}
		}
		return ""
	}
	if slices.Contains(notMadeToCheck, x.Type) {
		return ""
	}
	_, err := CreateNode(n.Ctx, common.NodeData{NodeUid: x.NodeUid, Name: x.Name, Type: x.Type, Settings: settings, NumOutputs: x.NumOutputs,
		TabUid: tab.TabUid, TabClass: tab.Class, TabName: tab.Name, Limited: tab.Limited}, n.Fm.Log(), n.Fm, n.Pipeline)
	if err != nil {
		return err.Error()
	}
	return ""
}

func (n *AiAgentNode) twinProposeTab(ctx context.Context, args map[string]any) (any, error) {
	role, err := n.promptEditor(ctx, "the pipeline", func(r common.MemberRole) bool {
		return r.EditsTabs(common.PipelineTabView) || r.EditsTabs(common.PipelineTabOperate)
	})
	if err != nil {
		return nil, err
	}
	var asked []askedNode
	if err := jsonArgument(args, "nodes", &asked); err != nil {
		return nil, err
	}
	var remove []string
	if err := jsonArgument(args, "remove", &remove); err != nil {
		return nil, err
	}
	var saved struct {
		Tabs []twinTab `json:"tabs"`
	}
	if err := n.twinGet(ctx, n.twinPath("digital_twin_pipeline"), &saved); err != nil {
		return nil, err
	}
	saved.Tabs = tabsSeen(saved.Tabs, role)
	var was *twinTab
	if name, _ := args["tab"].(string); name != "" {
		i := slices.IndexFunc(saved.Tabs, func(t twinTab) bool { return strings.EqualFold(t.Name, name) || t.TabUid == name })
		if i < 0 {
			return nil, fmt.Errorf("there is no tab %q: see them with overview, or leave tab out for a new one", name)
		}
		was = &saved.Tabs[i]
	}
	name, _ := args["name"].(string)
	class, _ := args["class"].(string)
	p, after, err := proposeTab(was, name, class, asked, remove)
	if err != nil {
		return nil, err
	}
	for _, class := range []string{p.Class, classOfTab(was, p.Class)} {
		if !role.EditsTabs(class) {
			return nil, fmt.Errorf("the role %s of the user cannot change the %s tabs: tell the user", role.Group.Name, class)
		}
	}
	var problems []string
	edited := map[string]bool{}
	for _, e := range p.Nodes {
		edited[e.NodeUid] = true
	}
	for _, x := range after.Nodes {
		if edited[x.NodeUid] {
			if problem := n.nodeProblem(x, after); problem != "" {
				problems = append(problems, fmt.Sprintf("%s (%s): %s", x.Name, x.Type, problem))
			}
		}
	}
	problem, err := n.checkTab(ctx, p, after)
	if err != nil {
		return nil, err
	}
	if problem != "" {
		problems = append(problems, problem)
	}
	if len(problems) > 0 {
		return nil, fmt.Errorf("it was not proposed, as it would not work. Correct it and propose it again: %s", strings.Join(problems, "; "))
	}
	reason, _ := args["reason"].(string)
	card := proposalCard{Kind: proposalTab, Title: fmt.Sprintf("New %s tab %q", p.Class, p.Name), Note: clipText(reason, proposalQuestionText), Tab: p}
	if was != nil {
		card.Title = fmt.Sprintf("Changes to the tab %q", was.Name)
	}
	if err := n.showDraft(ctx, card); err != nil {
		return nil, err
	}
	return proposed("The tab", "deploy it in the editor if they agree"), nil
}

func classOfTab(t *twinTab, otherwise string) string {
	if t == nil {
		return otherwise
	}
	return t.Class
}

// checkTab asks admin_api what it would say of saving the tab, with the others as they are.
func (n *AiAgentNode) checkTab(ctx context.Context, p *tabProposal, after *common.PipelineTab) (string, error) {
	tab := map[string]any{"tabUid": after.TabUid, "name": after.Name, "class": after.Class, "enabled": after.Enabled, "nodes": after.Nodes}
	if p.Revision > 0 {
		tab["revision"] = p.Revision
	}
	status, data, err := n.Fm.FemJobRequest(ctx, http.MethodPost, n.twinPath("digital_twin_pipeline_check"),
		map[string]any{"pipelineFileName": "-", "pipelineFileLastModifDate": "-", "tabs": []any{tab}})
	if err != nil {
		return "", fmt.Errorf("the platform does not answer: %w", err)
	}
	var answer struct {
		Problem *string `json:"problem"`
	}
	if status != http.StatusOK || json.Unmarshal(data, &answer) != nil {
		return "", fmt.Errorf("the platform could not check the tab (%d): %s", status, clipText(string(data), 300))
	}
	if answer.Problem != nil {
		return *answer.Problem, nil
	}
	return "", nil
}

// ---------------------------------------------------------------- the data of a FEM model

// femProposal are changes to the data of a model, made on its draft (revision) or, without one, on its version base.
type femProposal struct {
	ModelId  string      `json:"modelId"`
	Name     string      `json:"name"`
	Base     int         `json:"base"`
	Revision string      `json:"revision"`
	Changes  []femChange `json:"changes"`
}

// femChange is an operation of a JSON Patch (RFC 6902).
type femChange struct {
	Op    string `json:"op"` // add, replace or remove
	Path  string `json:"path"`
	Value any    `json:"value,omitempty"`
}

func pointerParts(path string) ([]string, error) {
	if path == "" || path == "/" {
		return nil, nil
	}
	if !strings.HasPrefix(path, "/") {
		return nil, fmt.Errorf("the path %q must begin with /", path)
	}
	parts := strings.Split(path[1:], "/")
	for i, p := range parts {
		parts[i] = strings.ReplaceAll(strings.ReplaceAll(p, "~1", "/"), "~0", "~")
	}
	return parts, nil
}

func listIndex(part string, n int) (int, error) {
	i, err := strconv.Atoi(part)
	if err != nil || i < 0 || i >= n || strconv.Itoa(i) != part {
		return 0, fmt.Errorf("the list has %d, and there is no %q", n, part)
	}
	return i, nil
}

func childOf(v any, part string) (any, error) {
	switch v := v.(type) {
	case map[string]any:
		if x, ok := v[part]; ok {
			return x, nil
		}
		return nil, fmt.Errorf("there is no %q: there are %s", part, clipText(strings.Join(slices.Sorted(maps.Keys(v)), ", "), 500))
	case []any:
		i, err := listIndex(part, len(v))
		if err != nil {
			return nil, err
		}
		return v[i], nil
	}
	return nil, fmt.Errorf("there is nothing inside a value: %q", part)
}

// applyChange changes a copy of v, and tells what was there.
func applyChange(v any, parts []string, c femChange) (next, before any, err error) {
	part := parts[0]
	if len(parts) > 1 {
		child, err := childOf(v, part)
		if err != nil {
			return nil, nil, err
		}
		if child, before, err = applyChange(child, parts[1:], c); err != nil {
			return nil, nil, err
		}
		return withChild(v, part, child), before, nil
	}
	switch v := v.(type) {
	case map[string]any:
		before, there := v[part]
		if !there && c.Op != "add" {
			_, err := childOf(v, part)
			return nil, nil, err
		}
		if c.Op == "remove" {
			out := maps.Clone(v)
			delete(out, part)
			return out, before, nil
		}
		return withChild(v, part, c.Value), before, nil
	case []any:
		if c.Op == "add" {
			i := len(v)
			if part != "-" && part != strconv.Itoa(i) {
				if i, err = listIndex(part, len(v)); err != nil {
					return nil, nil, err
				}
			}
			return slices.Insert(slices.Clone(v), i, c.Value), nil, nil
		}
		i, err := listIndex(part, len(v))
		if err != nil {
			return nil, nil, err
		}
		if c.Op == "remove" {
			return slices.Delete(slices.Clone(v), i, i+1), v[i], nil
		}
		return withChild(v, part, c.Value), v[i], nil
	}
	return nil, nil, fmt.Errorf("there is nothing inside a value: %q", part)
}

func withChild(v any, part string, child any) any {
	switch v := v.(type) {
	case map[string]any:
		out := maps.Clone(v)
		out[part] = child
		return out
	case []any:
		out := slices.Clone(v)
		i, _ := strconv.Atoi(part)
		out[i] = child
		return out
	}
	return v
}

// changeFemData applies some changes, and tells each one for the card.
func changeFemData(data map[string]any, changes []femChange) (map[string]any, []proposalValue, error) {
	if len(changes) == 0 {
		return nil, nil, errors.New("there are no changes")
	}
	if len(changes) > maxFemChanges {
		return nil, nil, fmt.Errorf("at most %d changes at once", maxFemChanges)
	}
	var v any = data
	var told []proposalValue
	for _, c := range changes {
		parts, err := pointerParts(c.Path)
		if err != nil {
			return nil, nil, err
		}
		if len(parts) == 0 {
			return nil, nil, errors.New("a change needs the path of what it changes")
		}
		if !slices.Contains([]string{"add", "replace", "remove"}, c.Op) {
			return nil, nil, fmt.Errorf("op must be add, replace or remove, and not %q", c.Op)
		}
		if c.Op != "remove" && c.Value == nil {
			return nil, nil, fmt.Errorf("the change of %s needs its value", c.Path)
		}
		if fem.IsMesh(parts[0]) {
			return nil, nil, fmt.Errorf("%s is of the mesh, which does not change here: it is changed in the program of the model, or meshed again in the tab FEM Models", parts[0])
		}
		next, before, err := applyChange(v, parts, c)
		if err != nil {
			return nil, nil, fmt.Errorf("%s: %w", c.Path, err)
		}
		v = next
		half := func(x any) string { return clipText(cardText(x), proposalValueText/2) }
		text := "new: " + half(c.Value)
		switch {
		case c.Op == "remove":
			text = half(before) + " → removed"
		case before != nil:
			text = half(before) + " → " + half(c.Value)
		}
		told = append(told, proposalValue{Name: c.Path, Value: text})
	}
	return v.(map[string]any), told, nil
}

// femModelPrepared tells of a state with data: geometry is that of a model that has no mesh yet.
func femModelPrepared(state string) bool {
	return state == "ready" || state == "invalid" || state == "geometry"
}

// femModelNow is what an Editor changes of a model: its draft or, without one, its last version.
func femModelNow(m *twinFemModel) (v *twinFemVersion, base int, err error) {
	if m.Draft != nil {
		if m.Draft.State == "preparing" {
			return nil, 0, fmt.Errorf("the draft of %s is being prepared: try again in a moment", m.Name)
		}
		return m.Draft, m.Draft.Base, nil
	}
	if !femModelPrepared(m.Version.State) {
		return nil, 0, fmt.Errorf("the model %s is %q: it has no data yet", m.Name, m.Version.State)
	}
	return &m.Version, m.Version.Version, nil
}

// femModelData are the data of a model as an Editor would change them.
func (n *AiAgentNode) femModelData(ctx context.Context, m *twinFemModel) (map[string]any, string, error) {
	v, _, err := femModelNow(m)
	if err != nil {
		return nil, "", err
	}
	folder := fmt.Sprintf("org_data/org_%s/group_%s/digitalTwin_%s/fem/%s", n.GetOrgId(), n.GetGroupId(), n.GetDigitalTwinId(), m.Id)
	file := fmt.Sprintf("%s/versions/%d/data.json.gz", folder, v.Version)
	if m.Draft != nil {
		file = fmt.Sprintf("%s/draft/%s/data.json.gz", folder, v.Revision)
		if (v.Task == "mesh" || v.Task == "file") && !femModelPrepared(v.State) {
			file = fmt.Sprintf("%s/draft/%s/old_data.json.gz", folder, v.Revision) // (its mesh failed: admin_api's shownFiles)
		}
	}
	data, err := n.Fm.FemModelData(ctx, file)
	if err != nil {
		return nil, "", fmt.Errorf("the data of %s could not be read: %w", m.Name, err)
	}
	return data, fmt.Sprintf("%s/mesh/%s/mesh.json.gz", folder, v.MeshHash), nil
}

// partOfData is a part of the data of a model, or what there is in it when it is long.
func partOfData(data map[string]any, path string) (any, error) {
	parts, err := pointerParts(path)
	if err != nil {
		return nil, err
	}
	var v any = data
	for _, part := range parts {
		if v, err = childOf(v, part); err != nil {
			return nil, err
		}
	}
	if text, err := json.Marshal(v); err == nil && len(text) <= femMaxResultBytes-1000 && len(parts) > 0 {
		return map[string]any{"path": path, "value": v}, nil
	}
	brief := func(x any) string {
		switch x := x.(type) {
		case map[string]any:
			return fmt.Sprintf("%d: %s", len(x), clipText(strings.Join(slices.Sorted(maps.Keys(x)), ", "), 200))
		case []any:
			return fmt.Sprintf("a list of %d", len(x))
		}
		return cardText(x)
	}
	out := map[string]any{"path": path, "note": "ask for a part with its path"}
	switch v := v.(type) {
	case map[string]any:
		has := map[string]string{}
		for _, k := range slices.Sorted(maps.Keys(v)) {
			if len(has) == 150 {
				out["note"] = fmt.Sprintf("it has %d, and these are the first ones: ask for a part with its path", len(v))
				break
			}
			has[k] = clipText(brief(v[k]), 120)
		}
		out["has"] = has
	case []any:
		first := []string{}
		for _, x := range v[:min(len(v), 20)] {
			first = append(first, cardText(x))
		}
		out["length"], out["first"] = len(v), first
	}
	return out, nil
}

func (n *AiAgentNode) twinProposeFemChange(ctx context.Context, args map[string]any) (any, error) {
	if _, err := n.promptEditor(ctx, "a FEM model", common.MemberRole.EditsFemModels); err != nil {
		return nil, err
	}
	var changes []femChange
	if err := jsonArgument(args, "changes", &changes); err != nil {
		return nil, err
	}
	name, _ := args["name"].(string)
	m, err := n.femModelNamed(ctx, name)
	if err != nil {
		return nil, err
	}
	if m.MadeBy == "pipeline" {
		return nil, fmt.Errorf("the pipeline makes the model %s: it is changed in its FEM Runner node, or the user duplicates it in the tab FEM Models and changes the copy", name)
	}
	now, base, err := femModelNow(m)
	if err != nil {
		return nil, err
	}
	data, mesh, err := n.femModelData(ctx, m)
	if err != nil {
		return nil, err
	}
	after, told, err := changeFemData(data, changes)
	if err != nil {
		return nil, err
	}
	card := proposalCard{Kind: proposalFem, Title: "Changes to the FEM model " + name, Values: told,
		Fem: &femProposal{ModelId: m.Id, Name: name, Base: base, Changes: changes}}
	if m.Draft != nil {
		card.Fem.Revision = now.Revision
		card.Description = "Over the draft that there is, whose changes are kept."
	}
	if elements, _ := toNumber(m.Version.Summary["elements"]); elements <= maxFemCheckedElements {
		result, err := n.Fm.CheckFemModel(ctx, mesh, after, now.Origin)
		if err != nil {
			return nil, fmt.Errorf("the changes could not be checked: %w", err)
		}
		if result.State == "geometry" {
			card.Description = strings.TrimSpace(card.Description + " The model has no mesh yet: it is meshed before it is calculated.")
		}
		wrong := []string{}
		if result.State != "ready" {
			if result.Error != "" {
				wrong = append(wrong, result.Error)
			}
			for _, p := range result.Problems {
				if p.Level == "error" && len(wrong) < 10 {
					wrong = append(wrong, strings.TrimPrefix(p.Path+": "+p.Message, ": "))
				}
			}
		}
		if len(wrong) > 0 || result.State == "invalid" || result.State == "failed" {
			// (one that could not be calculated before may be mended little by little)
			wasWrong := now.State == "invalid" || slices.ContainsFunc(now.Problems, func(p map[string]any) bool { return p["level"] == "error" })
			if result.State == "failed" || !wasWrong {
				return nil, fmt.Errorf("it was not proposed, as the model could not be calculated. Correct it and propose it again: %s", strings.Join(wrong, "; "))
			}
			card.Description = strings.TrimSpace(card.Description + " The model still cannot be calculated: " + strings.Join(wrong, "; "))
		}
	}
	reason, _ := args["reason"].(string)
	card.Note = clipText(reason, proposalQuestionText)
	if err := n.showDraft(ctx, card); err != nil {
		return nil, err
	}
	return proposed("The change", "see it in the tab FEM Models and save it as a version if they agree"), nil
}
