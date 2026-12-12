package fem

import (
	"encoding/json"
	"math"
	"slices"
	"strconv"
	"testing"
	"time"
)

// crushedRing is the right half of a steel tube (plane strain, QU09, two elements across its wall) crushed by δ between
// two rigid plates (all their nodes held, the top ones moved down), its inner surface in self contact, the outer one
// against the plates, elastic-plastic with a little hardening, geometry nonlinear, by arc length: the example "Self
// contact" of the examples of go.fem. It gives the model and the nodes of the top and of the bottom plate.
func crushedRing(R, t, crush float64) (model map[string]any, top, bottom []int) {
	const nr, ne, W, H, nx = 2, 24, 1.8, 0.01, 8
	m := 2 * ne
	at := func(i, k int) int { return i*(m+1) + k }
	var nodes [][]float64
	for i := 0; i <= 2*nr; i++ {
		r := R - t/2 + t*float64(i)/(2*nr)
		for k := 0; k <= m; k++ {
			a := -math.Pi/2 + math.Pi*float64(k)/float64(m)
			x := r * math.Cos(a)
			if k == 0 || k == m {
				x = 0
			}
			nodes = append(nodes, []float64{x, r * math.Sin(a)})
		}
	}
	var elements [][]int
	for i := 0; i < 2*nr; i += 2 {
		for k := 0; k < m; k += 2 {
			elements = append(elements, []int{at(i, k), at(i+2, k), at(i+2, k+2), at(i, k+2), at(i+1, k), at(i+2, k+1), at(i+1, k+2), at(i, k+1), at(i+1, k+1)})
		}
	}
	tube := indexRange(0, len(elements))
	plate := func(y0 float64) (els, all []int) {
		first := len(nodes)
		for j := 0; j <= 2; j++ {
			for i := 0; i <= 2*nx; i++ {
				nodes = append(nodes, []float64{W * R * float64(i) / (2 * nx), y0 + H*float64(j)/2})
			}
		}
		id := func(i, j int) int { return first + j*(2*nx+1) + i }
		for i := 0; i < 2*nx; i += 2 {
			els = append(els, len(elements))
			elements = append(elements, []int{id(i, 0), id(i+2, 0), id(i+2, 2), id(i, 2), id(i+1, 0), id(i+2, 1), id(i+1, 2), id(i, 1), id(i+1, 1)})
		}
		return els, indexRange(first, len(nodes))
	}
	topEls, topNodes := plate(R + t/2)
	bottomEls, bottomNodes := plate(-R - t/2 - H)
	var axis, inner, outer []int
	for i := 0; i <= 2*nr; i++ {
		axis = append(axis, at(i, 0), at(i, m))
	}
	for k := 0; k <= m; k++ {
		inner, outer = append(inner, at(0, k)), append(outer, at(2*nr, k))
	}
	const E = 200e9
	model = map[string]any{"problem": "structural", "elemType": "QU09", "planeType": "planeStrain",
		"nodes": nodes, "elements": elements,
		"materials": map[string]any{"steel": map[string]any{"E": E, "nu": 0.3, "fy": 250e6}},
		"sections":  map[string]any{"s": map[string]any{"t": 1}},
		"properties": []any{
			map[string]any{"elements": "tube", "material": "steel", "section": "s", "plasticity": map[string]any{"hardening": 0.005 * E}},
			map[string]any{"elements": "plates", "material": "steel", "section": "s"}},
		"sets":        map[string]any{"inner": inner, "outer": outer},
		"elementSets": map[string]any{"tube": tube, "top": topEls, "bottom": bottomEls, "plates": slices.Concat(topEls, bottomEls)},
		"supports": []any{
			map[string]any{"nodes": bottomNodes, "fix": []any{"ux", "uy"}},
			map[string]any{"nodes": topNodes, "fix": map[string]any{"ux": 0, "uy": -crush}},
			map[string]any{"nodes": axis, "fix": []any{"ux"}}},
		"contacts": []any{
			map[string]any{"slave": map[string]any{"elements": "tube", "boundary": "outer"}, "master": map[string]any{"elements": "top"}, "penalty": 1},
			map[string]any{"slave": map[string]any{"elements": "tube", "boundary": "outer"}, "master": map[string]any{"elements": "bottom"}, "penalty": 1},
			map[string]any{"self": map[string]any{"elements": "tube", "boundary": "inner"}, "penalty": 1}},
		"analysis": map[string]any{"type": "static", "geometry": "nonlinear", "increments": 30},
	}
	return model, topNodes, bottomNodes
}

// A tube crushed between two rigid plates (DeRuntz and Hodge, J. Appl. Mech. 1963) to 0.3 of its diameter: the force on
// the plates is near that of the rigid-plastic ring, P = 4·Mp/R / √(1 − (δ/D)²), Mp = (2/√3)·fy·t²/4 in plane strain (a
// little more: the hardening). Both plates press it, equal and opposite: the outer wall does not take the far plate,
// seen through the thin wall, for a penetration (the faces that touch face each other), and the scale of the
// equilibrium is not that of the plates, rigid (all their nodes held), as if they were strained by their motion. The
// animation of the path, from the solution kept, has the contact and the plastic strain in its frames.
func TestContactCrushedRing(t *testing.T) {
	const R, th, fy, crush = 0.05, 0.003, 250e6, 0.3
	model, top, bottom := crushedRing(R, th, crush*2*R)
	data, _ := json.Marshal(model)
	m, err := ParseJSON(data)
	if err != nil {
		t.Fatal(err)
	}
	begin := time.Now()
	r, err := Solve(t.Context(), m, Options{KeepForViewer: true})
	if err != nil {
		t.Fatal(err)
	}
	solved := time.Since(begin)
	if !r.Convergence.Converged {
		t.Fatalf("%+v %v", r.Convergence, r.Warnings)
	}
	sum := func(nodes []int) float64 {
		F := 0.0
		for _, k := range nodes {
			F += 2 * r.Reactions["fy"][strconv.Itoa(k)] // the whole tube: twice its half
		}
		return F
	}
	down, up := -sum(top), sum(bottom)
	near(t, "the plates, equal and opposite", down, up, 1e-6)
	Mp := 2 / math.Sqrt(3) * fy * th * th / 4
	if dh := 4 * Mp / R / math.Sqrt(1-crush*crush); down < dh || down > 1.3*dh {
		t.Errorf("force %g, DeRuntz–Hodge %g", down, dh)
	}
	if r.Contact.Pairs[0].Active == 0 || r.Contact.Pairs[1].Active == 0 || r.Contact.Pairs[2].Active != 0 {
		t.Errorf("pressing: %d on the top plate, %d on the bottom one, %d of the walls on each other",
			r.Contact.Pairs[0].Active, r.Contact.Pairs[1].Active, r.Contact.Pairs[2].Active)
	}
	if r.Plastic.YieldedPoints == 0 {
		t.Errorf("the hinges do not yield")
	}
	// the animation of the path, from the solution kept (not solved again)
	begin = time.Now()
	u, err := UpdateViewer(t.Context(), m, Options{}, map[string]any{"animation": map[string]any{"frames": 12}})
	if err != nil {
		t.Fatal(err)
	}
	if took := time.Since(begin); took > solved/2 {
		t.Errorf("the export took %v, the solution %v: it solved the model again", took, solved)
	}
	if u.Animation == nil || u.Animation.Kind != "path" || len(u.Animation.Loads) != 12 || u.Animation.Loads[11] != 1 {
		t.Fatalf("animation %+v", u.Animation)
	}
	fields := map[string]bool{}
	for _, f := range u.Fields {
		fields[f.ResultName] = true
	}
	for _, name := range []string{"Contact_Pressure", "Plastic_Strain", "Von_Mises"} {
		if !fields[name] {
			t.Errorf("the frames have no %s", name)
		}
	}
}
