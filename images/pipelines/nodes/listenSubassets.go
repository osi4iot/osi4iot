package nodes

import (
	"context"
	"fmt"
	"pipelines/common"
	"pipelines/logger"
	"pipelines/message"
	"slices"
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

const (
	subassetsRefresh       = 3 * time.Minute
	subassetsGraphDebounce = 2 * time.Second
)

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

	n.loadSubassets(ctx, log, l)
	ticker := time.NewTicker(subassetsRefresh)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			n.loadSubassets(ctx, log, l)
		case <-changed:
			// several changes in a row: one load
			select {
			case <-ctx.Done():
				return
			case <-time.After(subassetsGraphDebounce):
			}
			n.loadSubassets(ctx, log, l)
		}
	}
}

// loadSubassets asks for the subassets and subscribes to the subjects of
// their geolocation sensors (and leaves those no longer theirs)
func (n *ListenNode) loadSubassets(ctx context.Context, log *logger.Logger, l *subassetListener) {
	subassets, err := n.Fm.GetSubassets(ctx, n.Pipeline.GetGroupId(), n.Pipeline.GetAssetId())
	if err != nil {
		log.Warnf("ListenNode %s: the subassets could not be read: %v", n.NodeUid, err)
		return
	}
	wanted := subassetSubjects(subassets)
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
	log.Debugf("ListenNode %s: %d subassets, %d geolocation subjects", n.NodeUid, len(subassets), len(l.subs))
}

func (n *ListenNode) processSubassetMessage(msg *nats.Msg, log *logger.Logger, l *subassetListener) error {
	l.mu.Lock()
	of, ok := l.of[msg.Subject]
	l.mu.Unlock()
	if !ok {
		return nil // a subject just left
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
