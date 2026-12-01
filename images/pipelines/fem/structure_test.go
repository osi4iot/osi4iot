package fem

import (
	"context"
	"reflect"
	"testing"
)

func TestStructure(t *testing.T) {
	m, err := ParseJSON([]byte(`{"problem":"structural","elemType":"FRAME3D",
"nodes":[[0,0,0],[4,0,0],[4,5,0],[0,5,0],[0,0,3],[4,0,3],[4,5,3],[0,5,3]],
"elements":[[0,4],[1,5],[2,6],[3,7],[4,5],[5,6],[6,7],[7,4],[0,5]],
"materials":{"m":{"E":1e9,"nu":0.2}},"sections":{"s":{"shape":{"rect":[0.2,0.2]}}},
"supports":[{"nodes":{"z":0},"fix":"fixed"}],"loads":[{"elements":[4,5,6,7],"qz":-1}]}`))
	if err != nil {
		t.Fatal(err)
	}
	r, err := Solve(context.Background(), m, Options{})
	if err != nil {
		t.Fatal(err)
	}
	want := &Structure{Elements: map[string]int{"FRAME3D": 9}, Size: []float64{4, 5, 3}, SupportedNodes: 4,
		Bars: []BarGroup{{4, "z", 3}, {2, "x", 4}, {2, "y", 5}, {1, "inclined", 5}}}
	if !reflect.DeepEqual(r.Summary.Structure, want) {
		t.Errorf("%+v", r.Summary.Structure)
	}
	for _, size := range [][]float64{{4, 5, 3}, {3, 4, 5}, {4.01, 5, 3}} {
		if err := m.CheckSize(size); err != nil {
			t.Errorf("%v: %v", size, err)
		}
	}
	for _, size := range [][]float64{{4}, {4, 5}, {4, 5, 3.2}, {}} {
		if m.CheckSize(size) == nil {
			t.Errorf("%v accepted", size)
		}
	}
}
