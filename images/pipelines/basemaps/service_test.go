package basemaps

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

type memory struct {
	sync.Mutex
	objects map[string][]byte
	// called before an archive is stored
	storing func()
}

func (m *memory) List(_ context.Context, prefix string) ([]string, error) {
	m.Lock()
	defer m.Unlock()
	var keys []string
	for k := range m.objects {
		if strings.HasPrefix(k, prefix) {
			keys = append(keys, k)
		}
	}
	return keys, nil
}
func (m *memory) Get(_ context.Context, key string) ([]byte, bool, error) {
	m.Lock()
	defer m.Unlock()
	data, ok := m.objects[key]
	return data, ok, nil
}
func (m *memory) Put(ctx context.Context, key string, data []byte) error {
	if ctx.Err() != nil {
		return ctx.Err()
	}
	m.Lock()
	defer m.Unlock()
	m.objects[key] = data
	return nil
}
func (m *memory) PutFile(ctx context.Context, key, path string) error {
	if m.storing != nil {
		m.storing()
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	return m.Put(ctx, key, data)
}
func (m *memory) Delete(_ context.Context, key string) error {
	m.Lock()
	defer m.Unlock()
	delete(m.objects, key)
	return nil
}

func (m *memory) job(t *testing.T, key string) Job {
	t.Helper()
	data, ok, _ := m.Get(context.Background(), key)
	if !ok {
		t.Fatalf("there is no %s", key)
	}
	var job Job
	if err := json.Unmarshal(data, &job); err != nil {
		t.Fatal(err)
	}
	return job
}

func service(t *testing.T) (*Service, *memory) {
	planet := filepath.Join(t.TempDir(), "planet.pmtiles")
	writeArchive(t, planet, 6, rootLimit-headerLength)
	store := &memory{objects: map[string][]byte{}}
	return &Service{
		Store: store, Owner: "a", Beat: 5 * time.Millisecond, Stale: time.Minute, Warnf: t.Logf,
		Lock:   func(context.Context, string) (func(), bool) { return func() {}, true },
		Source: func(context.Context) (string, error) { return planet, nil },
	}, store
}

const asked = Prefix + "account_01a2bdd7-619c-746b-930c-d118a36f06f7/plant"

func ask(store *memory, job Job) {
	if job.Name == "" {
		job.Name = "plant"
	}
	if job.Status == "" {
		job.Status = StatusQueued
	}
	if job.Bounds == [4]float64{} {
		job.Bounds = [4]float64{-1, 39, 12, 46}
	}
	job.MaxZoom = 5
	data, _ := json.Marshal(job)
	_ = store.Put(context.Background(), asked+".job", data)
}

func TestPendingMakesTheMap(t *testing.T) {
	s, store := service(t)
	ask(store, Job{ID: "1"})
	// what is not a job of an account is left alone
	other := Prefix + "old.job"
	_ = store.Put(context.Background(), other, []byte(`{"status":"queued"}`))
	s.Pending(context.Background())
	var record Record
	if err := json.Unmarshal(store.objects[asked+".json"], &record); err != nil {
		t.Fatal(err)
	}
	if record.Name != "plant" || record.TileType != "mvt" || record.MaxZoom != 5 || record.Bytes != int64(len(store.objects[asked+".pmtiles"])) {
		t.Fatalf("%+v", record)
	}
	if _, left := store.objects[asked+".job"]; left || len(store.objects) != 3 {
		t.Fatal("the job is still there")
	}
}

func TestPendingTellsWhatFailed(t *testing.T) {
	s, store := service(t)
	s.Source = func(context.Context) (string, error) { return "", fmt.Errorf("no Internet") }
	ask(store, Job{ID: "1"})
	s.Pending(context.Background())
	job := store.job(t, asked+".job")
	if job.Status != StatusFailed || !strings.Contains(job.Error, "no Internet") {
		t.Fatalf("%+v", job)
	}
	// and it is not tried again by itself
	s.Pending(context.Background())
	if now := store.job(t, asked+".job"); now.Attempts != 1 {
		t.Fatalf("%+v", now)
	}
}

func TestJobsOfOtherReplicas(t *testing.T) {
	s, store := service(t)
	ask(store, Job{ID: "1", Status: StatusRunning, Owner: "b", Beat: time.Now().UTC().Format(time.RFC3339)})
	s.Pending(context.Background())
	if store.job(t, asked+".job").Owner != "b" {
		t.Fatal("the job of a replica that works was taken")
	}
	ask(store, Job{ID: "1", Status: StatusRunning, Owner: "b", Beat: time.Now().Add(-time.Hour).UTC().Format(time.RFC3339), Attempts: 1})
	s.Pending(context.Background())
	if store.objects[asked+".json"] == nil {
		t.Fatal("the job of a replica that stopped was not taken")
	}
	ask(store, Job{ID: "2", Status: StatusRunning, Owner: "b", Attempts: maxAttempts})
	s.Pending(context.Background())
	if store.job(t, asked+".job").Status != StatusFailed {
		t.Fatal("a job that stops its replicas goes on for ever")
	}
}

func TestDeletedWhileItIsMade(t *testing.T) {
	s, store := service(t)
	ask(store, Job{ID: "1"})
	store.storing = func() { _ = store.Delete(context.Background(), asked+".job") }
	s.Pending(context.Background())
	if len(store.objects) != 0 {
		t.Fatalf("something was left: %d objects", len(store.objects))
	}
}

func TestReplicaStops(t *testing.T) {
	s, store := service(t)
	ask(store, Job{ID: "1"})
	ctx, stop := context.WithCancel(context.Background())
	store.storing = stop
	s.Pending(ctx)
	job := store.job(t, asked+".job")
	if job.Status != StatusQueued || job.Attempts != 0 || store.objects[asked+".json"] != nil {
		t.Fatalf("%+v", job)
	}
}

func TestExtractRefusesWhatDoesNotFit(t *testing.T) {
	s, _ := service(t)
	planet, _ := s.Source(context.Background())
	src, closeSrc, err := OpenSource(planet)
	if err != nil {
		t.Fatal(err)
	}
	defer closeSrc()
	if _, err := Extract(context.Background(), src, Bounds{-1, 39, 12, 46}, 5, 10, nil, nil); err == nil || !strings.Contains(err.Error(), "smaller") {
		t.Fatal(err)
	}
}

// The real builds of Protomaps, by hand: BASEMAPS_REAL=1 go test ./basemaps -run Real
func TestRealBuild(t *testing.T) {
	if os.Getenv("BASEMAPS_REAL") == "" {
		t.Skip("BASEMAPS_REAL is not set")
	}
	s, store := service(t)
	s.Source = nil
	ask(store, Job{ID: "1", Bounds: [4]float64{2.21, 41.40, 2.24, 41.42}})
	job := store.job(t, asked+".job")
	job.MaxZoom = 15
	data, _ := json.Marshal(job)
	_ = store.Put(context.Background(), asked+".job", data)
	s.Pending(context.Background())
	if store.objects[asked+".json"] == nil {
		t.Fatalf("%+v", store.job(t, asked+".job"))
	}
	t.Log(string(store.objects[asked+".json"]))
}
