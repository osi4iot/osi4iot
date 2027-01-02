package flows_manager

import (
	"context"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"time"

	"pipelines/common"
	"pipelines/nodes"
	"pipelines/utils"
)

// The tabs of a pipeline (docs/pestanas_pipeline.md §7). There is one Pipeline for each digital twin, with its leader
// election, its chat and its subscriptions; each node knows its tab. A tab is made again, started or stopped by itself: the
// nodes and wires of the others are not touched, and no wire goes from a tab to another (nodes/linkNodes.go).

// the time the nodes have to start, or to stop
var nodesTimeout = 5 * time.Second

// waitFor waits until done, at most nodesTimeout. false: it was not done.
func waitFor(ctx context.Context, done func() bool) bool {
	ticker := time.NewTicker(20 * time.Millisecond)
	defer ticker.Stop()
	timeout := time.NewTimer(nodesTimeout)
	defer timeout.Stop()
	for !done() {
		select {
		case <-ctx.Done():
			return false
		case <-timeout.C:
			return done()
		case <-ticker.C:
		}
	}
	return true
}

func inTabs(tabUids []string, tabUid string) bool {
	if tabUids == nil {
		return true
	}
	for _, uid := range tabUids {
		if uid == tabUid {
			return true
		}
	}
	return false
}

// addTabs makes the nodes and wires of some tabs, those enabled, and gives what could not be made.
func (p *Pipeline) addTabs(ctx context.Context, tabs []common.PipelineTab) []string {
	var problems []string
	var added []*common.NodeData
	p.mu.Lock()
	for _, tab := range tabs {
		if !tab.Enabled {
			continue
		}
		p.tabStatus[tab.TabUid] = common.PipelineStatusCreated
		for _, node := range tab.Nodes {
			debug := node.Debug
			if debug == "" {
				debug = "off"
			}
			var settings map[string]any
			if err := json.Unmarshal([]byte(node.Settings), &settings); err != nil {
				p.Fm.log.Errorf("Failed to unmarshal settings for node %s: %v", node.Name, err)
			}
			nodeData := &common.NodeData{
				NodeUid:    node.NodeUid,
				Name:       node.Name,
				Type:       node.Type,
				Xpos:       node.X,
				Ypos:       node.Y,
				Settings:   settings,
				NumOutputs: node.NumOutputs,
				Debug:      debug,
				TabUid:     tab.TabUid,
				TabClass:   tab.Class,
				TabName:    tab.Name,
				Limited:    tab.Limited,
			}
			p.NodesData[node.NodeUid] = nodeData
			added = append(added, nodeData)
		}
	}
	p.mu.Unlock()

	// not under the lock: a node reads its pipeline while it is made
	made := make(map[string]common.Node, len(added))
	for _, nodeData := range added {
		if nodeData.TabClass == common.PipelineTabView {
			// admin_api refuses to save it: this is for what comes another way
			if problem := common.NodeViewProblem(nodeData.Type, nodeData.Settings); problem != "" {
				problems = append(problems, fmt.Sprintf("The node %s cannot be in the View tab %s: %s.", nodeData.Name, nodeData.TabName, problem))
				continue
			}
		}
		node, err := nodes.CreateNode(ctx, *nodeData, p.Fm.log, p.Fm, p)
		if err != nil {
			problems = append(problems, fmt.Sprintf("Failed to create node %s: %v.", nodeData.Name, err))
		} else if node != nil {
			made[nodeData.NodeUid] = node
		}
	}

	p.mu.Lock()
	defer p.mu.Unlock()
	for uid, node := range made {
		p.Nodes[uid] = node
	}
	for _, tab := range tabs {
		if !tab.Enabled {
			continue
		}
		for _, node := range tab.Nodes {
			for outputIndex, wires := range node.Wires {
				for _, end := range wires {
					wireUid, _ := utils.GenerateNanoID(20)
					wire := p.Fm.CreatePipelineWire(ctx, &common.Wire{
						WireUid:         wireUid,
						Name:            fmt.Sprintf("%s:%d:%s", node.Name, outputIndex, end.NodeEndUid),
						NodeIniUid:      node.NodeUid,
						NodeEndUid:      end.NodeEndUid,
						NiniOutputIndex: outputIndex,
					})
					if data := p.NodesData[end.NodeEndUid]; data != nil && data.TabUid != tab.TabUid {
						problems = append(problems, fmt.Sprintf("The wire %s goes to another tab.", wire.Name))
						continue
					}
					if err := p.addWireToPipelineUnsafe(wire); err != nil {
						problems = append(problems, fmt.Sprintf("Failed to add wire with UID %s: %v.", wireUid, err))
					}
				}
			}
		}
	}
	return problems
}

// removeTabs forgets the nodes and wires of some tabs, already stopped.
func (p *Pipeline) removeTabs(tabUids []string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	gone := map[string]bool{}
	for uid, data := range p.NodesData {
		if inTabs(tabUids, data.TabUid) {
			gone[uid] = true
		}
	}
	for uid := range gone {
		for index := range p.NodeOutputWires[uid] {
			delete(p.NodeOutputByIndex, makePipelineNodeOutputIndexKey(uid, index))
		}
		delete(p.NodesData, uid)
		delete(p.Nodes, uid)
		delete(p.NodeOutputWires, uid)
		delete(p.NodeInputWires, uid)
	}
	for uid, wire := range p.Wires {
		if gone[wire.NodeIniUid] || gone[wire.NodeEndUid] {
			if wire.Cancel != nil {
				wire.Cancel()
			}
			delete(p.Wires, uid)
		}
	}
	for _, uid := range tabUids {
		delete(p.tabStatus, uid)
	}
}

// nodesOfTabs are the nodes of some tabs (nil: of all), and the names of those that could not be made.
func (p *Pipeline) nodesOfTabs(tabUids []string) (map[string]common.Node, []string) {
	p.mu.RLock()
	defer p.mu.RUnlock()
	found := map[string]common.Node{}
	var missing []string
	for uid, data := range p.NodesData {
		if !inTabs(tabUids, data.TabUid) {
			continue
		}
		if node := p.Nodes[uid]; node != nil {
			found[uid] = node
		} else {
			missing = append(missing, data.Name)
		}
	}
	sort.Strings(missing)
	return found, missing
}

func (p *Pipeline) stopNodes(ctx context.Context, stopping map[string]common.Node) bool {
	for _, node := range stopping {
		node.Stop(p.Fm.log)
	}
	return waitFor(ctx, func() bool {
		for _, node := range stopping {
			if node.GetStatus() == common.NodeStatusRunning {
				return false
			}
		}
		return true
	})
}

func (p *Pipeline) startElecting(ctx context.Context) {
	p.mu.Lock()
	start := !p.electing && p.LeaderElector != nil
	p.electing = p.electing || start
	p.mu.Unlock()
	if start {
		clock, stop := context.WithCancel(ctx)
		p.mu.Lock()
		p.stopForgetting = stop
		p.mu.Unlock()
		go p.forgetOldState(clock)
		if err := p.LeaderElector.Start(ctx); err != nil {
			p.Fm.log.Errorf("Leader election of digital twin %s: %v", p.DigitalTwinId, err)
		}
	}
}

func (p *Pipeline) stopElecting(ctx context.Context) {
	p.mu.Lock()
	stop := p.electing
	p.electing = false
	forgetting := p.stopForgetting
	p.stopForgetting = nil
	p.mu.Unlock()
	if forgetting != nil {
		forgetting()
	}
	if stop {
		p.LeaderElector.Stop(ctx)
	}
}

// forgetOldState has the leader remove, each minute, what the View tabs remember of the people that do not simulate any more,
// and, each hour in the twins without View tabs, the tabStore that nobody uses.
func (p *Pipeline) forgetOldState(ctx context.Context) {
	defer common.Survive(p.Fm.log, "state of the tabs of digital twin "+p.DigitalTwinId)
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	for minute := 0; ; minute++ {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
		if !p.LeaderElector.IsLeader() || (minute%60 != 0 && !p.hasViewTabs()) {
			continue
		}
		store := p.Fm.GetDigitalTwinKvStore(p.DigitalTwinId)
		if store == nil {
			continue
		}
		if err := nodes.ForgetOldState(ctx, store, p.GetOrgHash(), p.GetDigitalTwinUid()); err != nil && ctx.Err() == nil {
			p.Fm.log.Warnf("Digital twin %s: old state of the tabs not removed: %v", p.DigitalTwinId, err)
		}
	}
}

func (p *Pipeline) hasViewTabs() bool {
	p.mu.RLock()
	defer p.mu.RUnlock()
	for _, data := range p.NodesData {
		if data.TabClass == common.PipelineTabView {
			return true
		}
	}
	return false
}

// clearTabs forgets the tabStore of some tabs and the messages their nodes remember ("Reinitialize").
func (p *Pipeline) clearTabs(ctx context.Context, tabUids []string) {
	store := p.Fm.GetDigitalTwinKvStore(p.DigitalTwinId)
	if store == nil {
		return
	}
	clearing := map[string]bool{}
	var data []*common.NodeData
	p.mu.RLock()
	for _, node := range p.NodesData {
		if inTabs(tabUids, node.TabUid) {
			clearing[node.TabUid] = true
			data = append(data, node)
		}
	}
	p.mu.RUnlock()
	if err := nodes.ClearTabState(ctx, store, p.GetOrgHash(), p.GetDigitalTwinUid(), clearing, data); err != nil {
		p.Fm.log.Errorf("Digital twin %s: state of the tabs not cleared: %v", p.DigitalTwinId, err)
	}
}

// startTabs starts the nodes of some tabs (nil: of all) and waits for them.
func (p *Pipeline) startTabs(ctx context.Context, tabUids []string, needReinitialization bool) {
	startTime := time.Now()
	starting, missing := p.nodesOfTabs(tabUids)
	p.startElecting(ctx)
	p.pruneAssetStateProjections(ctx)
	if needReinitialization {
		p.clearTabs(ctx, tabUids)
	}
	for _, node := range starting {
		node.Start(ctx, p.Fm.log, needReinitialization)
	}
	waitFor(ctx, func() bool {
		for _, node := range starting {
			if node.GetStatus() != common.NodeStatusRunning {
				return false
			}
		}
		return true
	})

	var notRunning []string
	for _, name := range missing {
		notRunning = append(notRunning, fmt.Sprintf("Node: %s (not created).", name))
	}
	for _, node := range starting {
		if node.GetStatus() != common.NodeStatusRunning {
			notRunning = append(notRunning, fmt.Sprintf("Node: %s (%s).", node.GetName(), node.GetStatus().String()))
		}
	}
	what := "Pipeline"
	if tabUids != nil {
		what = fmt.Sprintf("%d tab(s) of the pipeline", len(tabUids))
	}
	if len(notRunning) == 0 {
		p.Fm.log.Infof("%s running in digital twin %s (took %v)", what, p.DigitalTwinId, time.Since(startTime))
		p.LogPipelineInfo(fmt.Sprintf("%s of digital twin '%s' started successfully.", what, p.DigitalTwinDescription))
	} else {
		p.Fm.log.Warnf("Nodes not running in digital twin %s: %v", p.DigitalTwinId, notRunning)
		p.LogPipelineError("Pipeline start failed", "Nodes not running: "+strings.Join(notRunning, " "))
	}
	p.refreshStatus(ctx)
}

// refreshStatus takes the status of each tab from its nodes: running when all of them run, stopped when none does, and with
// an error otherwise. That of the pipeline is the worst of its tabs; tabs stopped beside others that run do not count.
func (p *Pipeline) refreshStatus(ctx context.Context) {
	p.mu.Lock()
	total, running, bad := map[string]int{}, map[string]int{}, map[string]bool{}
	for uid, data := range p.NodesData {
		total[data.TabUid]++
		node := p.Nodes[uid]
		if node == nil || node.GetStatus() == common.NodeStatusError {
			bad[data.TabUid] = true
		} else if node.GetStatus() == common.NodeStatusRunning {
			running[data.TabUid]++
		}
	}
	anyRunning, anyBad := false, false
	for tabUid := range p.tabStatus {
		switch {
		case bad[tabUid] || (running[tabUid] > 0 && running[tabUid] < total[tabUid]):
			p.tabStatus[tabUid] = common.PipelineStatusError
			anyBad = true
		case total[tabUid] > 0 && running[tabUid] == 0:
			p.tabStatus[tabUid] = common.PipelineStatusStopped
		default: // (an empty tab too)
			p.tabStatus[tabUid] = common.PipelineStatusRunning
			anyRunning = anyRunning || total[tabUid] > 0
		}
	}
	switch {
	case anyBad:
		p.Status = common.PipelineStatusError
	case anyRunning:
		p.Status = common.PipelineStatusRunning
	default:
		p.Status = common.PipelineStatusStopped
	}
	p.mu.Unlock()
	p.PublishPipelineStatus(p.statusMessage(ctx))
}

// UpdateTabs makes again some tabs of the pipeline, from tabs (those of the whole pipeline, as they are now), and starts
// them. Those that are not in tabs any more, or are disabled, stay out.
func (p *Pipeline) UpdateTabs(ctx context.Context, tabs []common.PipelineTab, changed []string) {
	if len(changed) == 0 {
		return
	}
	old, _ := p.nodesOfTabs(changed)
	if !p.stopNodes(ctx, old) {
		p.LogPipelineError("Pipeline stop failed", "Timeout while waiting for the nodes of a tab to stop")
	}
	p.removeTabs(changed)

	var loading []common.PipelineTab
	for _, tab := range tabs {
		if inTabs(changed, tab.TabUid) {
			loading = append(loading, tab)
		}
	}
	if problems := p.addTabs(ctx, loading); len(problems) > 0 {
		p.Fm.log.Errorf("Pipeline of digital twin %s: %s", p.DigitalTwinId, strings.Join(problems, " "))
		p.LogPipelineError("Pipeline creation failed", strings.Join(problems, "\n"))
	}
	p.startTabs(ctx, changed, false)
}

func (p *Pipeline) StartTabs(ctx context.Context, tabUids []string, needReinitialization bool) {
	p.startTabs(ctx, tabUids, needReinitialization)
}

func (p *Pipeline) StopTabs(ctx context.Context, tabUids []string) {
	stopping, _ := p.nodesOfTabs(tabUids)
	if p.stopNodes(ctx, stopping) {
		p.LogPipelineInfo(fmt.Sprintf("%d tab(s) of the pipeline stopped", len(tabUids)))
	} else {
		p.LogPipelineError("Pipeline stop failed", "Timeout while waiting for the nodes of a tab to stop")
	}
	p.refreshStatus(ctx)
	for _, node := range p.GetNodes() {
		if node.GetStatus() == common.NodeStatusRunning {
			return
		}
	}
	p.stopElecting(ctx)
}

// ── the pipeline actions about some tabs ─────────────────────

// tabsOfContext are the tabs that a pipeline_action is about (nil: all).
func tabsOfContext(context map[string]any) []string {
	list, _ := context["tabs"].([]any)
	var tabs []string
	for _, item := range list {
		if uid, ok := item.(string); ok && uid != "" {
			tabs = append(tabs, uid)
		}
	}
	return tabs
}

// ApplyPipelineAction does an update, start, stop or restart of the pipeline of a digital twin, or of some of its tabs.
func (fm *FlowsManager) ApplyPipelineAction(ctx context.Context, digitalTwinId, action string, tabs []string, reinitialize bool) {
	digitalTwin := fm.GetDigitalTwin(digitalTwinId)
	whole := len(tabs) == 0 || digitalTwin == nil || digitalTwin.Pipeline == nil || !fm.canRunPipeline(digitalTwin)
	if !whole && action == "update" {
		// the replicas that run it change with the nodes that need a GPU
		p, ok := digitalTwin.Pipeline.(*Pipeline)
		whole = ok && p.RequiresGpu != fm.usesGpuReplicas(digitalTwin)
	}
	if whole {
		switch action {
		case "update":
			fm.UpdatePipelineInDigitalTwin(ctx, digitalTwinId)
		case "stop":
			fm.StopNodesInDigitalTwin(ctx, digitalTwinId, "stop")
		case "start":
			fm.StartNodesInDigitalTwin(ctx, digitalTwinId, reinitialize)
		case "restart":
			fm.RestartNodesInDigitalTwin(ctx, digitalTwinId, reinitialize)
		}
		return
	}
	fm.log.Infof("Pipeline of digital twin %s: %s of %d tab(s)", digitalTwinId, action, len(tabs))
	switch action {
	case "update":
		current, err := common.ParsePipelineTabs(digitalTwin.PipelineFileData)
		if err != nil {
			fm.log.Errorf("Digital twin %s: %v", digitalTwinId, err)
			return
		}
		digitalTwin.Pipeline.UpdateTabs(ctx, current, tabs)
	case "stop":
		digitalTwin.Pipeline.StopTabs(ctx, tabs)
	case "start":
		digitalTwin.Pipeline.StartTabs(ctx, tabs, reinitialize)
	case "restart":
		digitalTwin.Pipeline.StopTabs(ctx, tabs)
		digitalTwin.Pipeline.StartTabs(ctx, tabs, reinitialize)
	}
}
