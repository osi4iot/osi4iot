package nodes

import (
	"fmt"
	"sync"
	"time"

	"pipelines/common"
	"pipelines/logger"
)

// A message is dropped when the node at the end of a wire already has its buffer full of messages waiting: it gets
// them faster than it handles them. The pipeline's logs (dtmlog, those of the Viewer) are told at most once each
// dropWarningEvery for each wire, with how many were dropped since the last warning, so that the editor of the twin
// knows which node does not keep up; the server's log has each one.
const dropWarningEvery = time.Minute

type wireDropCount struct {
	mu sync.Mutex
	// when the pipeline's logs were told last (zero: never)
	warned time.Time
	count  int
}

// by wire: those of a pipeline loaded again are new wires (the old ones are only a few counters)
var wireDrops sync.Map

// dropWarning counts a message dropped on a wire: the text for the pipeline's logs when they are to be told (with the
// count since the last time), else "".
func dropWarning(wire *common.Wire, endName string, now time.Time) string {
	v, _ := wireDrops.LoadOrStore(wire, &wireDropCount{})
	d := v.(*wireDropCount)
	d.mu.Lock()
	defer d.mu.Unlock()
	d.count++
	if !d.warned.IsZero() && now.Sub(d.warned) < dropWarningEvery {
		return ""
	}
	count := d.count
	d.count, d.warned = 0, now
	return fmt.Sprintf("Messages to the node %q dropped: %d since the last warning. It gets them faster than it handles them "+
		"(at most %d wait): send fewer (a slower source, a filter or a delay before it), or make its work lighter.",
		endName, count, cap(wire.Channel))
}

// dropped is a message that the node could not send on a wire.
func (n *BaseNode) dropped(wire *common.Wire, outputIndex int, log *logger.Logger) {
	log.Warnf("Output channel full for node %s output %d, dropping message", n.NodeUid, outputIndex)
	name := wire.NodeEndUid
	if n.Pipeline != nil {
		if data := n.Pipeline.GetNodeData(wire.NodeEndUid); data != nil && data.Name != "" {
			name = data.Name
		}
	}
	if text := dropWarning(wire, name, time.Now()); text != "" {
		n.HandleWarn(text)
	}
}
