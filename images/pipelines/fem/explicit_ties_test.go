package fem

import (
	"encoding/json"
	"math"
	"strings"
	"testing"
)

// bothWays solves a transient with geometry nonlinear by the energy-conserving scheme and by the explicit method, and
// compares the history of its first series.
func bothWays(t *testing.T, name string, model dict, tol float64) (a, b *Result) {
	t.Helper()
	a = solveModel(t, model)
	an := dict{"method": "explicit"}
	for k, v := range model["analysis"].(dict) {
		an[k] = v
	}
	other := dict{}
	for k, v := range model {
		other[k] = v
	}
	other["analysis"] = an
	b = solveModel(t, other)
	big, off := 0.0, 0.0
	for i, v := range a.History[0].Values {
		big, off = math.Max(big, math.Abs(v[0])), math.Max(off, math.Abs(v[0]-b.History[0].Values[i][0]))
	}
	t.Logf("%s: largest %g, off by %.3g of it; substeps %d, balance %.2g", name, big, off/big, b.Explicit.Substeps, b.Energy.Balance)
	if off > tol*big {
		t.Errorf("%s: off by %g of %g", name, off, big)
	}
	if b.Energy.Balance > 0.01 {
		t.Errorf("%s: balance %g", name, b.Energy.Balance)
	}
	return a, b
}

// hingedBeam is a cantilever of 10 bars of 0.2 in the x axis, with some changes.
func hingedBeam(typ string, change dict) dict {
	dim := elemTypes[typ].dim
	var nodes, elems []any
	for i := range 11 {
		nodes = append(nodes, []any{0.2 * float64(i), 0.0, 0.0}[:dim])
		if i < 10 {
			elems = append(elems, []any{i, i + 1})
		}
	}
	model := dict{"problem": "structural", "elemType": typ, "nodes": nodes, "elements": elems,
		"materials": dict{"m": dict{"E": 1e9, "nu": 0.3, "rho": 1000}}, "sections": dict{"s": dict{"A": 1e-2, "Iy": 8.33e-6, "Iz": 8.33e-6, "J": 1.4e-5}},
		"supports": []any{dict{"nodes": 0, "fix": "fixed"}}, "functions": dict{"f": dict{"type": "step", "t0": 0}},
		"analysis": dict{"type": "transient", "geometry": "nonlinear", "dt": 2e-3, "steps": 150}}
	for k, v := range change {
		model[k] = v
	}
	return model
}

// Hinges, semi-rigid connections, supports in local axes and line hinges follow the energy-conserving scheme, which ties them by a
// penalty in 3D.
func TestExplicitTies(t *testing.T) {
	out := func(n int, f string) dict {
		return dict{"history": []any{dict{"nodes": n, "fields": []any{f}}}, "fields": "last"}
	}
	fine := func() dict { return dict{"type": "transient", "geometry": "nonlinear", "dt": 5e-4, "steps": 400} }
	a, b := bothWays(t, "hinge 2D", hingedBeam("FRAME2D", dict{
		"properties": []any{dict{"elements": 4, "releases": dict{"end": []any{"rz"}}}, dict{"elements": 7, "releases": dict{"end": dict{"rz": 2e4}}}},
		"loads":      []any{dict{"nodes": 10, "fy": -300, "function": "f"}}, "output": out(10, "uy")}), 0.02)
	_ = a
	if m := b.Snapshots[0].Elements.Mz[4]; math.Abs(m[len(m)-1]) > 0.005*math.Abs(b.Snapshots[0].Elements.Mz[0][0]) {
		t.Errorf("the moment of the hinge: %g (%g at the foot)", m[len(m)-1], b.Snapshots[0].Elements.Mz[0][0])
	}
	bothWays(t, "hinge 3D", hingedBeam("FRAME3D", dict{
		"properties": []any{dict{"elements": 4, "releases": dict{"end": []any{"rz"}}}, dict{"elements": 7, "releases": dict{"start": dict{"ry": 1e4, "rz": 0}}}},
		"loads":      []any{dict{"nodes": 10, "fy": -200, "fz": 150, "function": "f"}, dict{"nodes": 7, "fz": 300, "function": "f"}}, "output": out(10, "uz")}), 0.02)
	// the end on a plane at 30°, and in 3D one that only lets it go along an axis
	_, b = bothWays(t, "incline 2D", hingedBeam("FRAME2D", dict{
		"supports": []any{dict{"nodes": 0, "fix": []any{"ux", "uy"}}, dict{"nodes": 10, "fix": []any{"uy"}, "angle": 30}},
		"loads":    []any{dict{"nodes": 5, "fy": -2e3, "function": "f"}}, "output": out(5, "uy"), "analysis": fine()}), 0.05) // (as with the support in global axes: the lumped mass)
	u := b.Snapshots[0].Nodes
	near(t, "on the plane", u["uy"][10], math.Tan(math.Pi/6)*u["ux"][10], 1e-6)
	bothWays(t, "guide 3D", hingedBeam("FRAME3D", dict{
		"supports": []any{dict{"nodes": 0, "fix": "fixed"}, dict{"nodes": 10, "fix": []any{"uy", "uz"}, "axes": dict{"x": []any{1, 1, 0.5}, "y": []any{-1, 1, 0}}}},
		"loads":    []any{dict{"nodes": 5, "fy": -2e3, "fz": 1e3, "function": "f"}}, "output": out(5, "uy"), "analysis": fine()}), 0.05) // (as with the support in global axes: the lumped mass)
	// a strip of shells with a semi-rigid line across its middle
	strip := dict{}
	if err := json.Unmarshal([]byte(plateStrip(16, 2, 1, 0.125, `"lineHinges":[{"nodes":`+stripColumn(8, 2)+`,"k":40}],
		"supports":[{"nodes":`+stripColumn(0, 2)+`,"fix":"fixed"}],"loads":[{"elements":"all","qz":-1}],`)), &strip); err != nil {
		t.Fatal(err)
	}
	strip["materials"] = dict{"m": dict{"E": 2e7, "nu": 0.3, "rho": 10}}
	strip["analysis"] = dict{"type": "transient", "geometry": "nonlinear", "dt": 2e-3, "steps": 150}
	strip["output"] = out(16*3, "uz")
	bothWays(t, "strip", strip, 0.03)
}

// The same turned in space: the ties go with the bars.
func TestExplicitTiesTurned(t *testing.T) {
	soft := strings.Replace(spaceHinges, `"E":2e8`, `"E":2e6`, 1)
	r := turnAbout(vec3{1, 2, 3}, 0.7)
	model := withAnalysis(soft, `{"type":"transient","geometry":"nonlinear","method":"explicit","dt":0.005,"steps":10},"output":{"fields":"last"}`)
	a, b := solve(t, model), solve(t, turnedModel(t, model, r))
	sameTurned(t, "explicit", a.Snapshots[0].Nodes, b.Snapshots[0].Nodes, nil, nil, r, 1e-4)
}

// From the static equilibrium: it stays there, and it swings about the new one when a load is taken away.
func TestExplicitFromStatic(t *testing.T) {
	g, _ := Generate("rect", dict{"lx": 2, "ly": 0.2, "nx": 10, "ny": 2, "elemType": "QU08"})
	solid := dict{"problem": "structural", "elemType": "QU08", "nodes": g["nodes"], "elements": g["elements"],
		"materials": dict{"m": dict{"E": 1e9, "nu": 0.3, "rho": 1000}}, "sections": dict{"s": dict{"t": 0.1}},
		"supports": []any{dict{"nodes": dict{"x": 0}, "fix": "fixed"}}, "loads": []any{dict{"boundary": dict{"y": 0.2}, "p": 2e4, "follower": true}},
		"output": dict{"history": []any{dict{"nodes": dict{"near": []any{2, 0}}, "fields": []any{"uy"}}}}}
	for name, model := range map[string]dict{
		"QU08": solid,
		"hinges": hingedBeam("FRAME3D", dict{
			"supports":   []any{dict{"nodes": 0, "fix": "fixed"}, dict{"nodes": 10, "fix": []any{"uy", "uz"}, "axes": dict{"x": []any{1, 1, 0.5}, "y": []any{-1, 1, 0}}}},
			"properties": []any{dict{"elements": 4, "releases": dict{"end": []any{"rz"}}}},
			"loads":      []any{dict{"nodes": 5, "fy": -2e3, "fz": 2e3}},
			"output":     dict{"history": []any{dict{"nodes": 5, "fields": []any{"uy"}}}}}),
	} {
		model["analysis"] = dict{"type": "transient", "geometry": "nonlinear", "method": "explicit", "initial": "static", "dt": 2e-3, "steps": 50}
		r := solveModel(t, model)
		first := r.History[0].Values[0][0]
		for i, v := range r.History[0].Values {
			if math.Abs(v[0]-first) > 1e-4*math.Abs(first) {
				t.Errorf("%s: it moves from %g to %g at step %d", name, first, v[0], i)
				break
			}
		}
		if math.Abs(first) < 0.01 {
			t.Errorf("%s: static %g", name, first)
		}
	}
	swing := hingedBeam("FRAME2D", dict{"functions": dict{"f": dict{"type": "table", "t": []any{0, 1e-9}, "v": []any{1, 0}}},
		"loads": []any{dict{"nodes": 10, "fy": -2e3, "function": "f"}}, "output": dict{"history": []any{dict{"nodes": 10, "fields": []any{"uy"}}}}})
	swing["analysis"].(dict)["initial"] = "static"
	bothWays(t, "let go", swing, 0.03)
}
