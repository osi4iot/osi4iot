package fem

import (
	"context"
	"fmt"
	"math"
	"strings"
	"testing"
)

// a square panel of pinned trusses, its diagonals 4 (0-2) and 5 (1-3) one way, pushed sideways at the top
func bracedPanel(only, extra string, hx float64) string {
	return fmt.Sprintf(`{"problem":"structural","elemType":"TRUSS2D","nodes":[[0,0],[3,0],[3,3],[0,3]],
		"elements":[[0,3],[1,2],[3,2],[0,1],[0,2],[1,3]],"materials":{"m":{"E":2e11}},"sections":{"s":{"A":1e-3}},
		"properties":[{"elements":[4,5],"only":"%s"}],
		"supports":[{"nodes":0,"fix":"pinned"},{"nodes":1,"fix":"pinned"}],
		"loads":[{"nodes":3,"fx":%g}]%s}`, only, hx, extra)
}

// A braced panel: of its two diagonals one way, the one that would work the wrong way is slack, the other carries the
// shear (H·√2), as in the panel with only it.
func TestUnilateralBraces(t *testing.T) {
	H := 1e4
	for _, c := range []struct {
		only        string
		hx          float64
		slack, work int
		sign        float64
	}{{"tension", H, 5, 4, 1}, {"tension", -H, 4, 5, 1}, {"compression", H, 4, 5, -1}, {"compression", -H, 5, 4, -1}} {
		r := solve(t, bracedPanel(c.only, "", c.hx))
		if r.Unilateral == nil || len(r.Unilateral.Slack) != 1 || r.Unilateral.Slack[0] != c.slack || r.Unilateral.Working != 1 {
			t.Fatalf("%s %g: %+v", c.only, c.hx, r.Unilateral)
		}
		near(t, c.only+" working diagonal", r.Elements.N[c.work][0], c.sign*H*math.Sqrt2, 1e-9)
		near(t, c.only+" slack diagonal", r.Elements.N[c.slack][0], 0, 0)
		near(t, c.only+" horizontal reaction", r.Summary.Reactions["fx"], -c.hx, 1e-9)
	}
	// the panel without its slack diagonal: the same displacements
	r := solve(t, bracedPanel("tension", "", H))
	plain := solve(t, strings.Replace(strings.Replace(bracedPanel("tension", "", H), `,[1,3]]`, `]`, 1), `"elements":[4,5]`, `"elements":[4]`, 1))
	near(t, "as without it", r.Nodes["ux"][3], plain.Nodes["ux"][3], 1e-9)
	// geometry nonlinear: under a small load the same
	nl := solve(t, bracedPanel("tension", `,"analysis":{"type":"static","geometry":"nonlinear"}`, H))
	near(t, "nonlinear", nl.Nodes["ux"][3], r.Nodes["ux"][3], 1e-4)
	if len(nl.Unilateral.Slack) != 1 || nl.Unilateral.Slack[0] != 5 {
		t.Errorf("nonlinear slack %v", nl.Unilateral.Slack)
	}
}

// a two-span beam (FRAME2D, EI = 2e11·1e-4) on three supports at 0, L and 2L, loaded on the first span
func spansOneWay(support string, q float64) string {
	return fmt.Sprintf(`{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[4,0],[8,0]],"elements":[[0,1],[1,2]],
		"materials":{"m":{"E":2e11}},"sections":{"s":{"A":0.01,"Iz":1e-4}},%s,
		"loads":[{"elements":0,"qy":%g}]}`, support, q)
}

// The two-span beam loaded on one span lifts its far end (with both-way supports that end would pull, −qL/16): with
// one-way supports its first span is simply supported and the second turns with the middle support, the far end
// rising θ·L = qL⁴/(24EI) off its support. A one-way spring there leaves it the same.
func TestUnilateralSupports(t *testing.T) {
	q, L, EI := -1e4, 4.0, 2e11*1e-4
	both := solve(t, spansOneWay(`"supports":[{"nodes":[0,2],"fix":["uy"]},{"nodes":1,"fix":"pinned"}]`, q))
	near(t, "pull with both ways", both.Reactions["fy"]["2"], q*L/16, 1e-9)
	r := solve(t, spansOneWay(`"supports":[{"nodes":[0,2],"fix":["uy"],"unilateral":"+"},{"nodes":1,"fix":"pinned"}]`, q))
	u := r.Unilateral
	if u == nil || len(u.Lifted) != 1 || u.Lifted[0].Node != 2 || u.Bearing != 1 {
		t.Fatalf("%+v", u)
	}
	near(t, "gap", u.Lifted[0].Gap, -q*L*L*L*L/(24*EI), 1e-9)
	near(t, "simply supported", r.Reactions["fy"]["0"], -q*L/2, 1e-9)
	if _, ok := r.Reactions["fy"]["2"]; ok {
		t.Error("a reaction at the lifted support")
	}
	// loaded the other way the same supports would pull: the beam stays on the middle support, held by it alone, a
	// mechanism, which the error tells
	_, err := SolveJSON(context.Background(), []byte(spansOneWay(`"supports":[{"nodes":[0,2],"fix":["uy"],"unilateral":"+"},{"nodes":1,"fix":["ux"]}]`, -q)), Options{})
	if err == nil || !strings.Contains(err.Error(), "lifted off their supports") {
		t.Errorf("a beam lifted off all its supports: %v", err)
	}
	s := solve(t, spansOneWay(`"supports":[{"nodes":0,"fix":["uy"]},{"nodes":1,"fix":"pinned"}],"springs":[{"nodes":2,"k":{"uy":1e9},"unilateral":"+"}]`, q))
	if len(s.Unilateral.OpenSprings) != 1 || s.Unilateral.OpenSprings[0].Node != 2 {
		t.Fatalf("springs %+v", s.Unilateral)
	}
	near(t, "spring off", s.Nodes["uy"][2], r.Nodes["uy"][2], 1e-9)
	// a spring that is pressed works: loaded on the second span too, it carries its share
	s = solve(t, strings.Replace(spansOneWay(`"supports":[{"nodes":0,"fix":["uy"]},{"nodes":1,"fix":"pinned"}],"springs":[{"nodes":2,"k":{"uy":1e9},"unilateral":"+"}]`, q),
		`"loads":[{"elements":0,"qy":-10000}]`, `"loads":[{"elements":[0,1],"qy":-10000}]`, 1))
	if len(s.Unilateral.OpenSprings) != 0 || !(s.SpringReactions["fy"]["2"] > 0) {
		t.Errorf("a pressed spring: %+v %v", s.Unilateral, s.SpringReactions)
	}
}

// Combinations: each its own set (the sideways load one way and the other); the envelope of the tension-only diagonals
// never negative. Buckling takes the diagonals that work.
func TestUnilateralCombinationsBuckling(t *testing.T) {
	model := strings.Replace(bracedPanel("tension", `,
		"combinations":[{"name":"plus","factors":{"W+":1}},{"name":"minus","factors":{"W-":1}}]`, 1e4),
		`"loads":[{"nodes":3,"fx":10000}]`, `"loads":[{"nodes":3,"fx":10000,"case":"W+"},{"nodes":3,"fx":-10000,"case":"W-"}]`, 1)
	r := solve(t, model)
	for _, k := range []int{4, 5} {
		near(t, "least N", r.Envelope.Elements["N"].Min[k][0], 0, 0)
		near(t, "greatest N", r.Envelope.Elements["N"].Max[k][0], 1e4*math.Sqrt2, 1e-9)
	}
	// a braced portal of frames under gravity and a sideways load: its buckling factor that of the portal with only
	// its working diagonal
	portal := func(diagonals string) string {
		return fmt.Sprintf(`{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[4,0],[4,3],[0,3]],
			"elements":[[0,3],[1,2],[3,2]%s],"materials":{"m":{"E":2e11}},"sections":{"s":{"A":0.005,"Iz":2e-5},"d":{"A":2e-4}},
			"properties":[{"elements":[0,1,2],"section":"s"},{"elements":[3,4],"elemType":"TRUSS2D","section":"d","only":"tension"}],
			"supports":[{"nodes":[0,1],"fix":"pinned"}],"loads":[{"nodes":[2,3],"fy":-1e5},{"nodes":3,"fx":2e4}],
			"analysis":{"type":"buckling","modes":1}}`, diagonals)
	}
	b := solve(t, portal(`,[0,2],[1,3]`))
	one := solve(t, strings.Replace(portal(`,[0,2]`), `"elements":[3,4]`, `"elements":[3]`, 1))
	near(t, "buckling", b.Buckling[0].Factor, one.Buckling[0].Factor, 1e-9)
	if b.Unilateral == nil || len(b.Unilateral.Slack) != 1 || b.Unilateral.Slack[0] != 4 {
		t.Errorf("buckling slack %+v", b.Unilateral)
	}
}

func TestUnilateralErrors(t *testing.T) {
	panel := bracedPanel("tension", "", 1e4)
	beam := spansOneWay(`"supports":[{"nodes":[0,2],"fix":["uy"],"unilateral":"+"},{"nodes":1,"fix":"pinned"}]`, -1e4)
	for _, c := range []struct{ model, want string }{
		{strings.Replace(panel, `"only":"tension"`, `"only":"both"`, 1), "is not one of"},
		{strings.Replace(beam, `"unilateral":"+"`, `"unilateral":"up"`, 1), `must be "+"`},
		{strings.Replace(beam, `"fix":["uy"],"unilateral"`, `"fix":["uy","rz"],"unilateral"`, 1), "holds displacements"},
		{strings.Replace(beam, `"fix":["uy"],"unilateral":"+"`, `"fix":["uy"],"unilateral":"+","angle":30`, 1), "global axes"},
		{spansOneWay(`"supports":[{"nodes":[0,1,2],"fix":"pinned"}],"properties":[{"elements":0,"only":"tension"}]`, -1e4), "it is for trusses"},
		{spansOneWay(`"supports":[{"nodes":[0,1,2],"fix":"pinned"}],"springs":[{"elements":0,"k":{"uy":1e6},"unilateral":"+"}]`, -1e4), "a foundation works both ways"},
	} {
		_, err := ParseJSON([]byte(c.model))
		if err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%v, want %q", err, c.want)
		}
	}
	m, err := ParseJSON([]byte(strings.Replace(panel, `"materials":{"m":{"E":2e11}}`, `"materials":{"m":{"E":2e11,"rho":7850}},"analysis":{"type":"modal","modes":2}`, 1)))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(strings.Join(m.warnings, " "), "working both ways") {
		t.Errorf("modal warnings %v", m.warnings)
	}
}
