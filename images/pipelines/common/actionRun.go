package common

import "sync"

// ActionRun is an action launched in a pipeline (docs/pestanas_pipeline.md §6), while something of it is under way in this
// replica: the messages of its flow carry it, and each one that waits on a wire or is being handled counts. When none is
// left, idle is called, once: what the flow left for later (a job of fem_runner) is in the KV, not here.
type ActionRun struct {
	Id      string
	NodeUid string // of its Action node

	mu      sync.Mutex
	pending int
	failure string
	idle    func(failure string)
}

// NewActionRun has one thing under way: that of who makes it, who must Release it.
func NewActionRun(id, nodeUid string, idle func(failure string)) *ActionRun {
	return &ActionRun{Id: id, NodeUid: nodeUid, pending: 1, idle: idle}
}

// Hold counts something under way. A nil run counts nothing: most messages are of no action.
func (r *ActionRun) Hold() {
	if r == nil {
		return
	}
	r.mu.Lock()
	r.pending++
	r.mu.Unlock()
}

// Release is the end of something counted with Hold.
func (r *ActionRun) Release() {
	if r == nil {
		return
	}
	r.mu.Lock()
	r.pending--
	ended, failure := r.pending == 0, r.failure
	r.mu.Unlock()
	if ended {
		r.idle(failure)
	}
}

// Fail says that something of the action went wrong: the first text is kept.
func (r *ActionRun) Fail(text string) {
	if r == nil || text == "" {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.failure == "" {
		r.failure = text
	}
}
