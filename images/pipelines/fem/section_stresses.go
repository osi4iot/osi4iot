package fem

import (
	"context"
	"encoding/base64"
	"fmt"
	"math"
	"regexp"
	"strings"
)

// The stresses in cross sections of the frames and trusses of a static analysis, drawn for the viewer: each section
// is a mesh of its shape (rect, circle or tube) with the normal stress of the beam theory (Navier),
// σ = N/A − Mz·y/Iz + My·z/Iy, the shear stresses of the shear forces (Jourawski, along the local y and z) and of the
// torsion (Saint-Venant: Prandtl's series in a rectangle, T·r/J in a circle or a tube), and Von Mises,
// √(σ² + 3τ²). The section is at its point of the bar, in the axes of what ToViewer writes with the same plane, so a
// FEM model with the sections goes over the FEM model of the structure without moving it. See FORMAT.md, "Stresses
// in cross sections".

// SectionValues are the forces at a section and the extremes of its stresses.
type SectionValues struct {
	Name    string  `json:"name"`
	Element int     `json:"element"`
	At      float64 `json:"at"` // fraction of the length
	X       float64 `json:"x"`  // distance from the start of the bar
	N       float64 `json:"N"`
	Vy      float64 `json:"Vy"`
	Vz      float64 `json:"Vz"`
	T       float64 `json:"T"`
	My      float64 `json:"My"`
	Mz      float64 `json:"Mz"`
	// over the points of its mesh
	SigmaMin    float64 `json:"sigmaMin"`
	SigmaMax    float64 `json:"sigmaMax"`
	TauMax      float64 `json:"tauMax"`
	VonMisesMax float64 `json:"vonMisesMax"`
}

// SectionExport are the files of a FEM model with the sections, as those of ToViewer (SaveToSlide takes them), and
// the values of each section. Parts are the same sections as FEM models of their own, one each, with their legend
// next to them: SaveToSlide saves them so when there are several.
type SectionExport struct {
	GLB      string          `json:"glb"` // base64
	Results  *ViewerResults  `json:"results"`
	Layout   ViewerLayout    `json:"layout"`
	Sections []SectionValues `json:"sections"`
	Parts    []SectionPart   `json:"parts"`
}

// SectionPart is one section as a FEM model of its own.
type SectionPart struct {
	Name    string         `json:"name"`
	GLB     string         `json:"glb"` // base64
	Results *ViewerResults `json:"results"`
	Layout  ViewerLayout   `json:"layout"`
}

type sectionRequest struct {
	name    string
	element int
	at      float64
	// instead of element and at: a point of the bar
	point []float64
}

type sectionOptions struct {
	name      string
	plane     string
	divisions int
	flat      bool
	hasFlat   bool
	scale     float64
	offset    []float64
	ranges    map[string][]float64
}

var sectionName = regexp.MustCompile(`^[A-Za-z0-9_-]{1,60}$`)

const maxSections = 50

func readSectionRequests(v any, e *errorList) []sectionRequest {
	list, ok := v.([]any)
	path := func(i int) string { return fmt.Sprintf("sections[%d]", i) }
	if !ok {
		list, path = []any{v}, func(int) string { return "sections" }
	}
	if len(list) == 0 || len(list) > maxSections {
		e.add("sections", "must be a section {element, at, name} or a list of 1 to %d of them", maxSections)
		return nil
	}
	var out []sectionRequest
	names := map[string]bool{}
	for i, item := range list {
		o := newObject(path(i), item, e)
		if o.m == nil {
			continue
		}
		r := sectionRequest{element: -1, at: 0.5}
		switch {
		case o.has("point"):
			r.point = o.vector("point", 2, 3)
			if o.has("element") || o.has("at") {
				o.fail("point", "goes without element and at: it says both")
			}
		case !o.has("element"):
			o.fail("element", "is required (the number of the bar, from 0, with at), or point: a point of the bar")
		default:
			r.element = o.integer("element", -1, 0, math.MaxInt32)
		}
		if o.has("at") || r.point == nil {
			r.at = o.numOr("at", 0.5)
		}
		if r.at < 0 || r.at > 1 {
			o.fail("at", "must be between 0 and 1 (a fraction of the length of the bar)")
		}
		if r.name = o.str("name"); r.name != "" && !sectionName.MatchString(r.name) {
			o.fail("name", "must only have letters, digits, _ and - (60 at most)")
		}
		if r.name != "" {
			if names[r.name] {
				o.fail("name", "is that of another section")
			}
			names[r.name] = true
		}
		o.done()
		out = append(out, r)
	}
	return out
}

func readSectionOptions(v any, e *errorList) *sectionOptions {
	if v == nil {
		v = map[string]any{}
	}
	o := newObject("options", v, e)
	p := &sectionOptions{name: "section", divisions: 24, scale: 1, ranges: map[string][]float64{}}
	if o.m == nil {
		return p
	}
	if s := o.str("name"); s != "" {
		p.name = s
		if !sectionName.MatchString(s) {
			o.fail("name", "must only have letters, digits, _ and - (60 at most)")
		}
	}
	p.plane = o.oneOf("plane", "xz", "xy", "xz", "yz")
	p.divisions = o.integer("divisions", 24, 4, 100)
	if o.has("flat") {
		b, ok := o.get("flat").(bool)
		if !ok {
			o.fail("flat", "must be true or false")
		}
		p.flat, p.hasFlat = b, true
	}
	if o.has("scale") {
		p.scale = positive(o, "scale")
	}
	p.offset = o.vector("offset", 2, 3)
	if o.has("range") {
		c := newObject(o.at("range"), o.get("range"), e)
		for name := range c.m {
			if r := c.vector(name, 2); r != nil {
				if r[1] <= r[0] {
					c.fail(name, "must be [minimum, maximum]")
				}
				p.ranges[name] = r
			}
		}
	}
	o.done()
	return p
}

// sectionForces are the internal forces at a section: N and T, and the moments, are those of the face whose normal is
// the local x (the part after the section on the part before it); Vy and Vz act on the other face, so the shear
// stresses of the face add up to −Vy and −Vz (dMz/dx = Vy, dMy/dx = −Vz: bars.go recover).
type sectionForces struct{ N, Vy, Vz, T, My, Mz float64 }

// forcesAt reads the forces of a frame at x, exactly (the polynomials of its sub-elements); at a point load, those
// just before it.
func (b *frameBar) forcesAt(x float64) sectionForces {
	sub := b.subs[len(b.subs)-1]
	for _, s := range b.subs {
		if x <= s.x0+s.L*(1+1e-12) {
			sub = s
			break
		}
	}
	at := func(i int) float64 {
		if p := sub.fields.f[i]; p != nil {
			return p.at(math.Min(math.Max(x-sub.x0, 0), sub.L))
		}
		return 0
	}
	return sectionForces{N: at(0), Vy: at(1), Vz: at(2), T: at(3), My: at(4), Mz: at(5)}
}

// sectionShape is the geometry of a cross section, in its local y and z.
type sectionShape struct {
	kind      string
	b, h      float64 // rect: along z and along y
	r, ri     float64 // circle and tube: outer and inner radius
	A, Iy, Iz float64
	J         float64 // of Saint-Venant
	hy, hz    float64 // its sizes along y and z
}

func newSectionShape(sec *Section) (*sectionShape, bool) {
	s := &sectionShape{kind: sec.shape}
	switch sec.shape {
	case "rect":
		s.b, s.h = sec.dims[0], sec.dims[1]
		s.A, s.Iz, s.Iy = s.b*s.h, s.b*s.h*s.h*s.h/12, s.h*s.b*s.b*s.b/12
		a, c := math.Max(s.b, s.h), math.Min(s.b, s.h)
		sum := 0.0
		for n := 1; n <= 99; n += 2 {
			k := float64(n)
			sum += math.Tanh(k*math.Pi*a/(2*c)) / math.Pow(k, 5)
		}
		s.J = a * c * c * c * (1.0/3 - 64*c/(math.Pow(math.Pi, 5)*a)*sum)
		s.hy, s.hz = s.h, s.b
	case "circle", "tube":
		s.r = sec.dims[0] / 2
		if sec.shape == "tube" {
			s.ri = s.r - sec.dims[1]
		}
		s.A = math.Pi * (s.r*s.r - s.ri*s.ri)
		s.Iz = math.Pi * (math.Pow(s.r, 4) - math.Pow(s.ri, 4)) / 4
		s.Iy, s.J = s.Iz, 2*s.Iz
		s.hy, s.hz = 2*s.r, 2*s.r
	default:
		return nil, false
	}
	return s, true
}

// mesh gives the points (y, z) of the section and its triangles.
func (s *sectionShape) mesh(n int) (pts [][2]float64, tris [][3]int) {
	switch s.kind {
	case "rect":
		ny, nz := n, n
		if s.h >= s.b {
			nz = max(2, int(math.Round(float64(n)*s.b/s.h)))
		} else {
			ny = max(2, int(math.Round(float64(n)*s.h/s.b)))
		}
		for i := 0; i <= ny; i++ {
			for j := 0; j <= nz; j++ {
				pts = append(pts, [2]float64{-s.h/2 + s.h*float64(i)/float64(ny), -s.b/2 + s.b*float64(j)/float64(nz)})
			}
		}
		at := func(i, j int) int { return i*(nz+1) + j }
		for i := 0; i < ny; i++ {
			for j := 0; j < nz; j++ {
				tris = append(tris, [3]int{at(i, j), at(i+1, j), at(i+1, j+1)}, [3]int{at(i, j), at(i+1, j+1), at(i, j+1)})
			}
		}
	default:
		sectors := max(16, 2*n)
		var rings []float64
		if s.ri == 0 {
			pts = append(pts, [2]float64{0, 0})
			for i := 1; i <= n/2; i++ {
				rings = append(rings, s.r*float64(i)/float64(n/2))
			}
		} else {
			nt := min(max(2, int(math.Round(float64(n)*(s.r-s.ri)/s.r))), n/2)
			for i := 0; i <= nt; i++ {
				rings = append(rings, s.ri+(s.r-s.ri)*float64(i)/float64(nt))
			}
		}
		base := len(pts)
		for _, r := range rings {
			for k := range sectors {
				a := 2 * math.Pi * float64(k) / float64(sectors)
				pts = append(pts, [2]float64{r * math.Cos(a), r * math.Sin(a)})
			}
		}
		at := func(i, k int) int { return base + i*sectors + k%sectors }
		if s.ri == 0 {
			for k := range sectors {
				tris = append(tris, [3]int{0, at(0, k), at(0, k+1)})
			}
		}
		for i := 0; i+1 < len(rings); i++ {
			for k := range sectors {
				tris = append(tris, [3]int{at(i, k), at(i+1, k), at(i+1, k+1)}, [3]int{at(i, k), at(i+1, k+1), at(i, k+1)})
			}
		}
	}
	return pts, tris
}

// rectPrandtl gives the derivatives of Prandtl's stress function of a rectangle a × c (a ≥ c), with ξ along a and η
// along c from its centre, for Gθ = 1: φ = c²/4 − η² − (8c²/π³) Σ (−1)^((n−1)/2)/n³ · cosh(nπξ/c)/cosh(nπa/2c) · cos(nπη/c),
// n odd.
func rectPrandtl(a, c, xi, eta float64) (dXi, dEta float64) {
	dEta = -2 * eta
	ax := math.Abs(xi)
	for n := 1; n <= 199; n += 2 {
		k := float64(n) * math.Pi / c
		sign := 1.0
		if (n/2)%2 == 1 {
			sign = -1
		}
		coef := 8 * c * c / (math.Pi * math.Pi * math.Pi) * sign / float64(n*n*n) * k
		// cosh(kξ)/cosh(ka/2) and sinh(kξ)/cosh(ka/2), without overflowing
		e := math.Exp(k * (ax - a/2))
		den := 1 + math.Exp(-k*a)
		ch := e * (1 + math.Exp(-2*k*ax)) / den
		sh := e * (1 - math.Exp(-2*k*ax)) / den
		if xi < 0 {
			sh = -sh
		}
		dEta += coef * ch * math.Sin(k*eta)
		dXi -= coef * sh * math.Cos(k*eta)
	}
	return dXi, dEta
}

// jourawski is the shear stress at the chord y of a circle or a tube of shear force V: V·Q/(I·b), with Q the first
// moment of the part beyond the chord and b its width.
func (s *sectionShape) jourawski(v, y float64) float64 {
	chord := func(r float64) float64 { return math.Sqrt(math.Max(r*r-y*y, 0)) }
	q := 2.0 / 3 * (math.Pow(chord(s.r), 3) - math.Pow(chord(s.ri), 3))
	b := 2 * (chord(s.r) - chord(s.ri))
	if b <= 1e-12*s.r {
		return 0
	}
	return v * q / (s.Iz * b)
}

// stresses at the point (y, z): the normal stress and the shear stresses along y and z, of the face whose normal is
// the local x.
func (s *sectionShape) stresses(f sectionForces, y, z float64) (sigma, ty, tz float64) {
	sigma = f.N/s.A - f.Mz*y/s.Iz + f.My*z/s.Iy
	switch s.kind {
	case "rect":
		ty = -1.5 * f.Vy / s.A * (1 - 4*y*y/(s.h*s.h))
		tz = -1.5 * f.Vz / s.A * (1 - 4*z*z/(s.b*s.b))
		if f.T != 0 {
			g := f.T / s.J // Gθ
			if s.h >= s.b {
				dXi, dEta := rectPrandtl(s.h, s.b, y, z) // ξ = y, η = z
				ty += g * dEta
				tz -= g * dXi
			} else {
				dXi, dEta := rectPrandtl(s.b, s.h, z, y) // ξ = z, η = y
				ty += g * dXi
				tz -= g * dEta
			}
		}
	default:
		ty = -s.jourawski(f.Vy, y)
		tz = -s.jourawski(f.Vz, z)
		ty -= f.T * z / s.J
		tz += f.T * y / s.J
	}
	return sigma, ty, tz
}

// barAt finds the frame or truss that passes through a point, and where (a fraction of its length); msg tells why
// there is none, or why it is not one.
func (m *Model) barAt(point []float64) (k int, at float64, msg string) {
	var p vec3
	copy(p[:], point)
	size := 0.0
	for _, n := range m.Nodes {
		size = math.Max(size, n.norm())
	}
	tol := 1e-6 * math.Max(size, 1)
	var found []int
	var where []float64
	for i, el := range m.elems {
		if el.bar == nil || el.typ.kind != kindFrame && el.typ.kind != kindTruss {
			continue
		}
		d := p.sub(el.bar.a)
		s := d.dot(el.bar.axes[0])
		if s < -tol || s > el.bar.L+tol || d.sub(el.bar.axes[0].scale(s)).norm() > tol {
			continue
		}
		found = append(found, i)
		where = append(where, math.Min(math.Max(s/el.bar.L, 0), 1))
	}
	switch len(found) {
	case 0:
		return -1, 0, fmt.Sprintf("no bar passes through %v", point)
	case 1:
		return found[0], where[0], ""
	}
	// a node between bars in a line (a beam of several elements): the end of the one that comes to it
	inLine := true
	for _, i := range found[1:] {
		inLine = inLine && m.elems[i].bar.axes[0].cross(m.elems[found[0]].bar.axes[0]).norm() < 1e-6
	}
	if inLine {
		for j, i := range found {
			if where[j] == 1 {
				return i, 1, ""
			}
		}
	}
	return -1, 0, fmt.Sprintf("%v is a joint of the bars %v: give element (and at) instead, or a point inside a bar", point, found)
}

// ExportSectionStresses analyses a static model and writes the stresses in some cross sections of its frames and
// trusses, for the viewer.
func ExportSectionStresses(ctx context.Context, m *Model, opt Options, sections, options any) (_ *SectionExport, err error) {
	opt.Budget = opt.Budget.scoped()
	defer caught(&err, opt.Budget)
	e := &errorList{}
	reqs := readSectionRequests(sections, e)
	p := readSectionOptions(options, e)
	if err := e.err(); err != nil {
		return nil, err
	}
	if !m.structural() || m.Analysis != "static" {
		return nil, &ValidationError{[]FieldError{{"analysis.type", "the stresses in sections are of a static structural analysis"}}}
	}
	shapes := make([]*sectionShape, len(reqs))
	for i := range reqs {
		q := &reqs[i]
		path := fmt.Sprintf("sections[%d].element", i)
		if len(reqs) == 1 {
			path = "sections.element"
		}
		if q.point != nil {
			path = strings.TrimSuffix(path, "element") + "point"
			if len(q.point) != m.Dim {
				e.add(path, "must have %d coordinates, as the nodes", m.Dim)
				continue
			}
			k, at, msg := m.barAt(q.point)
			if msg != "" {
				e.add(path, "%s", msg)
				continue
			}
			q.element, q.at = k, at
		}
		if q.element >= len(m.elems) {
			e.add(path, "there is no bar %d: the model has %d elements", q.element, len(m.elems))
			continue
		}
		el := m.elems[q.element]
		if el.typ.kind != kindFrame && el.typ.kind != kindTruss {
			e.add(path, "is not a frame nor a truss")
			continue
		}
		sh, ok := newSectionShape(el.sec)
		if !ok {
			e.add(path, "its section (%q) has no shape: give it shape: {rect: [b, h]}, {circle: d} or {tube: [d, t]}", el.secName)
			continue
		}
		shapes[i] = sh
	}
	if p.offset != nil && len(p.offset) != m.Dim {
		e.add("options.offset", "must have %d numbers, as the nodes", m.Dim)
	}
	if err := e.err(); err != nil {
		return nil, err
	}

	s, r, done := takeRun(m) // solved just now (KeepForViewer)
	if s != nil {
		defer done()
		m = s.m
	} else {
		var err error
		if s, r, err = run(ctx, m, opt); err != nil {
			return nil, err
		}
	}
	defer s.release()
	flat := p.flat
	if !p.hasFlat {
		flat = m.Dim == 2
	}
	// where the sections go by themselves: beside their bars (place)
	longest, topMz := 0.0, 0.0
	var centre vec3
	for _, el := range m.elems {
		if el.bar != nil {
			longest = math.Max(longest, el.bar.L)
		}
	}
	for _, n := range m.Nodes {
		centre = centre.add(n.scale(1 / float64(len(m.Nodes))))
	}
	if r.Elements != nil {
		for _, list := range r.Elements.Mz {
			for _, v := range list {
				topMz = math.Max(topMz, math.Abs(v))
			}
		}
	}
	// one exporter per FEM model: that of all the sections, and that of each one
	exporter := func() *viewerExporter {
		// write needs only what the meshes have: one state, without displacements
		return &viewerExporter{m: m, s: &system{per: 1}, p: &viewerOptions{name: p.name, plane: p.plane, normalize: "mass", ranges: p.ranges},
			states: []viewerState{{r: r}}, scales: []float64{1}, coefs: []float64{1}, combos: [][]float64{{1}}, plain: true}
	}
	files := func(x *viewerExporter) (string, *ViewerResults, ViewerLayout, error) {
		res, err := x.write()
		if err != nil {
			return "", nil, ViewerLayout{}, err
		}
		glb, err := x.glb()
		if err != nil {
			return "", nil, ViewerLayout{}, err
		}
		return base64.StdEncoding.EncodeToString(glb), res, ViewerLayout{Meshes: len(x.meshes), Fields: len(res.Metadata.ResultFields), ModeScales: x.scales}, nil
	}
	all := exporter()
	out := &SectionExport{}
	for i, q := range reqs {
		el, sh := m.elems[q.element], shapes[i]
		var f sectionForces
		pos := q.at * el.bar.L
		if fb := s.frames[q.element]; fb != nil {
			f = fb.forcesAt(pos)
		} else if n := r.Elements.N; n != nil && n[q.element] != nil {
			f.N = n[q.element][0]
		}
		name := q.name
		if name == "" && len(reqs) > 1 {
			name = fmt.Sprint(i + 1)
		}
		meshName := ""
		if name != "" {
			meshName = "_" + name
		}
		vals := SectionValues{Name: name, Element: q.element, At: q.at, X: pos, N: f.N, Vy: f.Vy, Vz: f.Vz, T: f.T, My: f.My, Mz: f.Mz,
			SigmaMin: math.Inf(1), SigmaMax: math.Inf(-1)}

		origin := el.bar.a.add(el.bar.axes[0].scale(pos))
		// turned about its local y onto the local x–y plane, in front of the bar (+z)
		front := sh.hz/2 + 0.02*math.Max(sh.hy, sh.hz)
		var offset vec3
		if p.offset != nil {
			copy(offset[:], p.offset)
		} else if flat {
			offset = besideBar(el, origin, f.Mz, topMz, longest, centre, sh, p.scale)
		}
		pts, tris := sh.mesh(p.divisions)
		point := func(c [2]float64) vec3 {
			y, z := c[0]*p.scale, c[1]*p.scale
			local := vec3{0, y, z}
			if flat {
				local = vec3{z, y, front}
			}
			return origin.add(el.bar.toGlobal(local)).add(offset)
		}
		mesh := func(x *viewerExporter, record bool) {
			v := newViewerMesh(p.name+meshName, 1)
			x.meshes = append(x.meshes, v)
			for _, c := range pts {
				v.point(x.place(point(c)))
				sigma, ty, tz := sh.stresses(f, c[0], c[1])
				tau := math.Hypot(ty, tz)
				vm := math.Sqrt(sigma*sigma + 3*tau*tau)
				v.push(v.onPoints, "Normal_Stress", 0, sigma)
				v.push(v.onPoints, "Shear_Stress", 0, tau)
				v.push(v.onPoints, "Shear_Stress_Y", 0, ty)
				v.push(v.onPoints, "Shear_Stress_Z", 0, tz)
				v.push(v.onPoints, "Von_Mises", 0, vm)
				if record {
					vals.SigmaMin, vals.SigmaMax = math.Min(vals.SigmaMin, sigma), math.Max(vals.SigmaMax, sigma)
					vals.TauMax, vals.VonMisesMax = math.Max(vals.TauMax, tau), math.Max(vals.VonMisesMax, vm)
				}
			}
			for _, t := range tris {
				v.triangle(t[0], t[1], t[2])
			}
		}
		mesh(all, true)
		out.Sections = append(out.Sections, vals)

		// the section alone, with its legend beside it (never on it): past the side of the section that is away
		// from its bar, as seen from the front (x across, z up), and a little taller than the section
		one := exporter()
		mesh(one, false)
		lo, hi := vec3{math.Inf(1), math.Inf(1), math.Inf(1)}, vec3{math.Inf(-1), math.Inf(-1), math.Inf(-1)}
		for _, c := range pts {
			q := one.place(point(c))
			for i := range q {
				lo[i], hi[i] = math.Min(lo[i], q[i]), math.Max(hi[i], q[i])
			}
		}
		size := 1.25 * math.Max(sh.hy, sh.hz) * p.scale
		mid := lo.add(hi).scale(0.5)
		side := 1.0
		if mid[0] < one.place(origin)[0]-1e-9*(1+math.Abs(mid[0])) {
			side = -1
		}
		at := vec3{hi[0] + 0.15*size, mid[1], mid[2]}
		if side < 0 {
			at[0] = lo[0] - 0.15*size
		}
		glb, res, layout, err := files(one)
		if err != nil {
			return nil, err
		}
		res.Metadata.Legend = &ViewerLegend{At: [3]float64{round6(at[0]), round6(at[2]), round6(-at[1])}, Size: round6(size), Side: side}
		out.Parts = append(out.Parts, SectionPart{Name: name, GLB: glb, Results: res, Layout: layout})
	}
	var err2 error
	out.GLB, out.Results, out.Layout, err2 = files(all)
	if err2 != nil {
		return nil, err2
	}
	return out, nil
}

// besideBar is where a section goes by itself in a 2D structure: beside its bar, on the side opposite to the
// diagram of the bending moment (drawn on the side of the fibre in tension, as ToViewer does), past the loads drawn
// on the bar; with no moment, away from the middle of the structure.
func besideBar(el *element, origin vec3, mz, topMz, longest float64, centre vec3, sh *sectionShape, scale float64) vec3 {
	side := el.bar.axes[1]
	sign := 1.0
	switch {
	case topMz > 0 && math.Abs(mz) > 1e-6*topMz:
		// a positive moment is drawn towards −y: the section goes to +y
		sign = math.Copysign(1, mz)
	case side.dot(origin.sub(centre)) < 0:
		sign = -1
	}
	return side.scale(sign * (sh.hy/2 + 0.12*longest + sh.hy*scale/2))
}
