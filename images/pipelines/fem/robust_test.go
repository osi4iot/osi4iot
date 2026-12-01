package fem

import (
	"context"
	"encoding/json"
	"fmt"
	"math/rand"
	"strings"
	"testing"
)

const everything3D = `{"problem":"structural","elemType":"FRAME3D","nodes":[[0,0,0],[1,0.5,3],[4,1,3.5],[5,0,0]],
"elements":[[0,1],[1,2],[2,3],[0,2]],"materials":{"m":{"E":2e5,"nu":0.25,"rho":2,"alpha":1e-4}},
"sections":{"s":{"shape":{"rect":[0.3,0.5]}},"t":{"A":0.01}},
"properties":[{"elements":"all","section":"s"},{"elements":1,"offset":[0.1,0,-0.2],"orientation":[0,1,1]},
{"elements":3,"elemType":"TRUSS3D","section":"t"}],
"sets":{"feet":{"z":0}},"elementSets":{"beam":1},
"supports":[{"nodes":"feet","fix":"fixed"}],"masses":[{"elements":1,"at":0.3,"m":2},{"nodes":2,"m":1}],
"loads":[{"elements":"beam","at":[0.25,0.6],"fz":-3,"my":1,"mx":0.5},{"elements":1,"qy":[1,-2],"span":[0.1,0.8],"axes":"local"},
{"elements":[0,1],"mz":[0.3,0.1],"mx":0.2},{"elements":1,"dT":20,"dTy":10,"dTz":-5},{"gravity":[0,0,-9.81]},{"nodes":1,"fx":4}],
"analysis":{"type":"static","frameDivisions":%d},"output":{"stations":12}}`

// The static solution does not depend on the divisions, nor on the order of the
// nodes of the model.
func TestDivisionsDoNotMatter(t *testing.T) {
	ref := solve(t, fmt.Sprintf(everything3D, 1))
	for _, div := range []int{2, 3, 12} {
		r := solve(t, fmt.Sprintf(everything3D, div))
		for _, d := range dofNames {
			for i, v := range ref.Nodes[d] {
				near(t, d, r.Nodes[d][i], v, 1e-7)
			}
		}
		for k := 0; k < 3; k++ {
			for name, a := range ref.Elements.Extremes[k] {
				b := r.Elements.Extremes[k][name]
				near(t, name+" max", b.Max, a.Max, 1e-6)
				near(t, name+" min", b.Min, a.Min, 1e-6)
			}
		}
	}
}

// The fields are consistent inside each bar: at its end they give the
// displacements of the end node (with its arm), also with every load acting.
func TestFieldsReachTheEndNode(t *testing.T) {
	m, err := ParseJSON([]byte(fmt.Sprintf(everything3D, 3)))
	if err != nil {
		t.Fatal(err)
	}
	s := newSystem(m)
	if err := s.number(context.Background(), Options{}); err != nil {
		t.Fatal(err)
	}
	if err := s.static(context.Background()); err != nil {
		t.Fatal(err)
	}
	s.result()
	for k, f := range s.frames {
		for i, sub := range f.subs {
			var end [12]float64
			for a := range end {
				for b, d := range sub.piece.dofs {
					end[a] += sub.t[a][b] * s.u[d]
				}
			}
			for c, dof := range map[int]int{6: 6, 7: 7, 8: 8, 9: 9} {
				near(t, fmt.Sprintf("bar %d part %d %s", k, i, barFieldNames[c]), sub.fields.f[c].at(sub.L), end[dof], 1e-6)
			}
			near(t, "slope", sub.fields.f[7].derivative().at(sub.L), end[11], 1e-6)
			near(t, "slope z", -sub.fields.f[8].derivative().at(sub.L), end[10], 1e-6)
			if i > 0 {
				p := f.point[i-1]
				before := f.subs[i-1]
				for c, want := range []float64{-p[0], p[1], p[2], -p[3], -p[4], -p[5]} {
					// N, Vy, Vz, T, My, Mz jump by the point load.
					got := sub.fields.f[c].at(0) - before.fields.f[c].at(before.L)
					if d := got - want; d > 1e-6 || d < -1e-6 {
						t.Errorf("bar %d: jump of %s = %g, want %g", k, barFieldNames[c], got, want)
					}
				}
			}
		}
	}
}

// Broken models give errors, never a panic.
func TestRandomDamage(t *testing.T) {
	rnd := rand.New(rand.NewSource(3))
	bases := []string{fmt.Sprintf(everything3D, 2), plate(2),
		`{"problem":"thermal","elemType":"QU04","nodes":[[0,0],[1,0],[1,1],[0,1]],"elements":[[0,1,2,3]],"materials":{"m":{"k":5}},
		"temperatures":[{"nodes":{"x":0},"T":2}],"loads":[{"boundary":{"x":1},"h":2,"Tinf":3},{"elements":0,"qv":2}]}`}
	for _, an := range []string{`{"type":"modal","modes":4}`,
		`{"type":"harmonic","frequencies":{"from":1,"to":5,"steps":3},"method":"direct","damping":{"ratio":0.02},"base":{"direction":"z","acceleration":2}}`,
		`{"type":"harmonic","frequencies":[1,2],"method":"modal","modes":3,"damping":{"ratios":[0.1,0.1,0.1]}}`,
		`{"type":"transient","dt":0.01,"steps":12,"method":"direct","damping":{"rayleigh":{"f1":1,"xi1":0.1,"f2":9,"xi2":0.1}},"base":{"direction":"x","function":"g"},"initial":"static"}`,
		`{"type":"transient","dt":0.01,"steps":12,"method":"modal","modes":3,"newmark":{"gamma":0.5,"beta":0.25},"modalIntegration":"newmark"}`} {
		text := strings.Replace(fmt.Sprintf(everything3D, 2), `{"type":"static","frameDivisions":2}`, an, 1)
		out := `"output":{"stations":12,"absoluteAcceleration":true,"history":[{"nodes":1,"fields":["ux","vy","az"]},{"elements":1,"at":0.5,"fields":["Mz","uz"]}]`
		if strings.Contains(an, "transient") {
			out += `,"every":2,"fields":[0,0.1]},"functions":{"g":{"type":"table","dt":0.02,"v":[0,1,0]},"h":{"type":"table","t":[0,0.1],"v":[0,1],"after":0},
			"s":{"type":"harmonic","frequency":3},"r":{"type":"ramp","t0":0,"t1":1}`
			text = strings.Replace(text, `"fx":4`, `"fx":4,"function":"h"`, 1)
		}
		if strings.Contains(an, "modal\",\"modes\":4") {
			out = `"output":{"stations":12`
		}
		bases = append(bases, strings.Replace(text, `"output":{"stations":12`, out, 1))
	}
	shells := `{"problem":"structural","elemType":"SHELL3D","nodes":[[0,0,0],[1,0,0],[1,1,0.2],[0,1,0],[2,0,0]],"elements":[[0,1,2],[0,2,3],[0,1],[1,4]],
	"materials":{"m":{"E":1000,"rho":2,"alpha":1e-4}},"sections":{"s":{"t":0.1},"b":{"shape":{"tube":[0.1,0.01]}}},
	"properties":[{"elements":[0,1],"section":"s","orientation":[0,1,0]},{"elements":[2,3],"section":"b","elemType":"FRAME3D","offset":[0,0,-0.1]}],
	"supports":[{"nodes":{"y":1},"fix":"fixed"}],
	"loads":[{"elements":[0,1],"p":3},{"elements":0,"qx":1,"qz":2},{"boundary":{"x":1},"qy":2,"p":1},{"elements":1,"dT":4,"dTz":2},{"gravity":[0,0,-9]}]%s}`
	bases = append(bases, fmt.Sprintf(shells, ""), fmt.Sprintf(shells, `,"analysis":{"type":"modal","modes":3}`),
		fmt.Sprintf(shells, `,"analysis":{"type":"transient","dt":0.01,"steps":5},"output":{"fields":"last","history":[{"elements":0,"fields":["Mx","vonMisesBottom"]}]}`),
		`{"problem":"thermal","elemType":"SHELL3D","nodes":[[0,0,0],[1,0,0],[1,1,0]],"elements":[[0,1,2]],"materials":{"m":{"k":5}},"sections":{"s":{"t":0.1}},
		"loads":[{"elements":0,"h":2,"Tinf":3,"face":"top"},{"boundary":{"x":1},"q":4},{"boundary":{"x":1},"h":4,"Tinf":1}]}`)
	bases = append(bases,
		`{"problem":"thermal","elemType":"QU08","nodes":[[0,0],[1,0],[1,1],[0,1],[0.5,0],[1,0.5],[0.5,1],[0,0.5]],"elements":[[0,1,2,3,4,5,6,7]],"materials":{"m":{"k":5,"rho":1,"c":2}},
		"temperatures":[{"nodes":{"x":0},"T":2,"function":"f"}],"loads":[{"boundary":{"x":1},"h":2,"Tinf":3,"function":"f"}],"functions":{"f":{"type":"ramp"}},
		"analysis":{"type":"thermalTransient","dt":0.1,"steps":6,"T0":[{"nodes":"all","T":1}],"theta":0.5},"output":{"every":2,"fields":[0.1,0.5],"history":[{"nodes":1,"fields":["T"]}]}}`,
		`{"problem":"thermomechanical","elemType":"SHELL3D","nodes":[[0,0,0],[1,0,0],[1,1,0.2],[0,1,0],[2,0,0]],"elements":[[0,1,2],[0,2,3],[0,1],[1,4]],
		"materials":{"m":{"E":1000,"rho":2,"alpha":1e-4,"k":3,"c":2}},"sections":{"s":{"t":0.1},"b":{"shape":{"tube":[0.1,0.01]}}},
		"properties":[{"elements":[0,1],"section":"s"},{"elements":[2,3],"section":"b","elemType":"FRAME3D","offset":[0,0,-0.1]}],
		"supports":[{"nodes":{"y":1},"fix":"fixed"}],"temperatures":[{"nodes":0,"T":4}],"loads":[{"elements":0,"h":2,"Tinf":9},{"nodes":4,"fz":2,"function":"f"},{"elements":1,"dTz":2}],
		"functions":{"f":{"type":"step"}},"analysis":{"type":"thermomechanical","dt":0.1,"steps":5,"T0":1,"Tref":0,"mechanics":"dynamic","damping":{"rayleigh":{"alpha":1}},"base":{"direction":"x","function":"f"}},
		"output":{"fields":"last","history":[{"nodes":1,"fields":["T","ux"]},{"elements":2,"fields":["Mz"]}]}}`)
	for i, b := range bases {
		if _, err := SolveJSON(context.Background(), []byte(b), Options{}); err != nil {
			t.Fatalf("base %d: %v", i, err)
		}
	}
	junk := []any{nil, "x", "", -1.0, 1e9, 1e308, 0.0, 0.5, true, []any{}, map[string]any{}, []any{nil}, []any{"a", 1.0}, "all", "BAR02", "BAR03", "TR06", "SHELL3D", "thermal", "electrical"}
	var damage func(v any, p float64) any
	damage = func(v any, p float64) any {
		if rnd.Float64() < p {
			return junk[rnd.Intn(len(junk))]
		}
		switch x := v.(type) {
		case map[string]any:
			for k := range x {
				x[k] = damage(x[k], p)
				if rnd.Float64() < p/2 {
					delete(x, k)
				}
			}
		case []any:
			for i := range x {
				x[i] = damage(x[i], p)
			}
		}
		return v
	}
	solved := 0
	for i := 0; i < 30000; i++ {
		v, _ := decodeJSON([]byte(bases[i%len(bases)]))
		v = damage(v, []float64{0.005, 0.02, 0.08}[rnd.Intn(3)])
		text, _ := json.Marshal(v)
		func() {
			defer func() {
				if p := recover(); p != nil {
					t.Fatalf("panic %v with %s", p, text)
				}
			}()
			m, err := Parse(v)
			if err != nil {
				return
			}
			if i%25 == 0 {
				if x, err := ExportViewer(context.Background(), m, Options{MaxMemoryMB: 50}, map[string]any{"diagrams": []any{"N", "Mz", "My"}}); err == nil {
					if _, err := json.Marshal(x); err != nil {
						t.Fatalf("viewer: %v with %s", err, text)
					}
				}
			}
			r, err := Solve(context.Background(), m, Options{MaxMemoryMB: 50})
			if err != nil {
				return
			}
			solved++
			if _, err := json.Marshal(r); err != nil {
				t.Fatalf("%v with %s", err, text)
			}
		}()
	}
	if solved == 0 {
		t.Error("no model was solved")
	}
}
