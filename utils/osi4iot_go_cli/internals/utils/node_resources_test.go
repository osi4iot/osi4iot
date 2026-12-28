package utils

import (
	"reflect"
	"testing"
)

func TestNodeResourcesTable(t *testing.T) {
	const gb = 1 << 30
	one := NodeResourcesRow{Node: "worker_1", Role: "Platform worker",
		CPU: ResourceAmounts{Total: 8, Used: 2, Reserved: 1, Limit: 10, NoLimit: []string{"patroni_admin1"}},
		RAM: ResourceAmounts{Total: 16 * gb, Used: 4 * gb, Reserved: 2 * gb, Limit: 8 * gb}}
	down := NodeResourcesRow{Node: "worker_2", Role: "Platform worker", Note: "the node does not answer",
		CPU: ResourceAmounts{Total: 8, Unknown: true}, RAM: ResourceAmounts{Total: 16 * gb, Unknown: true}}

	want := [][]string{{"worker_1", "Platform worker", "8.00", "2.00 (25%)", "1.00 (12%)", "10.00 (125%) *",
		"16.0 GB", "4.0 GB (25%)", "2.0 GB (12%)", "8.0 GB (50%)"}}
	if got := nodeResourcesRows([]NodeResourcesRow{one}); !reflect.DeepEqual(got, want) {
		t.Errorf("a single node has no total:\n%v", got)
	}
	rows := nodeResourcesRows([]NodeResourcesRow{one, down})
	if len(rows) != 3 || rows[1][3] != "?" || rows[2][0] != "TOTAL" || rows[2][2] != "16.00" || rows[2][3] != "?" || rows[2][4] != "1.00 (6%)" {
		t.Errorf("%v", rows)
	}
	notes := nodeResourcesNotes([]NodeResourcesRow{one, down})
	if want := []string{"* worker_1, without CPU limit (not counted): patroni_admin1", "? worker_2: the node does not answer"}; !reflect.DeepEqual(notes, want) {
		t.Errorf("%v", notes)
	}
}
