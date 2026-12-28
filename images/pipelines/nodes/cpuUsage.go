package nodes

import (
	"fmt"
	"math"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"

	"pipelines/pipelinelog"
)

// CPU of the digital twins
//
// The replicas of pipelines run the pipelines of many digital twins, which share their cores: a pipeline whose
// nodes work hard, or get many messages, leaves less to the others. To see which, the CPU time that each node
// takes to handle its messages is measured and, once a minute, each replica writes a line for each digital twin
// that used some (pipelinelog.CPUEvent, kept in observability.log_entries; the Organization overview shows them).
// A digital twin that took more than half of the replica's cores in the minute is also told in its pipeline logs.
//
// What is measured is the CPU of the OS thread that handles the message (CLOCK_THREAD_CPUTIME_ID), with the
// goroutine locked to it: what the node computes, its script and what it calls (fem, DuckDB queries…), not the
// time it waits (an LLM, an HTTP call, a timer). Not counted: the goroutines a node starts, the threads of C
// libraries (ONNX Runtime's) and the garbage collector's own workers.

// cpuReportEvery is how often the CPU is reported.
const cpuReportEvery = time.Minute

// cpuWarnShare is the share of the replica's cores over which a digital twin is warned.
const cpuWarnShare = 0.5

// cpuTopNodes is how many of its heaviest nodes the line of a digital twin names.
const cpuTopNodes = 3

type nodeCPU struct {
	node     *BaseNode
	seconds  float64
	messages int
}

type twinCPU struct {
	orgId, groupId, digitalTwinId string
	groupUid, digitalTwinUid      string
	seconds                       float64
	messages                      int
	nodes                         map[string]*nodeCPU
}

var cpuUsage = struct {
	mu    sync.Mutex
	twins map[string]*twinCPU
	start sync.Once
}{twins: map[string]*twinCPU{}}

// measured runs handle, the work of a message of n, and adds the CPU it took to n's digital twin.
func (n *BaseNode) measured(handle func() error) error {
	runtime.LockOSThread()
	before, ok := threadCPU()
	defer func() {
		if ok {
			if after, ok := threadCPU(); ok {
				n.addCPU(after - before)
			}
		}
		runtime.UnlockOSThread()
	}()
	return handle()
}

func (n *BaseNode) addCPU(seconds float64) {
	if n.Pipeline == nil || seconds < 0 {
		return
	}
	cpuUsage.start.Do(func() { go reportCPU() })
	id := n.GetDigitalTwinId()
	cpuUsage.mu.Lock()
	defer cpuUsage.mu.Unlock()
	t := cpuUsage.twins[id]
	if t == nil {
		t = &twinCPU{orgId: n.GetOrgId(), groupId: n.GetGroupId(), digitalTwinId: id, groupUid: groupUidOf(n.LogSubject),
			digitalTwinUid: n.GetDigitalTwinUid(), nodes: map[string]*nodeCPU{}}
		cpuUsage.twins[id] = t
	}
	t.seconds += seconds
	t.messages++
	c := t.nodes[n.NodeUid]
	if c == nil {
		c = &nodeCPU{node: n}
		t.nodes[n.NodeUid] = c
	}
	c.seconds += seconds
	c.messages++
}

// groupUidOf reads the group's uid from the log subject of a node, "dtmlog.Group_<uid>.Topic_<uid>".
func groupUidOf(subject string) string {
	for part := range strings.SplitSeq(subject, ".") {
		if uid, ok := strings.CutPrefix(part, "Group_"); ok {
			return uid
		}
	}
	return ""
}

// reportCPU writes, every cpuReportEvery, what each digital twin used since the last time.
func reportCPU() {
	last := time.Now()
	for now := range time.Tick(cpuReportEvery) {
		cpuUsage.mu.Lock()
		twins := cpuUsage.twins
		cpuUsage.twins = map[string]*twinCPU{}
		cpuUsage.mu.Unlock()
		for _, r := range cpuReports(twins, now.Sub(last).Seconds(), runtime.GOMAXPROCS(0)) {
			pipelinelog.KeepCPU(r.fields...)
			if r.warning != "" && r.heaviest != nil && r.heaviest.IsRunning() {
				r.heaviest.HandleWarn(r.warning)
			}
		}
		last = now
	}
}

type cpuReport struct {
	fields   []any
	warning  string
	heaviest *BaseNode
}

// cpuReports are the lines of the digital twins that used CPU in an interval of seconds, on cores cores.
func cpuReports(twins map[string]*twinCPU, seconds float64, cores int) []cpuReport {
	var out []cpuReport
	for _, t := range twins {
		if t.seconds <= 0 || seconds <= 0 || cores <= 0 {
			continue
		}
		nodes := make([]*nodeCPU, 0, len(t.nodes))
		for _, c := range t.nodes {
			nodes = append(nodes, c)
		}
		sort.Slice(nodes, func(i, j int) bool { return nodes[i].seconds > nodes[j].seconds })
		var top []map[string]any
		for _, c := range nodes[:min(cpuTopNodes, len(nodes))] {
			top = append(top, map[string]any{"uid": c.node.NodeUid, "name": c.node.Name, "type": c.node.Type,
				"cpuSeconds": round3(c.seconds), "messages": c.messages})
		}
		share := t.seconds / (seconds * float64(cores))
		r := cpuReport{fields: []any{
			"digitalTwinUid", t.digitalTwinUid, "digitalTwinId", t.digitalTwinId,
			"groupUid", t.groupUid, "groupId", t.groupId, "orgId", t.orgId,
			"cpuSeconds", round3(t.seconds), "seconds", round3(seconds), "cores", cores,
			"percent", math.Round(share*1000) / 10, "messages", t.messages, "nodes", top,
		}}
		if share > cpuWarnShare {
			h := nodes[0]
			r.heaviest = h.node
			r.warning = fmt.Sprintf("This digital twin used %.0f%% of the CPU of its pipelines replica in the last %s (%.1f s of CPU on %d cores, %d messages), "+
				"%.1f s of it in the node %q. The other digital twins of the replica wait while it works: make its nodes lighter "+
				"(keep what does not change between messages, ask fem.Solve only for the results read) or send them fewer messages.",
				share*100, roundedDuration(seconds), t.seconds, cores, t.messages, h.seconds, h.node.Name)
		}
		out = append(out, r)
	}
	return out
}

func round3(x float64) float64 { return math.Round(x*1000) / 1000 }

func roundedDuration(seconds float64) string {
	return (time.Duration(math.Round(seconds)) * time.Second).String()
}
