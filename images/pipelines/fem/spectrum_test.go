package fem

import (
	"context"
	"fmt"
	"math"
	"strings"
	"testing"
)

// shearBuilding is a column of FRAME2D (without mass) with lumped masses m at its storeys: its modes are those of the
// masses on the bending of the column.
func shearBuilding(storeys int, analysis string) string {
	var nodes, elems, masses []string
	for i := 0; i <= storeys; i++ {
		nodes = append(nodes, fmt.Sprintf("[0,%d]", 3*i))
		if i > 0 {
			elems = append(elems, fmt.Sprintf("[%d,%d]", i-1, i))
			masses = append(masses, fmt.Sprintf(`{"nodes":%d,"m":%d}`, i, 10000*i))
		}
	}
	return fmt.Sprintf(`{"problem":"structural","elemType":"FRAME2D","nodes":[%s],"elements":[%s],
		"materials":{"m":{"E":2e11,"rho":1e-6}},"sections":{"s":{"A":0.02,"Iz":2e-4}},
		"supports":[{"nodes":0,"fix":"fixed"}],"masses":[%s],"analysis":%s}`, strings.Join(nodes, ","), strings.Join(elems, ","),
		strings.Join(masses, ","), analysis)
}

// One mass on a column: the peak displacement Sa/ω², the base shear m·Sa and the moment at the base m·Sa·H.
func TestSpectrumOneMode(t *testing.T) {
	r := solve(t, shearBuilding(1, `{"type":"spectrum","modes":1,"spectrum":[[0,3],[10,3]]}`))
	w := r.Modes[0].Omega
	near(t, "displacement", r.Nodes["ux"][1], 3/(w*w), 1e-9)
	near(t, "base shear", r.Spectrum.BaseShear["x"], 10000*3, 1e-9)
	near(t, "reaction", r.Reactions["fx"]["0"], 10000*3, 1e-9)
	near(t, "moment", r.Reactions["mz"]["0"], 10000*3*3, 1e-9)
	near(t, "peak moment", math.Abs(r.Summary.Max["Mz"].Value), 10000*3*3, 1e-9)
	near(t, "mass ratio", r.Spectrum.MassRatio["x"], 1, 1e-9)
	if len(r.Warnings) > 0 {
		t.Errorf("warnings %v", r.Warnings)
	}
}

// Three storeys: the top displacement is the CQC (and SRSS) of the modes, computed from their periods and
// participations; with all of them the base shear is that of each mode's effective mass.
func TestSpectrumCombinations(t *testing.T) {
	table := `[[0,2],[0.2,5],[0.5,5],[2,1.25],[10,0.25]]`
	sa := func(T float64) float64 {
		v, _ := interpolate([][2]float64{{0, 2}, {0.2, 5}, {0.5, 5}, {2, 1.25}, {10, 0.25}}, T)
		return v
	}
	for _, rule := range []string{"CQC", "SRSS"} {
		r := solve(t, shearBuilding(3, fmt.Sprintf(`{"type":"spectrum","modes":3,"spectrum":%s,"modalCombination":"%s","damping":0.05}`, table, rule)))
		var y []float64
		var w []float64
		shear := 0.0
		for _, md := range r.Modes {
			T := 2 * math.Pi / md.Omega
			g := md.Participation["x"]
			y = append(y, g*sa(T)/(md.Omega*md.Omega)*md.Shape["ux"][3])
			w = append(w, md.Omega)
			shear += sq(g * g * sa(T))
		}
		want := 0.0
		for i := range y {
			for j := range y {
				rho := 0.0
				if i == j {
					rho = 1
				} else if rule == "CQC" {
					rho = cqc(w[i], w[j], 0.05)
				}
				want += rho * y[i] * y[j]
			}
		}
		near(t, rule+" top", r.Nodes["ux"][3], math.Sqrt(want), 1e-9)
		if rule == "SRSS" {
			near(t, "SRSS base shear", r.Spectrum.BaseShear["x"], math.Sqrt(shear), 1e-9)
		}
		near(t, rule+" mass ratio", r.Spectrum.MassRatio["x"], 1, 1e-9)
	}
	// one mode of three: too little of the mass, a warning
	r := solve(t, shearBuilding(3, `{"type":"spectrum","modes":1,"spectrum":`+table+`}`))
	if !strings.Contains(strings.Join(r.Warnings, " "), "90 %") {
		t.Errorf("warnings %v", r.Warnings)
	}
	// CQC: the correlation of two modes of the same frequency is 1, of far ones nearly 0
	near(t, "same", cqc(10, 10, 0.05), 1, 1e-12)
	if v := cqc(10, 30, 0.05); v > 0.01 {
		t.Errorf("far modes %g", v)
	}
}

// The spectrum of EN 1998-1: elastic, of design and vertical.
func TestSpectrumEC8(t *testing.T) {
	e := &ec8Spec{ag: 2, s: 1.15, tb: 0.2, tc: 0.6, td: 2, avg: 1.8, beta: 0.2}
	near(t, "plateau", e.sa(0.4, 0.05, false), 2*1.15*2.5, 1e-12)
	near(t, "T = 0", e.sa(0, 0.05, false), 2*1.15, 1e-12)
	near(t, "TC–TD", e.sa(1, 0.05, false), 2*1.15*2.5*0.6, 1e-12)
	near(t, "beyond TD", e.sa(3, 0.05, false), 2*1.15*2.5*0.6*2/9, 1e-12)
	near(t, "damping 2 %", e.sa(0.4, 0.02, false), 2*1.15*2.5*math.Sqrt(10.0/7), 1e-12)
	near(t, "vertical", e.sa(0.1, 0.05, true), 1.8*3, 1e-12)
	e.q, e.qv = 3, 1.5
	near(t, "design plateau", e.sa(0.4, 0.05, false), 2*1.15*2.5/3, 1e-12)
	near(t, "design floor", e.sa(8, 0.05, false), 0.2*2, 1e-12)
	// read from the model: type 1, ground C, importance 1.2
	r := solve(t, shearBuilding(1, `{"type":"spectrum","modes":1,"spectrum":{"ec8":{"ag":1.6,"ground":"C","importance":1.2}}}`))
	T := 2 * math.Pi / r.Modes[0].Omega
	want := (&ec8Spec{ag: 1.6 * 1.2, s: 1.15, tb: 0.2, tc: 0.6, td: 2}).sa(T, 0.05, false)
	near(t, "Sa of the model", r.Spectrum.Modes[0].Sa["x"], want, 1e-12)
	near(t, "its base shear", r.Spectrum.BaseShear["x"], 10000*want, 1e-9)
}

// Two directions: a column of FRAME3D whose section is turned 45° (Iy ≠ Iz), so that each direction excites both of its
// modes, with a mass on top: the moments at its base of x and y alone combined by SRSS or by the 30 % rule.
func TestSpectrumDirections(t *testing.T) {
	model := func(dirs, rule string) string {
		return fmt.Sprintf(`{"problem":"structural","elemType":"FRAME3D","nodes":[[0,0,0],[0,0,3]],"elements":[[0,1]],
			"materials":{"m":{"E":2e11,"G":8e10,"rho":1e-6}},"sections":{"s":{"A":0.02,"Iz":2e-4,"Iy":0.5e-4,"J":3e-4}},
			"properties":[{"elements":0,"orientation":[1,1,0]}],
			"supports":[{"nodes":0,"fix":"fixed"}],"masses":[{"nodes":1,"m":10000,"J":[1,1,1]}],
			"analysis":{"type":"spectrum","modes":4,"spectrum":[[0,1],[0.5,5],[10,0.5]],"directions":%s,"directionCombination":"%s"}}`, dirs, rule)
	}
	x := solve(t, model(`{"x":1}`, "SRSS"))
	y := solve(t, model(`{"y":0.8}`, "SRSS"))
	for _, name := range []string{"mx", "my"} {
		a, b := x.Reactions[name]["0"], y.Reactions[name]["0"]
		if !(a > 0 && b > 0) {
			t.Fatalf("%s: x %g, y %g: both directions should excite it", name, a, b)
		}
		near(t, "SRSS "+name, solve(t, model(`{"x":1,"y":0.8}`, "SRSS")).Reactions[name]["0"], math.Hypot(a, b), 1e-9)
		near(t, "30 % "+name, solve(t, model(`{"x":1,"y":0.8}`, "30%")).Reactions[name]["0"], math.Max(a+0.3*b, b+0.3*a), 1e-9)
	}
}

func TestSpectrumErrorsViewer(t *testing.T) {
	for _, c := range []struct{ analysis, want string }{
		{`{"type":"spectrum"}`, "spectrum: is required"},
		{`{"type":"spectrum","spectrum":[[0,1]]}`, "at least two rows"},
		{`{"type":"spectrum","spectrum":[[1,1],[0,2]]}`, "T growing"},
		{`{"type":"spectrum","spectrum":{"ec8":{"ground":"C"}}}`, "ag"},
		{`{"type":"spectrum","spectrum":{"ec8":{"ag":1,"q":3}},"damping":0.02}`, "5 % damping"},
		{`{"type":"spectrum","spectrum":[[0,1],[1,1]],"geometry":"nonlinear"}`, "applies to the static and transient"},
		{`{"type":"spectrum","spectrum":[[0,1],[1,1]],"directions":{"x":0}}`, "excites no direction"},
	} {
		_, err := ParseJSON([]byte(shearBuilding(1, c.analysis)))
		if err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%s: %v, want %q", c.analysis, err, c.want)
		}
	}
	m, err := ParseJSON([]byte(strings.Replace(shearBuilding(2, `{"type":"spectrum","modes":2,"spectrum":[[0,3],[10,3]]}`),
		`"masses"`, `"loads":[{"nodes":2,"fx":1}],"masses"`, 1)))
	if err != nil {
		t.Fatal(err)
	}
	x, err := ExportViewer(context.Background(), m, Options{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(strings.Join(x.Result.Warnings, " "), "not taken") {
		t.Errorf("warnings %v", x.Result.Warnings)
	}
}
