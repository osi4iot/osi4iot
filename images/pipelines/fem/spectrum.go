package fem

import (
	"context"
	"fmt"
	"math"
	"sort"
)

// The response spectrum analysis (fem/FORMAT.md §6.6): the modes of the structure, each excited by the acceleration
// of the ground that the spectrum gives at its period, Sa(T), in each direction of the earthquake: the peak response
// of mode i to a direction d is φᵢ·Γᵢd·Sa(Tᵢ)/ωᵢ², with the modes normalised to the mass and Γᵢd = φᵢᵀ·M·r_d their
// participation. The peaks of each result (displacements, reactions, internal forces, stresses) are combined over the
// modes by CQC (A. Der Kiureghian, 1981: Σᵢ Σⱼ ρᵢⱼ·Rᵢ·Rⱼ, ρ of equal damping) or SRSS, and over the directions by SRSS
// or the 30 % rule (EN 1998-1 §4.3.3.5.2). The values combined are magnitudes, without a sign. The spectrum is a table
// of Sa against T or that of EN 1998-1 §3.2.2: elastic, with the correction η of the damping, or for design, with the
// behaviour factor q; vertical (§3.2.2.3) along the vertical (z in 3D, y in 2D).

// spectrumSpec is the analysis as read.
type spectrumSpec struct {
	table, vertical [][2]float64 // [T, Sa]
	ec8             *ec8Spec
	dirs            [3]float64 // the factor of each direction of the earthquake
	modal           string     // CQC or SRSS
	directions      string     // SRSS or 30%
	xi              float64
}

// ec8Spec is the spectrum of EN 1998-1 §3.2.2.
type ec8Spec struct {
	ag, s, tb, tc, td float64 // horizontal
	q, qv, beta       float64 // design: the behaviour factors (horizontal, vertical); 0 elastic
	avg               float64 // the vertical ground acceleration (§3.2.2.3)
	kind              int
	ground            string
}

// ec8Ground are S, TB, TC, TD of the ground types for the spectra of type 1 and 2 (EN 1998-1, tables 3.2 and 3.3).
var ec8Ground = map[int]map[string][4]float64{
	1: {"A": {1.0, 0.15, 0.4, 2.0}, "B": {1.2, 0.15, 0.5, 2.0}, "C": {1.15, 0.20, 0.6, 2.0}, "D": {1.35, 0.20, 0.8, 2.0}, "E": {1.4, 0.15, 0.5, 2.0}},
	2: {"A": {1.0, 0.05, 0.25, 1.2}, "B": {1.35, 0.05, 0.25, 1.2}, "C": {1.5, 0.10, 0.25, 1.2}, "D": {1.8, 0.10, 0.30, 1.2}, "E": {1.6, 0.05, 0.25, 1.2}},
}

// sa is the spectral acceleration of a period: elastic (η from the damping) or of design.
func (e *ec8Spec) sa(T, xi float64, vertical bool) float64 {
	a, s, tb, tc, td, q, top := e.ag, e.s, e.tb, e.tc, e.td, e.q, 2.5
	if vertical {
		a, s, tb, tc, td, q, top = e.avg, 1, 0.05, 0.15, 1.0, e.qv, 3.0
	}
	if q > 0 { // design (§3.2.2.5): no η, the floor β·ag
		var v float64
		switch {
		case T <= tb:
			v = a * s * (2.0/3 + T/tb*(top/q-2.0/3))
		case T <= tc:
			v = a * s * top / q
		case T <= td:
			v = math.Max(a*s*top/q*tc/T, e.beta*a)
		default:
			v = math.Max(a*s*top/q*tc*td/(T*T), e.beta*a)
		}
		return v
	}
	eta := math.Max(0.55, math.Sqrt(10/(5+100*xi)))
	switch {
	case T <= tb:
		return a * s * (1 + T/tb*(eta*top-1))
	case T <= tc:
		return a * s * eta * top
	case T <= td:
		return a * s * eta * top * tc / T
	}
	return a * s * eta * top * tc * td / (T * T)
}

// interpolate reads a table [T, Sa] linearly, its ends beyond it; out tells whether T was beyond it.
func interpolate(t [][2]float64, T float64) (v float64, out bool) {
	if T <= t[0][0] {
		return t[0][1], T < t[0][0]
	}
	for i := 1; i < len(t); i++ {
		if T <= t[i][0] {
			a, b := t[i-1], t[i]
			return a[1] + (b[1]-a[1])*(T-a[0])/(b[0]-a[0]), false
		}
	}
	return t[len(t)-1][1], true
}

// at is Sa of a period along a direction.
func (sp *spectrumSpec) at(T float64, vertical bool) (float64, bool) {
	if sp.ec8 != nil {
		return sp.ec8.sa(T, sp.xi, vertical), false
	}
	if vertical && sp.vertical != nil {
		return interpolate(sp.vertical, T)
	}
	return interpolate(sp.table, T)
}

func readSpectrumTable(a *object, key string) [][2]float64 {
	rows, ok := a.get(key).([]any)
	if !ok || len(rows) < 2 {
		a.fail(key, "must be a table of at least two rows [T, Sa] (s, m/s²), or {\"ec8\": {…}}")
		return nil
	}
	var out [][2]float64
	for i, row := range rows {
		v, ok := toVector(row)
		if !ok || len(v) != 2 || v[0] < 0 || v[1] < 0 || (i > 0 && v[0] <= out[i-1][0]) {
			a.fail(key, "row %d must be [T, Sa], not negative, with T growing", i)
			return nil
		}
		out = append(out, [2]float64{v[0], v[1]})
	}
	return out
}

// readSpectrum reads the analysis.
func (m *Model) readSpectrum(a *object) {
	d := &m.dyn
	if d.modes == 0 {
		d.modes = 12
	}
	sp := &spectrumSpec{xi: 0.05}
	d.spectrum = sp
	if a.has("damping") {
		v, ok := a.num("damping")
		if !ok || v < 0 || v >= 1 {
			a.fail("damping", "is the ratio of the critical damping of every mode, from 0 to 1 (0.05: 5 %%)")
		}
		sp.xi = v
	}
	switch v := a.get("spectrum").(type) {
	case nil:
		a.fail("spectrum", "is required: a table [[T, Sa], …] (s, m/s²) or {\"ec8\": {ag, ground, type, q, …}}")
	case []any:
		sp.table = readSpectrumTable(a, "spectrum")
	case map[string]any:
		o := newObject(a.at("spectrum"), v, a.e)
		if !o.has("ec8") {
			o.fail("ec8", "is required: {ag, ground, type, q, importance, beta, qVertical}")
		} else {
			sp.ec8 = readEC8(newObject(o.at("ec8"), o.get("ec8"), o.e), sp.xi)
		}
		o.done()
	default:
		a.fail("spectrum", "must be a table [[T, Sa], …] or {\"ec8\": {…}}")
	}
	if a.has("verticalSpectrum") {
		if sp.ec8 != nil {
			a.fail("verticalSpectrum", "the spectrum of EN 1998-1 has its own vertical one")
		} else {
			sp.vertical = readSpectrumTable(a, "verticalSpectrum")
		}
	}
	sp.dirs[0] = 1
	if a.has("directions") {
		sp.dirs = [3]float64{}
		o := newObject(a.at("directions"), a.get("directions"), a.e)
		for c, name := range []string{"x", "y", "z"}[:m.Dim] {
			if v, ok := o.num(name); ok {
				if v < 0 {
					o.fail(name, "must not be negative")
				}
				sp.dirs[c] = v
			}
		}
		o.done()
		if sp.dirs == ([3]float64{}) {
			a.fail("directions", "excites no direction: {\"x\": 1, \"y\": 1}")
		}
	}
	sp.modal = a.oneOf("modalCombination", "CQC", "CQC", "SRSS")
	sp.directions = a.oneOf("directionCombination", "SRSS", "SRSS", "30%")
}

func readEC8(o *object, xi float64) *ec8Spec {
	defer o.done()
	e := &ec8Spec{beta: 0.2}
	agR, ok := o.num("ag")
	if !ok || !(agR > 0) {
		o.fail("ag", "is required: the reference peak ground acceleration on ground A, m/s² (0.16 g = 1.57)")
	}
	e.ag = agR * o.numOr("importance", 1)
	e.kind = int(o.numOr("type", 1))
	if e.kind != 1 && e.kind != 2 {
		o.fail("type", "is 1 (large earthquakes, Ms > 5.5) or 2")
		e.kind = 1
	}
	e.ground = o.oneOf("ground", "A", "A", "B", "C", "D", "E")
	g := ec8Ground[e.kind][e.ground]
	e.s, e.tb, e.tc, e.td = g[0], g[1], g[2], g[3]
	e.avg = 0.9 * e.ag
	if e.kind == 2 {
		e.avg = 0.45 * e.ag
	}
	if o.has("q") {
		e.q = o.numOr("q", 1)
		if e.q < 1 {
			o.fail("q", "the behaviour factor is at least 1")
		}
		e.qv = math.Min(e.q, 1.5)
		if o.has("qVertical") {
			e.qv = o.numOr("qVertical", 1)
		}
		e.beta = o.numOr("beta", 0.2)
		if xi != 0.05 {
			o.e.add(o.path, "the design spectrum (with q) is for 5 %% damping: leave damping out")
		}
	} else if o.has("qVertical") || o.has("beta") {
		o.fail("q", "qVertical and beta are of the design spectrum, which needs q")
	}
	return e
}

// cqc is the correlation of two modes of the same damping (Der Kiureghian).
func cqc(wi, wj, xi float64) float64 {
	r := wj / wi
	return 8 * xi * xi * (1 + r) * math.Pow(r, 1.5) / (sq(1-r*r) + 4*xi*xi*r*sq(1+r))
}

// SpectrumResult is the response spectrum of each mode and the base shear.
type SpectrumResult struct {
	Modes                []SpectrumMode     `json:"modes"`
	BaseShear            map[string]float64 `json:"baseShear"` // the combined force of the ground along each direction excited
	MassRatio            map[string]float64 `json:"massRatio"` // the share of the mass of the modes along each direction
	ModalCombination     string             `json:"modalCombination"`
	DirectionCombination string             `json:"directionCombination"`
	Damping              float64            `json:"damping"`
	Directions           map[string]float64 `json:"directions"`
}

// SpectrumMode is a mode in the spectrum: its period, the spectral acceleration and the base shear of each direction.
type SpectrumMode struct {
	Mode      int                `json:"mode"`
	Period    float64            `json:"period"`
	Sa        map[string]float64 `json:"Sa"`
	BaseShear map[string]float64 `json:"baseShear"`
}

func (s *system) spectrumAnalysis(ctx context.Context) (*Result, error) {
	m := s.m
	sp := m.dyn.spectrum
	k, mass := s.matrices()
	pairs, err := s.eigen(ctx, k, mass, m.dyn.modes)
	if err != nil {
		return nil, err
	}
	modal := s.emptyResult()
	s.addModes(modal, pairs)
	names := []string{"x", "y", "z"}[:m.Dim]
	up := m.Dim - 1 // the vertical
	s.clearLoads()
	var template *Result
	var vals [][]float64
	var used []int
	for i, p := range pairs {
		if p.rigid {
			continue
		}
		clear(s.u)
		phi := globalCopy(s.skew, p.phi)
		for e, d := range s.dofOf {
			s.u[d] = phi[e]
		}
		r := s.result()
		if template == nil {
			template = r
		}
		vals = append(vals, flattenResult(template, r))
		used = append(used, i)
		if len(vals)*len(vals[0]) > 50_000_000 {
			return nil, &SolveError{"the modes and the results are too many to be combined: fewer modes or a coarser model"}
		}
	}
	if template == nil {
		return nil, &SolveError{"the structure has no elastic modes to excite"}
	}
	out := &SpectrumResult{BaseShear: map[string]float64{}, MassRatio: map[string]float64{}, ModalCombination: sp.modal,
		DirectionCombination: sp.directions, Damping: sp.xi, Directions: map[string]float64{}}
	beyond := false
	// the amplitude of each mode used in each direction excited
	amp := make([][3]float64, len(used))
	shear := make([][3]float64, len(used))
	for a, i := range used {
		md := modal.Modes[i]
		row := SpectrumMode{Mode: i + 1, Period: 2 * math.Pi / md.Omega, Sa: map[string]float64{}, BaseShear: map[string]float64{}}
		for c, name := range names {
			if sp.dirs[c] == 0 {
				continue
			}
			sa, out := sp.at(row.Period, c == up && m.Dim > 1)
			beyond = beyond || out
			g := md.Participation[name]
			amp[a][c] = sp.dirs[c] * g * sa / (md.Omega * md.Omega)
			shear[a][c] = sp.dirs[c] * g * g * sa
			row.Sa[name], row.BaseShear[name] = sa, shear[a][c]
		}
		out.Modes = append(out.Modes, row)
	}
	s.peaks = amp
	rho := make([][]float64, len(used))
	for a, i := range used {
		rho[a] = make([]float64, len(used))
		for b, j := range used {
			switch {
			case a == b:
				rho[a][b] = 1
			case sp.modal == "CQC":
				rho[a][b] = cqc(pairs[i].omega(), pairs[j].omega(), sp.xi)
			}
		}
	}
	combine := func(y []float64) float64 {
		sum := 0.0
		for a := range y {
			if y[a] == 0 {
				continue
			}
			for b := range y {
				sum += rho[a][b] * y[a] * y[b]
			}
		}
		return math.Sqrt(math.Max(0, sum))
	}
	var excited []int
	for c := range names {
		if sp.dirs[c] != 0 {
			excited = append(excited, c)
			out.Directions[names[c]] = sp.dirs[c]
		}
	}
	directions := func(byDir []float64) float64 {
		if sp.directions == "SRSS" {
			sum := 0.0
			for _, v := range byDir {
				sum += v * v
			}
			return math.Sqrt(sum)
		}
		best := 0.0
		for i := range byDir {
			v := byDir[i]
			for j := range byDir {
				if j != i {
					v += 0.3 * byDir[j]
				}
			}
			best = math.Max(best, v)
		}
		return best
	}
	n := len(vals[0])
	combined := make([]float64, n)
	y := make([]float64, len(used))
	byDir := make([]float64, len(excited))
	for v := range n {
		for e, c := range excited {
			for a := range used {
				y[a] = amp[a][c] * vals[a][v]
			}
			byDir[e] = combine(y)
		}
		combined[v] = directions(byDir)
	}
	for _, c := range excited {
		for a := range used {
			y[a] = shear[a][c]
		}
		out.BaseShear[names[c]] = combine(y)
		ratio := 0.0
		for _, md := range modal.Modes {
			ratio += md.Ratio[names[c]]
		}
		out.MassRatio[names[c]] = ratio
	}
	r := template
	assignResult(r, combined)
	r.Analysis, r.Hinges = "spectrum", nil
	if r.Elements != nil {
		r.Elements.Extremes = nil
	}
	if r.Shells != nil { // the stresses of the plies go by sign: not combined
		r.Shells.Plies = nil
	}
	r.repeak()
	r.Summary.Applied, r.Summary.Equilibrium, r.Summary.Springs = nil, 0, nil
	r.Modes, r.TotalMass, r.RigidBodyModes = modal.Modes, modal.TotalMass, modal.RigidBodyModes
	r.Summary.Modes = modal.Summary.Modes
	r.Warnings = modal.Warnings
	r.Spectrum = out
	for _, c := range excited {
		if ratio := out.MassRatio[names[c]]; ratio < 0.9 {
			r.Warnings = append(r.Warnings, fmt.Sprintf("the modes have %.0f %% of the mass along %s (EN 1998-1 §4.3.3.3.1 asks for 90 %%): more modes", 100*ratio, names[c]))
		}
	}
	if beyond {
		r.Warnings = append(r.Warnings, "some periods are beyond the table of the spectrum: its end values were taken")
	}
	if m.hasLoads() {
		r.Warnings = append(r.Warnings, "the loads of the model are not taken by the response spectrum analysis: combine its results with those of a static analysis")
	}
	return r, nil
}

// hasLoads tells whether the model has loads.
func (m *Model) hasLoads() bool {
	return m.loadCount > 0
}

// walkResult visits the values of a result t and the same of o (0 where o lacks them): nodes, reactions, the forces
// of bars, shells and the points of the continuum.
func walkResult(t, o *Result, f func(t *float64, o float64)) {
	list := func(tv, ov []float64) {
		for i := range tv {
			x := 0.0
			if i < len(ov) {
				x = ov[i]
			}
			f(&tv[i], x)
		}
	}
	table := func(tv, ov [][]float64) {
		for i := range tv {
			var row []float64
			if i < len(ov) {
				row = ov[i]
			}
			list(tv[i], row)
		}
	}
	pointers := func(tv, ov []*float64) {
		for i := range tv {
			if tv[i] == nil {
				continue
			}
			x := 0.0
			if i < len(ov) && ov[i] != nil {
				x = *ov[i]
			}
			f(tv[i], x)
		}
	}
	mapList := func(tv, ov map[string][]float64) {
		for _, k := range keysOf(tv) {
			list(tv[k], ov[k])
		}
	}
	mapMap := func(tv, ov map[string]map[string]float64) {
		for _, k := range keysOf(tv) {
			byNode := tv[k]
			for _, n := range keysOf(byNode) {
				v := byNode[n]
				f(&v, ov[k][n])
				byNode[n] = v
			}
		}
	}
	mapList(t.Nodes, o.Nodes)
	mapMap(t.Reactions, o.Reactions)
	mapMap(t.LocalReactions, o.LocalReactions)
	mapMap(t.SpringReactions, o.SpringReactions)
	if t.Summary != nil && o.Summary != nil {
		for _, k := range keysOf(t.Summary.Reactions) {
			v := t.Summary.Reactions[k]
			f(&v, o.Summary.Reactions[k])
			t.Summary.Reactions[k] = v
		}
	}
	if e := t.Elements; e != nil && o.Elements != nil {
		oe := o.Elements
		for _, pair := range [][2][][]float64{{e.N, oe.N}, {e.Vy, oe.Vy}, {e.Vz, oe.Vz}, {e.T, oe.T}, {e.My, oe.My}, {e.Mz, oe.Mz},
			{e.Ux, oe.Ux}, {e.Uy, oe.Uy}, {e.Uz, oe.Uz}, {e.Rx, oe.Rx}} {
			table(pair[0], pair[1])
		}
		pointers(e.Stress, oe.Stress)
		pointers(e.Strain, oe.Strain)
	}
	for _, k := range keysOf(t.Gauss) {
		table(t.Gauss[k], o.Gauss[k])
	}
	if sh := t.Shells; sh != nil && o.Shells != nil {
		os := o.Shells
		for _, pair := range [][2][][]float64{{sh.Nx, os.Nx}, {sh.Ny, os.Ny}, {sh.Nxy, os.Nxy}, {sh.Mx, os.Mx}, {sh.My, os.My}, {sh.Mxy, os.Mxy}} {
			table(pair[0], pair[1])
		}
		pointers(sh.Qx, os.Qx)
		pointers(sh.Qy, os.Qy)
		for _, pair := range [][2]*ShellStress{{sh.Top, os.Top}, {sh.Mid, os.Mid}, {sh.Bottom, os.Bottom}} {
			if pair[0] == nil || pair[1] == nil {
				continue
			}
			a, b := pair[0], pair[1]
			table(a.Sxx, b.Sxx)
			table(a.Syy, b.Syy)
			table(a.Sxy, b.Sxy)
			table(a.VonMises, b.VonMises)
			table(a.Smoothed, b.Smoothed)
		}
		for c := range sh.smooth {
			table(sh.smooth[c], os.smooth[c])
		}
		for c := range sh.smoothQ {
			table(sh.smoothQ[c], os.smoothQ[c])
		}
	}
}

func keysOf[V any](m map[string]V) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// flattenResult lists the values of o in the order of t.
func flattenResult(t, o *Result) []float64 {
	var out []float64
	walkResult(t, o, func(_ *float64, v float64) { out = append(out, v) })
	return out
}

// assignResult puts values in the order of walkResult into r.
func assignResult(r *Result, vals []float64) {
	i := 0
	walkResult(r, r, func(t *float64, _ float64) {
		*t = vals[i]
		i++
	})
}

// repeak finds the peaks of the summary again from the values of the result.
func (r *Result) repeak() {
	r.Summary.Max, r.Summary.Range = map[string]Peak{}, map[string]Range{}
	for _, name := range keysOf(r.Nodes) {
		for i, v := range r.Nodes[name] {
			node := i
			r.peak(name, v, Peak{Node: &node})
		}
	}
	if e := r.Elements; e != nil {
		for _, f := range []struct {
			name string
			v    [][]float64
		}{{"N", e.N}, {"Vy", e.Vy}, {"Vz", e.Vz}, {"T", e.T}, {"My", e.My}, {"Mz", e.Mz}} {
			for k, row := range f.v {
				for j, v := range row {
					elem := k
					p := Peak{Element: &elem}
					if k < len(e.X) && j < len(e.X[k]) {
						x := e.X[k][j]
						p.X = &x
					}
					r.peak(f.name, v, p)
				}
			}
		}
	}
	for _, name := range keysOf(r.Gauss) {
		for k, row := range r.Gauss[name] {
			for _, v := range row {
				elem := k
				r.peak(name, v, Peak{Element: &elem})
			}
		}
	}
	if sh := r.Shells; sh != nil {
		for c, v := range [6][][]float64{sh.Nx, sh.Ny, sh.Nxy, sh.Mx, sh.My, sh.Mxy} {
			for k, row := range v {
				for _, x := range row {
					elem := k
					r.peak("shell "+shellNames[c], x, Peak{Element: &elem})
				}
			}
		}
		for _, st := range []*ShellStress{sh.Top, sh.Bottom} {
			if st == nil {
				continue
			}
			for k, row := range st.VonMises {
				for _, x := range row {
					elem := k
					r.peak("shell vonMises", x, Peak{Element: &elem})
				}
			}
		}
	}
}
