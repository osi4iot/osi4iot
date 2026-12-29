package llmusage

// The monthly token limits (README, "Monthly token limits"): that of an
// organization, set by the administrator of its account, and that of each
// group, set by the administrator of its organization. One that reaches it is
// blocked until the month ends: its nodes do not call the LLM provider (AI
// agents, translations, transcriptions, voices). admin_api says which groups
// are blocked in the answer to each batch of usage (those of the batch)
// and when asked for all of them (SetBlocked, every minute), so that a
// blocked one, which consumes nothing any more, is unblocked when the month
// changes or its limit is raised.

import (
	"sync"
)

// GroupStatus is admin_api's answer for each group with a limit of a batch.
type GroupStatus struct {
	GroupID           string `json:"groupId"`
	OrgID             string `json:"orgId"`
	Month             string `json:"month"`
	MonthTokens       int64  `json:"monthTokens"`
	MonthlyTokenLimit int64  `json:"monthlyTokenLimit"`
	WarningPercent    int    `json:"warningPercent"`
	Blocked           bool   `json:"blocked"`
	// "warning" or "limit" when this batch crossed a threshold not notified yet this month
	Notify string `json:"notify"`
}

// GroupNotifier tells the users of a group that a threshold of its limit was crossed: logSubjects are the
// pipeline logs of the nodes whose usage is in the batch.
type GroupNotifier func(status GroupStatus, logSubjects []string)

var (
	groupsMu      sync.RWMutex
	blockedOrgs   = map[string]bool{}
	blockedGroups = map[string]bool{}
	groupNotifier GroupNotifier
)

// OnGroupThreshold sets who tells the users that a group crossed a threshold.
func OnGroupThreshold(notify GroupNotifier) {
	groupsMu.Lock()
	defer groupsMu.Unlock()
	groupNotifier = notify
}

// GroupBlocked says whether a group reached its monthly token limit.
func GroupBlocked(groupID string) bool {
	groupsMu.RLock()
	defer groupsMu.RUnlock()
	return blockedGroups[groupID]
}

// OrgBlocked says whether an organization reached its monthly token limit, which stops all its groups.
func OrgBlocked(orgID string) bool {
	groupsMu.RLock()
	defer groupsMu.RUnlock()
	return blockedOrgs[orgID]
}

// SetBlocked replaces the blocked organizations and groups (all of them, as admin_api says).
func SetBlocked(orgIDs, groupIDs []string) {
	set := func(ids []string) map[string]bool {
		next := make(map[string]bool, len(ids))
		for _, id := range ids {
			next[id] = true
		}
		return next
	}
	groupsMu.Lock()
	defer groupsMu.Unlock()
	blockedOrgs, blockedGroups = set(orgIDs), set(groupIDs)
}

// UpdateOrgs takes admin_api's answer for the organizations of a batch.
func UpdateOrgs(statuses []OrgStatus) {
	groupsMu.Lock()
	defer groupsMu.Unlock()
	for _, s := range statuses {
		if s.Blocked {
			blockedOrgs[s.OrgID] = true
		} else {
			delete(blockedOrgs, s.OrgID)
		}
	}
}

// UpdateGroups takes admin_api's answer for the groups of a batch of records: who is blocked now, and the
// thresholds crossed (told in the pipeline logs of the nodes of the batch of each group).
func UpdateGroups(statuses []GroupStatus, records []Record) {
	groupsMu.Lock()
	for _, s := range statuses {
		if s.Blocked {
			blockedGroups[s.GroupID] = true
		} else {
			delete(blockedGroups, s.GroupID)
		}
	}
	notify := groupNotifier
	groupsMu.Unlock()
	if notify == nil {
		return
	}
	for _, s := range statuses {
		if s.Notify == "" {
			continue
		}
		seen := map[string]bool{}
		var subjects []string
		for _, r := range records {
			if r.GroupID == s.GroupID && r.logSubject != "" && !seen[r.logSubject] {
				seen[r.logSubject] = true
				subjects = append(subjects, r.logSubject)
			}
		}
		notify(s, subjects)
	}
}
