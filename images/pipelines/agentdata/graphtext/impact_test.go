package graphtext

import (
	"strings"
	"testing"
)

func TestFindByPathAndAssetsUnder(t *testing.T) {
	g := graph(t)
	for ref, want := range map[string]string{
		"North/Taxi 0123":                  "nd_t1",
		"taxi company / north / taxi 0123": "nd_t1",
		"Taxi company/North":               "nd_north",
		"Taxi 0123/GPS 0123/gps":           "nd_topic",
	} {
		n, err := Find(g, ref)
		if err != nil || n.NodeUid != want {
			t.Errorf("%q: %v %v", ref, n, err)
		}
	}
	if _, err := Find(g, "South/Taxi 0123"); err == nil {
		t.Error("a wrong path was found")
	}
	north, _ := Find(g, "nd_north")
	if u := AssetsUnder(g, north); len(u) != 1 || !u["a_t1"] {
		t.Errorf("under North: %v", u)
	}
	company, _ := Find(g, "a_company")
	if u := AssetsUnder(g, company); len(u) != 3 {
		t.Errorf("under the company: %v", u)
	}
	if PathOf(g, north) != "Taxi company / North" {
		t.Error(PathOf(g, north))
	}
}

func TestImpact(t *testing.T) {
	g := graph(t)
	dev, _ := Find(g, "dv0123")
	d := Impact(g, dev)
	for _, want := range []string{"If this device stops", "Topics without messages (1)", "Sensors without data (1)", `Assets those sensors measure (1): subasset "Taxi 0123"`} {
		if !strings.Contains(d, want) {
			t.Errorf("device lacks %q:\n%s", want, d)
		}
	}
	north, _ := Find(g, "nd_north")
	if d := Impact(g, north); !strings.Contains(d, "Subassets and assets below it (1)") || !strings.Contains(d, "Devices below it (1)") || !strings.Contains(d, "sensors below it: 1") {
		t.Errorf("folder:\n%s", d)
	}
	sensor, _ := Find(g, "sn1")
	if d := Impact(g, sensor); !strings.Contains(d, "lose this measurement") {
		t.Errorf("sensor:\n%s", d)
	}
}
