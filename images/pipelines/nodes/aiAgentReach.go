package nodes

import (
	"context"
	"sync/atomic"

	"pipelines/common"
)

// agentReach says what of its group an agent reaches at each moment (docs/roles_por_carpetas.md): what the person that it
// is answering sees, and only the asset of its digital twin in a limited tab.
type agentReach struct {
	fm      common.Manager
	p       common.Pipeline
	limited bool
	node    atomic.Pointer[AiAgentNode] // nil while it is made
}

func (r *agentReach) now(ctx context.Context) (*common.Reach, error) {
	var reach *common.Reach
	if r.limited {
		var err error
		if reach, err = limitedReach(ctx, r.fm, r.p); err != nil {
			return nil, err
		}
	}
	n := r.node.Load()
	if n == nil {
		return reach, nil
	}
	// (a Telegram chat of the group and the flows of the pipeline itself are of no person)
	if _, sender := n.currentPromptUser(); sender.IsPlatformUser() {
		person, err := r.fm.PersonReach(ctx, r.p.GetGroupId(), sender.User)
		if err != nil {
			return nil, err
		}
		reach = reach.And(person)
	}
	return reach, nil
}
