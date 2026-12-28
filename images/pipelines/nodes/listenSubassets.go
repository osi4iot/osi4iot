package nodes

import (
	"context"
	"fmt"
	"math/rand/v2"
	"pipelines/common"
	"pipelines/logger"
	"pipelines/message"
	"pipelines/utils"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/nats-io/nats.go"
)

// The Listen node with "Geolocation of subassets" (docs/grafo_assets.md):
// it listens to the geolocation sensors of all the subassets of its digital
// twin's asset (a fleet of trucks, taxis or planes under the asset of its
// parking, company or airport) and gives each message with the subasset it
// is of: assetUid, assetDescription and path (its folders, from the top).
// The subassets are asked to admin_api when it starts, when the graph of the
// group changes (common.AssetGraphSubject) and every few minutes (a sensor
// added to a subasset).

const listenToSubassetsGeolocation = "Geolocation of subassets"

// The topic reference of the Listen node that listens to all the dev2pdb
// topics of the subassets, as "all_dev2pdb" does with those of the asset. Their
// messages go on as they came: their topic says whose they are. It is a
// reference of its own: with "all_dev2pdb" the position of a subasset would be
// taken for that of its root asset.
const allDev2pdbOfSubassets = "all_dev2pdb_subassets"

const (
	subassetsRefresh = 3 * time.Minute
	// their topics are announced with the graph: only in case something was missed
	subassetsDataRefresh   = 10 * time.Minute
	subassetsGraphDebounce = 2 * time.Second
	// after a change (the topic just made may still be on its way in the admin
	// messages) or a failure, once more
	subassetsAgain = 15 * time.Second
)

// dev2pdbSubjects: the subject of each dev2pdb topic of the subassets
func dev2pdbSubjects(subassets []common.Subasset, topicsOf func(assetId string) map[string]*common.Topic) map[string]subassetOfSubject {
	out := map[string]subassetOfSubject{}
	for _, s := range subassets {
		for _, topic := range topicsOf(s.AssetId) {
			if topic == nil || !strings.HasPrefix(topic.TopicType, "dev2pdb") {
				continue
			}
			subject := utils.TopicToNatsSubject(topic.TopicType, topic.GroupUid, topic.TopicUid)
			out[subject] = subassetOfSubject{AssetUid: s.AssetUid, Description: s.Description, Path: slices.Clone(s.Path)}
		}
	}
	return out
}

// subassetOfSubject is what a message of a subject says of its subasset
type subassetOfSubject struct {
	AssetUid    string
	Description string
	Path        []string
}

// subassetSubjects: the subject of each geolocation sensor of the subassets
func subassetSubjects(subassets []common.Subasset) map[string]subassetOfSubject {
	out := map[string]subassetOfSubject{}
	for _, s := range subassets {
		for _, subject := range s.NatsSubjects {
			if subject == "" {
				continue
			}
			out[subject] = subassetOfSubject{AssetUid: s.AssetUid, Description: s.Description, Path: slices.Clone(s.Path)}
		}
	}
	return out
}

// withSubasset adds to a payload the subasset it is of
func withSubasset(payload map[string]any, of subassetOfSubject) map[string]any {
	if payload == nil {
		payload = map[string]any{}
	}
	path := make([]any, len(of.Path))
	for i, p := range of.Path {
		path[i] = p
	}
	payload["assetUid"] = of.AssetUid
	payload["assetDescription"] = of.Description
	payload["path"] = path
	return payload
}

type subassetListener struct {
	mu       sync.Mutex
	of       map[string]subassetOfSubject
	subs     map[string]*nats.Subscription
	lastLoad time.Time
}

func (n *ListenNode) runSubassets(ctx context.Context, log *logger.Logger) {
	defer n.wg.Done()
	defer n.SetStatus(common.NodeStatusStopped)
	l := &subassetListener{of: map[string]subassetOfSubject{}, subs: map[string]*nats.Subscription{}}
	defer func() {
		l.mu.Lock()
		for _, sub := range l.subs {
			_ = sub.Unsubscribe()
		}
		l.mu.Unlock()
	}()

	changed := make(chan struct{}, 1)
	if group := n.Fm.GetGroup(n.Pipeline.GetGroupId()); group != nil && group.GroupUID != "" {
		sub, err := n.Fm.NatsSubscribe(common.AssetGraphSubject(group.GroupUID), func(*nats.Msg) {
			select {
			case changed <- struct{}{}:
			default:
			}
		})
		if err != nil {
			log.Warnf("ListenNode %s: the changes of the asset graph are not followed: %v", n.NodeUid, err)
		} else {
			defer func() { _ = sub.Unsubscribe() }()
		}
	}

	refresh := subassetsRefresh
	if n.subassetsData {
		refresh = subassetsDataRefresh
	}
	// (the pipelines of a platform start together: not all of them ask at once)
	ticker := time.NewTicker(refresh + rand.N(refresh/5))
	defer ticker.Stop()
	again := time.NewTimer(subassetsAgain)
	defer again.Stop()
	if n.loadSubassets(ctx, log, l) {
		again.Stop()
	}
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if !n.loadSubassets(ctx, log, l) {
				again.Reset(subassetsAgain)
			}
		case <-again.C:
			if !n.loadSubassets(ctx, log, l) {
				again.Reset(subassetsAgain)
			}
		case <-changed:
			// several changes in a row: one load
			select {
			case <-ctx.Done():
				return
			case <-time.After(subassetsGraphDebounce + rand.N(subassetsGraphDebounce/2)):
			}
			n.loadSubassets(ctx, log, l)
			again.Reset(subassetsAgain)
		}
	}
}

// loadSubassets asks for the subassets and subscribes to the subjects of
// their geolocation sensors, or of all their dev2pdb topics (and leaves those
// no longer theirs). It says whether they could be read.
func (n *ListenNode) loadSubassets(ctx context.Context, log *logger.Logger, l *subassetListener) bool {
	subassets, err := n.Fm.GetSubassets(ctx, n.Pipeline.GetGroupId(), n.Pipeline.GetAssetId())
	if err != nil {
		log.Warnf("ListenNode %s: the subassets could not be read: %v", n.NodeUid, err)
		return false
	}
	wanted := subassetSubjects(subassets)
	if n.subassetsData {
		wanted = dev2pdbSubjects(subassets, n.Fm.GetTopicsByAssetId)
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	l.of = wanted
	l.lastLoad = time.Now()
	for subject, sub := range l.subs {
		if _, ok := wanted[subject]; !ok {
			_ = sub.Unsubscribe()
			delete(l.subs, subject)
		}
	}
	queue := fmt.Sprintf("node_%s", n.NodeUid)
	for subject := range wanted {
		if _, ok := l.subs[subject]; ok {
			continue
		}
		sub, err := n.Fm.NatsQueueSubscribe(subject, queue, func(msg *nats.Msg) {
			if err := func() (err error) {
				defer common.Recovered(&err, log, "node "+n.Type+" "+n.NodeUid)
				return n.processSubassetMessage(msg, log, l)
			}(); err != nil {
				n.HandleError(err)
			}
		})
		if err != nil {
			log.Errorf("ListenNode %s: failed to subscribe to %s: %v", n.NodeUid, subject, err)
			continue
		}
		l.subs[subject] = sub
	}
	log.Debugf("ListenNode %s: %d subassets, %d subjects", n.NodeUid, len(subassets), len(l.subs))
	return true
}

func (n *ListenNode) processSubassetMessage(msg *nats.Msg, log *logger.Logger, l *subassetListener) error {
	l.mu.Lock()
	of, ok := l.of[msg.Subject]
	l.mu.Unlock()
	if !ok {
		return nil // a subject just left
	}
	if n.subassetsData {
		return n.processNatsMessage(msg, log)
	}
	outMsg, err := n.buildMessageFromNats(msg, "application/json", "object")
	if err != nil {
		return fmt.Errorf("failed to build message for node %s: %w", n.NodeUid, err)
	}
	if m, ok := outMsg.(*message.Message); ok {
		m.Payload = withSubasset(m.Payload, of)
	}
	addMissingTimestamp(outMsg, messageTimestamp(msg.Header, time.Now()))
	n.sendToOutputs(outMsg, log)
	return nil
}
