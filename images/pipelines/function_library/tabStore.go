package function_library

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"time"

	"github.com/nats-io/nats.go/jetstream"

	"pipelines/common"
	"pipelines/logger"
	nats_pkg "pipelines/nats"
)

// TabStore is the memory of the scripts of a tab of the pipeline (docs/pestanas_pipeline.md §4.2), with the functions of
// kvStore: no other tab reads it, so it does not change the state of the digital twin. While somebody simulates for itself,
// it is that of each person (a user in a window of its browser): what a slider left for one is not seen by another.
//
// All the values of a tab and person are one entry of the KV: at most 1 MB, and forgotten after 7 days without use.
type TabStore struct {
	node common.Node
	fm   common.Manager
	log  *logger.Logger
}

// TabNode is a node that knows its tab and who sent the message it handles ("": nobody that simulates).
type TabNode interface {
	GetTabUid() string
	GetPerson() string
}

const (
	// (NATS takes messages of 1 MB, with their headers)
	tabStoreMaxBytes = 1_000_000
	TabStoreExpires  = 7 * 24 * time.Hour
	// a value only read is written again after this time, so that it does not expire
	tabStoreRefresh = 24 * time.Hour
)

func NewTabStore(node common.Node, fm common.Manager, log *logger.Logger) *TabStore {
	return &TabStore{node: node, fm: fm, log: log}
}

// TabStorePrefix is that of the entries of the tabStore of a tab ("": of all the tabs of the digital twin).
func TabStorePrefix(orgHash, digitalTwinUid, tabUid string) string {
	prefix := fmt.Sprintf("org_%s.dt_%s.tabstore.", orgHash, digitalTwinUid)
	if tabUid != "" {
		prefix += tabUid + "."
	}
	return prefix
}

func (s *TabStore) open() (*nats_pkg.KVStore, string, error) {
	node, ok := s.node.(TabNode)
	if !ok || node.GetTabUid() == "" {
		return nil, "", errors.New("the node is in no tab")
	}
	store := s.fm.GetDigitalTwinKvStore(s.node.GetDigitalTwinId())
	if store == nil {
		return nil, "", errors.New("the KV store of the digital twin is not available")
	}
	person := node.GetPerson()
	if person == "" {
		person = "_" // the messages of nobody that simulates
	}
	return store, TabStorePrefix(s.node.GetOrgHash(), s.node.GetDigitalTwinUid(), node.GetTabUid()) + person, nil
}

func (s *TabStore) context() context.Context {
	if ctx := s.node.GetNodeContext(); ctx != nil {
		return ctx
	}
	return context.Background()
}

func (s *TabStore) read() map[string]json.RawMessage {
	values := map[string]json.RawMessage{}
	store, key, err := s.open()
	if err != nil {
		s.log.Errorf("tabStore of node %s: %v", s.node.GetUid(), err)
		return values
	}
	entry, err := store.GetNatsKeyValue().Get(s.context(), key)
	if err != nil {
		if !errors.Is(err, jetstream.ErrKeyNotFound) {
			s.log.Errorf("tabStore of node %s: %v", s.node.GetUid(), err)
		}
		return values
	}
	if created := entry.Created(); !created.IsZero() && time.Since(created) > tabStoreRefresh {
		_, _ = store.Modify(s.context(), key, func(raw []byte) ([]byte, bool, error) { return raw, raw != nil, nil })
	}
	_ = json.Unmarshal(entry.Value(), &values)
	return values
}

// change writes the values as fn leaves them; an error goes to the script (kvStore only logs its own).
func (s *TabStore) change(fn func(values map[string]json.RawMessage)) error {
	store, key, err := s.open()
	if err != nil {
		return fmt.Errorf("tabStore: %w", err)
	}
	_, err = store.Modify(s.context(), key, func(raw []byte) ([]byte, bool, error) {
		values := map[string]json.RawMessage{}
		if raw != nil {
			_ = json.Unmarshal(raw, &values)
		}
		fn(values)
		if len(values) == 0 {
			return nil, raw != nil, nil
		}
		data, err := json.Marshal(values)
		if err == nil && len(data) > tabStoreMaxBytes {
			err = fmt.Errorf("the tab would keep %.1f MB: 1 MB at most (for each person that simulates)", float64(len(data))/1e6)
		}
		return data, true, err
	})
	if err != nil {
		return fmt.Errorf("tabStore: %w", err)
	}
	return nil
}

func (s *TabStore) SetValue(key string, data interface{}) error {
	value, err := json.Marshal(data)
	if err != nil {
		return fmt.Errorf("tabStore.SetValue(%q): %w", key, err)
	}
	return s.change(func(values map[string]json.RawMessage) { values[key] = value })
}

// value reads one of the values as T; its zero value, as kvStore, when there is none or it is of another type.
func value[T any](s *TabStore, key string) T {
	var v, none T
	if raw, ok := s.read()[key]; !ok || json.Unmarshal(raw, &v) != nil {
		return none
	}
	return v
}

func (s *TabStore) GetNumberValue(key string) float64      { return value[float64](s, key) }
func (s *TabStore) GetStringValue(key string) string       { return value[string](s, key) }
func (s *TabStore) GetBooleanValue(key string) bool        { return value[bool](s, key) }
func (s *TabStore) GetArrayValue(key string) []interface{} { return value[[]interface{}](s, key) }
func (s *TabStore) GetObjectValue(key string) map[string]interface{} {
	return value[map[string]interface{}](s, key)
}

func (s *TabStore) DeleteEntry(key string) error {
	return s.change(func(values map[string]json.RawMessage) { delete(values, key) })
}

// DeleteAllEntries forgets the values of the tab (those of the person, while it simulates).
func (s *TabStore) DeleteAllEntries() error {
	return s.change(func(values map[string]json.RawMessage) { clear(values) })
}

func (s *TabStore) ExistsKey(key string) bool {
	_, ok := s.read()[key]
	return ok
}

func (s *TabStore) ListKeys() []string {
	keys := []string{}
	for key := range s.read() {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	return keys
}
