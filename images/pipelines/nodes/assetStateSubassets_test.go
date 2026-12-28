package nodes

import (
	"context"
	"testing"

	"pipelines/common"
)

type subassetsManager struct {
	common.Manager
	calls int
}

func (m *subassetsManager) GetSubassets(ctx context.Context, groupId, assetId string) ([]common.Subasset, error) {
	m.calls++
	return []common.Subasset{
		{AssetUid: "a_t1", Description: "Taxi 01"},
		{AssetUid: "a_t2", Description: " Taxi 02 "},
	}, nil
}

type subassetsPipeline struct{ common.Pipeline }

func (subassetsPipeline) GetGroupId() string { return "7" }
func (subassetsPipeline) GetAssetId() string { return "1" }

// A subasset is named by its uid or, by a pipeline that simulates a fleet, by its description
func TestSubassetUid(t *testing.T) {
	m := &subassetsManager{}
	n := &AssetStateNode{}
	n.Fm = m
	n.Pipeline = subassetsPipeline{}
	cases := []struct{ uid, name, want string }{
		{"a_t1", "", "a_t1"},
		{"", "taxi 02", "a_t2"},
		{"", "TAXI 01", "a_t1"},
		{"a_other", "", ""},
		{"", "Bus 9", ""},
		// the uid wins over the name
		{"a_t2", "Taxi 01", "a_t2"},
	}
	for _, c := range cases {
		got, err := n.subassetUid(c.uid, c.name)
		if err != nil || got != c.want {
			t.Errorf("subassetUid(%q, %q) = %q, %v; want %q", c.uid, c.name, got, err, c.want)
		}
	}
	if m.calls != 1 {
		t.Errorf("the list is asked once and kept: %d calls", m.calls)
	}
}
