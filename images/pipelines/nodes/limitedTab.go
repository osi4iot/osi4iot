package nodes

import (
	"context"
	"fmt"
	"regexp"
	"time"

	"pipelines/common"
	"pipelines/utils"
)

// The limited tabs (docs/roles_por_carpetas.md §5.2): one saved by somebody whose role goes by folders of the asset graph.
// Its nodes run with the access of the platform, so that what they name (a subject, the state of an asset, the rows of the
// IoT DB) must be of the root asset of the digital twin. It is checked when it runs: a script may have made it.

const reachTimeout = 15 * time.Second

func limitedReach(ctx context.Context, fm common.Manager, p common.Pipeline) (*common.Reach, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	ctx, cancel := context.WithTimeout(ctx, reachTimeout)
	defer cancel()
	reach, err := fm.LimitedReach(ctx, p.GetGroupId(), p.GetAssetId(), p.GetDigitalTwinId())
	if err != nil {
		return nil, fmt.Errorf("this tab is limited to the asset of its digital twin, which could not be read: %w", err)
	}
	return reach, nil
}

// reach is what the tab of the node reaches: nil the whole group.
func (n *BaseNode) reach() (*common.Reach, error) {
	if data := n.tabData(); data == nil || !data.Limited {
		return nil, nil
	}
	return limitedReach(n.Ctx, n.Fm, n.Pipeline)
}

// genericSubjectProblem says why a node may not have a subject that somebody wrote: it is not of the group of its digital
// twin or, in a limited tab, of its asset
func genericSubjectProblem(fm common.Manager, p common.Pipeline, limited bool, subject string, publish bool) error {
	group := fm.GetGroup(p.GetGroupId())
	if group == nil {
		return fmt.Errorf("group with ID %s not found", p.GetGroupId())
	}
	if err := utils.GroupSubjectProblem(subject, group.GroupUID, group.IsAdminGroup, publish); err != nil || !limited {
		return err
	}
	reach, err := limitedReach(context.Background(), fm, p)
	if err != nil {
		return err
	}
	return utils.LimitedSubjectProblem(subject, p.GetDigitalTwinId(), reach)
}

// mayReply says whether the answer to a request goes where it asks (utils.ReplySubjectAllowed)
func (n *BaseNode) mayReply(subject string) bool {
	group := n.Fm.GetGroup(n.GetGroupId())
	if group == nil || !utils.ReplySubjectAllowed(subject, group.GroupUID) {
		return false
	}
	reach, err := n.reach()
	return err == nil && (reach == nil || utils.IsInbox(subject) || utils.LimitedSubjectProblem(subject, n.Pipeline.GetDigitalTwinId(), reach) == nil)
}

var topicUidAtEnd = regexp.MustCompile(`(?:^|[./])Topic_([A-Za-z0-9_-]+)$`)

// storeProblem says why the node may not store data with this topic (nil: it may)
func (n *BaseNode) storeProblem(topic string) error {
	reach, err := n.reach()
	if err != nil || reach == nil {
		return err
	}
	if m := topicUidAtEnd.FindStringSubmatch(topic); m == nil || !reach.Topic(m[1]) {
		return fmt.Errorf("the topic %q is not of the asset of this digital twin, and this tab is limited to it", topic)
	}
	return nil
}
