package fem

import (
	"fmt"
	"strings"
	"testing"
)

func TestLineLoads(t *testing.T) {
	for _, c := range []struct{ model, lines, want string }{
		// the bars of a beam are one stretch, whatever the order of their nodes; a gap is not filled
		{`"elemType":"FRAME2D","nodes":[[1,2],[3,2],[5,2],[7,2]],"elements":[[0,1],[2,1],[2,3]],"loads":[{"elements":"all","qy":-1}]`, `[[[0,0],[6,0]]]`, "[[[1 2] [7 2]]]"},
		{`"elemType":"FRAME2D","nodes":[[1,2],[3,2],[5,2],[7,2]],"elements":[[0,1],[2,1],[2,3]],"loads":[{"elements":[0,2],"qy":-1}]`, `[[[0,0],[2,0]],[[4,0],[6,0]]]`, "[[[1 2] [3 2]] [[5 2] [7 2]]]"},
		// a part of a bar, from its first node; two loads in the same place are one stretch; those of nothing do not count
		{`"mesh":{"beam":{"L":4,"n":1}},"loads":[{"elements":0,"qy":[0,-3],"span":[0.25,0.5]},{"elements":0,"qx":2,"spanDistance":[1,1.5]},{"elements":0,"qy":0}]`, `[[1,0],[2,0]]`, "[[[1 0] [2 0]]]"},
		{`"elemType":"FRAME3D","nodes":[[0,0,0],[0,3,4]],"elements":[[0,1]],"loads":[{"elements":0,"qz":-1}]`, `[[[0,3,4],[0,0,0]]]`, "[[[0 0 0] [0 3 4]]]"},
		// parallel lines are not one
		{`"mesh":{"frame":{"x":[4],"y":[5],"z":[3]}},"loads":[{"elements":"beamsX","qz":-1}]`, `[[[0,0,3],[4,0,3]],[[0,5,3],[4,5,3]]]`, "[[[0 0 3] [4 0 3]] [[0 5 3] [4 5 3]]]"},
		{`"mesh":{"beam":{"L":4,"n":1}},"loads":[{"elements":0,"at":0.5,"fy":-1}]`, `[]`, "[]"},
	} {
		m, err := ParseJSON([]byte(`{` + frameRest + `,"supports":[{"nodes":0,"fix":"fixed"}],` + c.model + `}`))
		if err != nil {
			t.Fatal(err)
		}
		if got := fmt.Sprint(m.Structure().LineLoads); got != c.want {
			t.Errorf("%s: %s", c.model, got)
		}
		check := func(lines string) string {
			x, err := ReadExpected(decoded(t, `{"lines":`+lines+`}`))
			if err != nil {
				t.Fatal(err)
			}
			var list []string
			for _, e := range m.Check(x, nil) {
				list = append(list, e.Message)
			}
			return strings.Join(list, "\n")
		}
		if got := check(c.lines); got != "" {
			t.Errorf("%s: %s", c.model, got)
		}
		if c.lines != "[]" {
			if got := check("[]"); !strings.Contains(got, "has none") {
				t.Errorf("%s: %s", c.model, got)
			}
		}
		// with a gap in the middle
		if got := check(`[[[0,0],[2,0]],[[4,0],[6,0]]]`); strings.HasPrefix(c.want, "[[[1 2] [7 2]]]") && !strings.Contains(got, "or only in a part") {
			t.Errorf("%s: %s", c.model, got)
		}
		// one that is not there
		if got := check(`[[[0,9],[1,9]]]`); !strings.Contains(got, "no distributed load along all of [[0,9") {
			t.Errorf("%s: %s", c.model, got)
		}
		if got := check(`[[[1,1],[1,1]]]`); !strings.Contains(got, "has no length") {
			t.Error(got)
		}
	}
	for _, text := range []string{`7`, `[7]`, `[[[0,0]]]`, `[[[0,0],[1]],[[0],"a"]]`, `[[[],[]]]`} {
		if _, err := ReadExpected(decoded(t, `{"lines":`+text+`}`)); err == nil {
			t.Error(text, "accepted")
		}
	}
}
