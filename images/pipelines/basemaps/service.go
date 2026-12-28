package basemaps

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"regexp"
	"strings"
	"sync/atomic"
	"time"
)

// The base maps are of the accounts, each one with its own (docs/mapas.md, §4):
//
//	org_data/maps/account_<id>/<name>.pmtiles   the tiles, read by the browsers by ranges
//	org_data/maps/account_<id>/<name>.json      what describes them, written last: the map is listed once it is whole
//	org_data/maps/account_<id>/<name>.job       a map asked for (admin_api, baseMapJobs.ts), until it is made: what is
//	                                            wanted, how it goes and, if it failed, why
//
// Any replica makes them, one at a time. Whoever takes a job says it in the job and keeps saying it: one whose replica
// stopped is taken by another. A job deleted (the administrator deleted the map) is left.
const (
	Prefix = "org_data/maps/"

	StatusQueued  = "queued"
	StatusRunning = "running"
	StatusFailed  = "failed"

	// one PutObject of AWS S3 takes at most 5 GB: with its directories
	maxMapBytes = 5<<30 - 64<<20
	maxAttempts = 3

	protomapsBuilds = "https://build-metadata.protomaps.dev/builds.json"
	protomapsBase   = "https://build.protomaps.com/"
)

// Job is a map asked for.
type Job struct {
	ID        string     `json:"id"`
	Name      string     `json:"name"`
	Bounds    [4]float64 `json:"bounds"` // west, south, east, north
	MaxZoom   int        `json:"maxZoom"`
	Status    string     `json:"status"`
	Requested string     `json:"requested"`
	// how it goes: "directories" (done of an unknown total), "tiles" (bytes) or "storing"
	Stage string `json:"stage,omitempty"`
	Done  uint64 `json:"done,omitempty"`
	Total uint64 `json:"total,omitempty"`
	Error string `json:"error,omitempty"`
	// who makes it and when it last said so
	Owner    string `json:"owner,omitempty"`
	Beat     string `json:"beat,omitempty"`
	Attempts int    `json:"attempts,omitempty"`
}

// Record is the <name>.json beside each archive.
type Record struct {
	Name string `json:"name"`
	Info
	Bytes   int64  `json:"bytes"`
	Source  string `json:"source"`
	Created string `json:"created"`
}

// Store is the bucket.
type Store interface {
	List(ctx context.Context, prefix string) ([]string, error)
	// found is false when there is no such object
	Get(ctx context.Context, key string) (data []byte, found bool, err error)
	Put(ctx context.Context, key string, data []byte) error
	PutFile(ctx context.Context, key, path string) error
	Delete(ctx context.Context, key string) error
}

// Service makes the maps asked for.
type Service struct {
	Store Store
	// Owner names the replica
	Owner string
	// Lock keeps the other replicas out while a job is taken; ok is false when one of them has it
	Lock func(ctx context.Context, key string) (release func(), ok bool)
	// Source is where the maps are cut from; nil: the newest daily build of Protomaps
	Source func(ctx context.Context) (string, error)
	Warnf  func(format string, args ...any)
	// Beat is how often a job says how it goes; one that said nothing in Stale is of a replica that stopped
	Beat, Stale time.Duration
}

var jobKey = regexp.MustCompile(`^org_data/maps/account_[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/([a-z0-9][a-z0-9_-]{0,39})\.job$`)

var errRemoved = errors.New("the map was deleted while it was made")

// Pending makes the maps that wait, one after another.
func (s *Service) Pending(ctx context.Context) {
	keys, err := s.Store.List(ctx, Prefix)
	if err != nil {
		if ctx.Err() == nil {
			s.Warnf("The base maps asked for could not be listed: %v", err)
		}
		return
	}
	for _, key := range keys {
		if ctx.Err() != nil {
			return
		}
		if !jobKey.MatchString(key) {
			continue
		}
		job, ok := s.take(ctx, key)
		if !ok {
			continue
		}
		if err := s.make(ctx, key, job); err != nil {
			s.Warnf("Base map %s: %v", strings.TrimSuffix(strings.TrimPrefix(key, Prefix), ".job"), err)
		}
	}
}

func (s *Service) read(ctx context.Context, key string) (*Job, error) {
	data, found, err := s.Store.Get(ctx, key)
	if err != nil || !found {
		return nil, err
	}
	var job Job
	if err := json.Unmarshal(data, &job); err != nil {
		return nil, fmt.Errorf("the job is not read: %w", err)
	}
	return &job, nil
}

func (s *Service) write(ctx context.Context, key string, job Job) error {
	job.Beat = time.Now().UTC().Format(time.RFC3339)
	data, _ := json.Marshal(job)
	return s.Store.Put(ctx, key, data)
}

// take makes a job this replica's, if it waits.
func (s *Service) take(ctx context.Context, key string) (Job, bool) {
	release, ok := s.Lock(ctx, key)
	if !ok {
		return Job{}, false
	}
	defer release()
	job, err := s.read(ctx, key)
	if err != nil || job == nil {
		return Job{}, false
	}
	if job.Status == StatusRunning {
		if beat, err := time.Parse(time.RFC3339, job.Beat); err == nil && time.Since(beat) < s.Stale {
			return Job{}, false
		}
	} else if job.Status != StatusQueued {
		return Job{}, false
	}
	job.Attempts++
	if job.Attempts > maxAttempts {
		job.Status, job.Error = StatusFailed, "It was interrupted several times. A smaller box may do."
		_ = s.write(ctx, key, *job)
		return Job{}, false
	}
	job.Status, job.Owner, job.Stage, job.Done, job.Total, job.Error = StatusRunning, s.Owner, "directories", 0, 0, ""
	if err := s.write(ctx, key, *job); err != nil {
		return Job{}, false
	}
	return *job, true
}

// still says whether the job is there and is this one.
func (s *Service) still(ctx context.Context, key string, job Job) (bool, error) {
	now, err := s.read(ctx, key)
	if err != nil {
		return false, err
	}
	return now != nil && now.ID == job.ID && now.Owner == job.Owner, nil
}

func (s *Service) make(parent context.Context, key string, job Job) error {
	ctx, cancel := context.WithCancelCause(parent)
	defer cancel(nil)
	type state struct {
		stage       string
		done, total uint64
	}
	var now atomic.Value
	now.Store(state{stage: "directories"})
	beating := make(chan struct{})
	go func() {
		defer close(beating)
		ticker := time.NewTicker(s.Beat)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
			}
			if ok, err := s.still(ctx, key, job); err != nil {
				continue // (the bucket does not answer now)
			} else if !ok {
				cancel(errRemoved)
				return
			}
			at := now.Load().(state)
			told := job
			told.Stage, told.Done, told.Total = at.stage, at.done, at.total
			_ = s.write(ctx, key, told)
		}
	}()
	err := s.build(ctx, key, job, func(stage string, done, total uint64) { now.Store(state{stage, done, total}) })
	removed := errors.Is(context.Cause(ctx), errRemoved)
	cancel(nil)
	<-beating

	// what follows is done also when the replica stops
	end, stop := context.WithTimeout(context.WithoutCancel(parent), 10*time.Second)
	defer stop()
	if removed || errors.Is(err, errRemoved) {
		return errRemoved
	}
	if err == nil {
		return s.Store.Delete(end, key)
	}
	if ok, readErr := s.still(end, key, job); readErr != nil || !ok {
		return err
	}
	if parent.Err() != nil { // another replica, or this one when it starts again
		job.Status, job.Owner, job.Attempts = StatusQueued, "", job.Attempts-1
	} else {
		job.Status, job.Error = StatusFailed, err.Error()
	}
	_ = s.write(end, key, job)
	return err
}

func (s *Service) build(ctx context.Context, key string, job Job, progress Progress) error {
	base := strings.TrimSuffix(key, ".job")
	if base[strings.LastIndex(base, "/")+1:] != job.Name || job.MaxZoom < 0 || job.MaxZoom > 18 {
		return errors.New("what was asked for is not valid")
	}
	source := s.Source
	if source == nil {
		source = newestProtomapsBuild
	}
	location, err := source(ctx)
	if err != nil {
		return fmt.Errorf("the newest map of the world was not found: %w", err)
	}
	src, closeSrc, err := OpenSource(location)
	if err != nil {
		return err
	}
	defer closeSrc()
	tmp, err := os.CreateTemp("", "osi4iot-map-*.pmtiles")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	defer tmp.Close()
	box := Bounds{MinLon: job.Bounds[0], MinLat: job.Bounds[1], MaxLon: job.Bounds[2], MaxLat: job.Bounds[3]}
	info, err := Extract(ctx, src, box, uint8(job.MaxZoom), maxMapBytes, tmp, progress)
	if err != nil {
		return err
	}
	if info.TileType != "mvt" {
		return fmt.Errorf("its tiles are of type %s: the Map panel draws vector tiles (mvt)", info.TileType)
	}
	stat, err := tmp.Stat()
	if err != nil {
		return err
	}
	size := uint64(stat.Size())
	progress("storing", size, size)
	if err := s.Store.PutFile(ctx, base+".pmtiles", tmp.Name()); err != nil {
		return fmt.Errorf("it could not be stored: %w", err)
	}
	record, _ := json.MarshalIndent(Record{
		Name: job.Name, Info: info, Bytes: stat.Size(), Source: location, Created: time.Now().UTC().Format(time.RFC3339),
	}, "", "  ")
	// deleted while it was stored: what was just written goes too
	if ok, err := s.still(ctx, key, job); err != nil {
		return err
	} else if !ok {
		if now, err := s.read(ctx, key); err == nil && now == nil {
			_ = s.Store.Delete(ctx, base+".pmtiles")
		}
		return errRemoved
	}
	if err := s.Store.Put(ctx, base+".json", record); err != nil {
		return fmt.Errorf("it could not be stored: %w", err)
	}
	return nil
}

// newestProtomapsBuild is the address of the newest daily build of the planet (OpenStreetMap).
func newestProtomapsBuild(ctx context.Context) (string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, protomapsBuilds, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("User-Agent", userAgent)
	resp, err := (&http.Client{Timeout: time.Minute}).Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("%s: %s", protomapsBuilds, resp.Status)
	}
	var builds []struct {
		Key string `json:"key"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 16<<20)).Decode(&builds); err != nil {
		return "", fmt.Errorf("%s: %w", protomapsBuilds, err)
	}
	newest := ""
	for _, b := range builds {
		if strings.HasSuffix(b.Key, ".pmtiles") && b.Key > newest {
			newest = b.Key
		}
	}
	if newest == "" {
		return "", fmt.Errorf("%s lists no build", protomapsBuilds)
	}
	return protomapsBase + newest, nil
}
