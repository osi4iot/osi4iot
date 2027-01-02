package utils

import (
	"fmt"
	"slices"
	"strings"

	"pipelines/common"
)

// The topics that the members of a group may publish to (auth_callout, topicTypeArray), without those that are only for
// their nodes: inject, approval and action
var publishTopicTypes = []string{"dev2pdb", "dev2pdb_wt", "dev2pdb_ma", "sim2dtm", "dtm2sim", "dtm2pdb", "dev2dtm", "dtm2dev", "dev2sim",
	"sim2llm", "llm2sim", "dtmlog", "sim2state", "state2sim"}

// and those that they may only follow
var listenTopicTypes = append([]string{"inject", "approval", "action", "assetstate", "femjob"}, publishTopicTypes...)

// GroupSubjectProblem says why a pipeline may not listen or publish to a subject that somebody wrote (Generic nats, Generic
// mqtt), nil when it may: pipelines has access to all of NATS, and a pipeline only to what is of its group. Those are
// <type>.Group_<uid>.<topic> and, for what its pipelines want to tell each other, test.Group_<uid>[.…]; the wildcards, only to
// listen and only after the group. The group of the administration of the platform has those of system too.
//
// admin_api says the same when a pipeline is saved (digitalTwin/pipelineSubjects.ts): docs/pipeline_subjects.json.
func GroupSubjectProblem(subject, groupUid string, adminGroup, publish bool) error {
	tokens := strings.Split(subject, ".")
	wildcard := func(token string) bool { return token == "*" || token == ">" }
	for i, token := range tokens {
		if token == "" || strings.ContainsAny(token, " \t\r\n") || token == ">" && i != len(tokens)-1 {
			return fmt.Errorf("%q is not a valid subject", subject)
		}
		if publish && wildcard(token) {
			return fmt.Errorf("%q has wildcards, and it is to publish", subject)
		}
	}
	if adminGroup && tokens[0] == "system" && len(tokens) > 1 {
		return nil
	}
	if groupUid != "" && len(tokens) > 1 && tokens[1] == "Group_"+groupUid {
		types := listenTopicTypes
		if publish {
			types = publishTopicTypes
		}
		switch {
		case tokens[0] == "test", !publish && tokens[0] == "femjob" && len(tokens) == 4, !publish && tokens[0] == "assetgraph" && len(tokens) == 2, len(tokens) == 3 && slices.Contains(types, tokens[0]):
			return nil
		}
	}
	return fmt.Errorf("%q is not a subject of this group: it must be <type>.Group_%s.Topic_<uid> or test.Group_%s", subject, groupUid, groupUid)
}

// LimitedSubjectProblem says why a tab limited to the asset of its digital twin may not have a subject of its group, nil when
// it may: only the topics of that asset and of what it contains, their states, the calculations of the digital twin and
// test.Group_<uid>.Asset_<its asset>[.…], without wildcards before them.
func LimitedSubjectProblem(subject, digitalTwinId string, reach *common.Reach) error {
	if reach == nil {
		return nil
	}
	tokens := strings.Split(subject, ".")
	if len(tokens) >= 3 {
		kind, what := tokens[0], tokens[2]
		name, uid, _ := strings.Cut(what, "_")
		switch {
		case kind == "test" && name == "Asset" && uid == reach.RootAssetUid && uid != "",
			kind == "assetstate" && name == "Asset" && reach.Asset(uid),
			kind == "femjob" && name == "Twin" && uid == digitalTwinId && uid != "",
			kind != "test" && name == "Topic" && reach.Topic(uid):
			return nil
		}
	}
	return fmt.Errorf("%q is not of the asset of this digital twin, and this tab is limited to it: somebody with access to part of the group saved it. Its own free subjects are test.Group_<uid>.Asset_%s", subject, reach.RootAssetUid)
}

func IsInbox(subject string) bool { return strings.HasPrefix(subject, "_INBOX") }

// ReplySubjectAllowed says whether the answer to a request goes where it asks: to an inbox, or to a subject of the group. Who asks writes it.
func ReplySubjectAllowed(subject, groupUid string) bool {
	return IsInbox(subject) || GroupSubjectProblem(subject, groupUid, false, true) == nil
}
