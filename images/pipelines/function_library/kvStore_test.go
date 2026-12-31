package function_library

import (
	"context"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/dop251/goja"
	"github.com/nats-io/nats.go"
	"github.com/nats-io/nats.go/jetstream"

	"pipelines/common"
	"pipelines/logger"
	nats_pkg "pipelines/nats"
)

// memoryKV is a bucket in memory, with what KVStore uses.
type memoryKV struct {
	jetstream.KeyValue
	values map[string][]byte
}

type memoryEntry struct {
	jetstream.KeyValueEntry
	value []byte
}

func (e memoryEntry) Value() []byte  { return e.value }
func (memoryEntry) Revision() uint64 { return 1 }
func (memoryEntry) Created() time.Time { return time.Now() }

type memoryKeys chan string

func (k memoryKeys) Keys() <-chan string { return k }
func (memoryKeys) Stop() error           { return nil }

func (m memoryKV) Get(_ context.Context, key string) (jetstream.KeyValueEntry, error) {
	v, ok := m.values[key]
	if !ok {
		return nil, jetstream.ErrKeyNotFound
	}
	return memoryEntry{value: v}, nil
}

func (m memoryKV) Put(_ context.Context, key string, v []byte) (uint64, error) {
	m.values[key] = v
	return 1, nil
}

func (m memoryKV) Create(ctx context.Context, key string, v []byte, _ ...jetstream.KVCreateOpt) (uint64, error) {
	return m.Put(ctx, key, v)
}

func (m memoryKV) Update(ctx context.Context, key string, v []byte, _ uint64) (uint64, error) {
	return m.Put(ctx, key, v)
}

func (m memoryKV) Delete(_ context.Context, key string, _ ...jetstream.KVDeleteOpt) error {
	delete(m.values, key)
	return nil
}

func (m memoryKV) ListKeys(context.Context, ...jetstream.WatchOpt) (jetstream.KeyLister, error) {
	keys := make(memoryKeys, len(m.values))
	for k := range m.values {
		keys <- k
	}
	close(keys)
	return keys, nil
}

type kvNode struct{ common.Node }

func (kvNode) GetOrgHash() string              { return "o" }
func (kvNode) GetDigitalTwinUid() string       { return "t" }
func (kvNode) GetDigitalTwinId() string        { return "7" }
func (kvNode) GetUid() string                  { return "n" }
func (kvNode) GetNodeContext() context.Context { return context.Background() }

type kvManager struct {
	libraryManager
	store *nats_pkg.KVStore
}

func (m kvManager) GetDigitalTwinKvStore(id string) *nats_pkg.KVStore {
	if id != "7" {
		return nil
	}
	return m.store
}

// What the nodes and the service keep in the same bucket.
var othersKeys = []string{
	"org_o.dt_t.femslide.slide-1", "org_o.dt_t.kvstore.alarmsummary_n", "org_o.dt_t.kvstore.assetalarms", "org_o.dt_t.kvstore.batch_n",
	"org_o.dt_t.kvstore.chat_charts.ana.c1", "org_o.dt_t.kvstore.chat_messages.ana", "org_o.dt_t.kvstore.pipeline_initialized",
	"org_o.dt_t.kvstore.rainflow_n.key", "org_o.dt_t.scripts.x", "org_o.dt_t.trigger_n", "org_o.dt_t2.script.x",
}

func TestKvStoreOfScripts(t *testing.T) {
	t.Run("memory", func(t *testing.T) { testKvStoreOfScripts(t, memoryKV{values: map[string][]byte{}}) })
	// on a real server, as TestLeaderKeyValueStoreInMemory
	t.Run("nats", func(t *testing.T) {
		url := os.Getenv("NATS_TEST_URL")
		if url == "" {
			t.Skip("NATS_TEST_URL not set")
		}
		nc, err := nats.Connect(url)
		if err != nil {
			t.Fatal(err)
		}
		defer nc.Close()
		js, err := jetstream.New(nc)
		if err != nil {
			t.Fatal(err)
		}
		const bucket = "test_script_kvstore"
		kv, err := js.CreateOrUpdateKeyValue(context.Background(), jetstream.KeyValueConfig{Bucket: bucket})
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = js.DeleteKeyValue(context.Background(), bucket) }()
		testKvStoreOfScripts(t, kv)
	})
}

func testKvStoreOfScripts(t *testing.T, kv jetstream.KeyValue) {
	ctx := context.Background()
	log := logger.NewLogger()
	for _, k := range othersKeys {
		if _, err := kv.Put(ctx, k, []byte(`"other"`)); err != nil {
			t.Fatal(err)
		}
	}
	store := nats_pkg.NewKVStore(kv, log)
	stored := func() []string {
		keys, err := store.ListKeys(ctx, "")
		if err != nil {
			t.Fatal(err)
		}
		slices.Sort(keys)
		return keys
	}
	vm := goja.New()
	g := newGolang(kvNode{}, kvManager{store: store}, log)
	_ = vm.Set("Go", func() *Golang { return g })
	script := func(code string) string {
		t.Helper()
		v, err := vm.RunString("{ const kvStore = Go().KvStore(); " + code + "}")
		if err != nil {
			t.Fatalf("%s: %v", code, err)
		}
		return v.String()
	}

	// the scripts only see their own
	if got := script(`kvStore.ListKeys().length + " " + kvStore.ExistsKey("assetalarms") + " [" + kvStore.GetStringValue("chat_messages.ana") + "]"`); got != "0 false []" {
		t.Error(got)
	}
	script(`kvStore.DeleteEntry("chat_messages.ana"); kvStore.SetValue("a", 3); kvStore.SetValue("b.c.d", {x: 1}); kvStore.SetValue("batch_n", "mine");`)
	if got := script(`[kvStore.GetNumberValue("a"), kvStore.GetObjectValue("b.c.d").x, kvStore.GetStringValue("batch_n"), kvStore.ExistsKey("a"),
		kvStore.ListKeys().sort().join("/")].join()`); got != "3,1,mine,true,a/b.c.d/batch_n" {
		t.Error(got)
	}
	want := append([]string{"org_o.dt_t.script.a", "org_o.dt_t.script.b.c.d", "org_o.dt_t.script.batch_n"}, othersKeys...)
	slices.Sort(want)
	if got := stored(); !slices.Equal(got, want) {
		t.Errorf("%s\nwant %s", strings.Join(got, " "), strings.Join(want, " "))
	}
	script(`kvStore.DeleteEntry("a")`)
	if got := script(`kvStore.ListKeys().sort().join()`); got != "b.c.d,batch_n" {
		t.Error(got)
	}

	// those of the scripts, and nothing else
	script(`kvStore.DeleteScriptEntries()`)
	if got := stored(); !slices.Equal(got, othersKeys) {
		t.Errorf("after DeleteScriptEntries: %v", got)
	}
	script(`kvStore.DeleteScriptEntries(); kvStore.SetValue("a", 4)`) // also when there are none, and again after it
	if got := script(`kvStore.GetNumberValue("a")`); got != "4" {
		t.Error(got)
	}

	// everything
	script(`kvStore.DeleteAllEntries()`)
	if got := stored(); len(got) != 0 {
		t.Errorf("after DeleteAllEntries: %v", got)
	}
}
