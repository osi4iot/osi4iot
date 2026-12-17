package main

import (
	"context"
	"encoding/json"
	"regexp"
	"time"

	"github.com/nats-io/nats.go/jetstream"
)

// The replicas announce themselves in the KV FEM_RUNNERS (docs/fem_runner.md, 6.6): a key <pool>.<replica> that says
// whether the replica is calculating a job and since when, written when that changes and every heartbeat, and gone a
// while after the replica stops (the TTL of the store). admin_api counts them to know how many replicas an exclusive pool
// has (the limits of its organizations and groups); system_manager will use them to scale the pools.
const runnersKV = "FEM_RUNNERS"

// Announcement is the value of a replica's key.
type Announcement struct {
	Pool       string    `json:"pool"`
	Replica    string    `json:"replica"`
	Busy       bool      `json:"busy"`
	JobId      string    `json:"jobId,omitempty"`
	Since      time.Time `json:"since"`
	MaxSeconds int       `json:"maxSeconds"`
}

var notKeySafe = regexp.MustCompile(`[^A-Za-z0-9_-]`)

// announceKey is the replica's key: the pool, a dot, and the replica without the characters a key cannot have.
func (c *Config) announceKey() string {
	return c.poolLabel() + "." + notKeySafe.ReplaceAllString(c.Replica, "_")
}

// setCurrent records the job being calculated ("" when none) and asks for an announcement.
func (r *Runner) setCurrent(jobId string, cancel context.CancelCauseFunc) {
	r.mu.Lock()
	r.current, r.cancel, r.since = jobId, cancel, time.Now().UTC()
	r.mu.Unlock()
	select {
	case r.changed <- struct{}{}:
	default:
	}
}

func (r *Runner) announcement() Announcement {
	r.mu.Lock()
	defer r.mu.Unlock()
	return Announcement{Pool: r.cfg.poolLabel(), Replica: r.cfg.Replica, Busy: r.current != "", JobId: r.current,
		Since: r.since, MaxSeconds: r.cfg.MaxSeconds}
}

// announce keeps the replica's key until ctx ends, then removes it. Without the store the replica works as well: the
// announcements only inform.
func (r *Runner) announce(ctx context.Context) {
	kv, err := r.js.CreateOrUpdateKeyValue(ctx, jetstream.KeyValueConfig{
		Bucket:      runnersKV,
		Description: "The replicas of fem_runner, busy or free (docs/fem_runner.md)",
		History:     1,
		TTL:         3 * r.cfg.Timing.Heartbeat,
		Storage:     jetstream.MemoryStorage,
		Replicas:    r.cfg.NumStreamReplicas,
	})
	if err != nil {
		r.log.Warn("The replica is not announced", "store", runnersKV, "error", err)
		return
	}
	key := r.cfg.announceKey()
	put := func() {
		data, _ := json.Marshal(r.announcement())
		pctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if _, err := kv.Put(pctx, key, data); err != nil && ctx.Err() == nil {
			r.log.Warn("The replica could not be announced", "error", err)
		}
	}
	tick := time.NewTicker(r.cfg.Timing.Heartbeat)
	defer tick.Stop()
	put()
	for {
		select {
		case <-ctx.Done():
			dctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
			_ = kv.Delete(dctx, key)
			cancel()
			return
		case <-tick.C:
			put()
		case <-r.changed:
			put()
		}
	}
}
