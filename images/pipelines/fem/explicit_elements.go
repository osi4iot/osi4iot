package fem

import "math"

// The masses and the stable step of the elements in the explicit dynamics (explicit.go). The mass of each element is
// lumped at its nodes: that of the continuum as the diagonal of the consistent one scaled to the whole (Hinton, Rock and
// Zienkiewicz: always positive, also at the corners of the elements of 2nd order, where the sum of the rows is 0 or
// less), that of bars half at each end, that of shells a third at each corner. The rotations of a node have one inertia
// about all the axes, raised in the frames as in the shells: at least m·L²/39 of each half of a bar (the diagonal of the
// consistent mass scaled) plus three times the rotary inertia of its section.

// explicitPart is an element (a sub-element of a frame) with its share of the lumped mass.
type explicitPart struct {
	dofs  []int
	mass  []float64  // of each degree of freedom
	omega float64    // the square of its greatest frequency, alone, in the geometry given
	solid *geoSolid  // whose stiffness changes as it deforms
	point [2]float64 // a frame: the point masses along it, given to its ends (they only lower its frequencies)
}

// explicitParts gathers the elements with their masses and frequencies.
func (s *system) explicitParts() []*explicitPart {
	m := s.m
	lumped := m.dyn.lumped
	m.dyn.lumped = true
	defer func() { m.dyn.lumped = lumped }()
	var out []*explicitPart
	add := func(x *explicitPart, k []float64) {
		out = append(out, x)
		w := make([]float64, len(x.mass))
		for i, v := range x.mass {
			if v > 0 {
				w[i] = 1 / math.Sqrt(v)
			}
		}
		x.omega = largestEigen(k, w)
	}
	diagonal := func(p *piece) []float64 {
		d := make([]float64, p.n)
		for i := range d {
			d[i] = p.k[i*p.n+i]
		}
		return d
	}
	for k, el := range m.elems {
		rho := el.mat.Rho
		if math.IsNaN(rho) {
			rho = 0
		}
		line := m.massLine[k]
		if el.bar != nil {
			line += rho * el.sec.A
		}
		switch el.typ.kind {
		case kindShell:
			kk, _, _ := m.shellMatrices(el)
			mt, jt := shellShare(el)
			x := &explicitPart{mass: make([]float64, 18)}
			var kl []float64
			for i := range 18 {
				x.dofs = append(x.dofs, 6*s.nodesOf(el)[i/6]+i%6) // (those of a line hinge, its own)
				x.mass[i] = mt
				if i%6 >= 3 {
					x.mass[i] = jt
				}
				kl = append(kl, kk[i][:]...)
			}
			add(x, kl)
		case kindSolid:
			var p *piece
			if el.typ.dim == 3 {
				p = m.solid3Mass(el, rho, 3)
			} else {
				p = m.solidMass(el, rho*el.sec.T)
			}
			e := m.newSolid(el)
			law := e.law
			e.law = nil
			kl := make([]float64, p.n*p.n)
			e.eval(make([]float64, len(s.u)), 0, kl, m.planeType == "planeStrain")
			e.law = law
			add(&explicitPart{dofs: p.dofs, mass: diagonal(p), solid: e}, kl)
		case kindTruss:
			p := m.trussMass(el, line)
			add(&explicitPart{dofs: p.dofs, mass: diagonal(p)}, s.byElem[k].k)
		case kindFrame:
			f := s.frames[k]
			for i, sub := range f.subs {
				a := line * sub.L / 2
				// with three times the rotary inertia of its section the rotations are no faster than the axial waves:
				// 4·E·I/L over J, with the shear of its ends, against 4·E·A/L over the mass
				inertia := el.sec.Iz
				if el.typ.dim == 3 {
					inertia = math.Max(inertia, el.sec.Iy)
				}
				j := a * (sub.L*sub.L/39 + 3*inertia/el.sec.A)
				if el.typ.dim == 3 {
					j = math.Max(j, rho*(el.sec.Iy+el.sec.Iz)*sub.L/2)
				}
				x := &explicitPart{dofs: sub.piece.dofs, mass: make([]float64, 12)}
				for i := range x.mass {
					x.mass[i] = a
					if i%6 >= 3 {
						x.mass[i] = j
					}
				}
				for _, p := range m.massPoint[k] {
					switch {
					case p.inside && p.at >= el.cuts[i] && (p.at < el.cuts[i+1] || i+1 == len(f.subs)):
						e := (p.at*el.bar.L - sub.x0) / sub.L
						x.point[0] += p.m * (1 - e)
						x.point[1] += p.m * e
					case !p.inside && i+1 < len(f.subs) && math.Abs(el.cuts[i+1]-p.at) <= 1e-9:
						x.point[1] += p.m
					}
				}
				add(x, sub.piece.k)
			}
		}
	}
	return out
}

// explicitMasses gives the lumped mass of each node and its rotary inertia (raised, see explicit.go).
func (s *system) explicitMasses(parts []*explicitPart) (mass, inertia []float64) {
	mass, inertia = make([]float64, s.nodes), make([]float64, s.nodes)
	for _, x := range parts {
		for i, d := range x.dofs {
			switch {
			case d%6 == 0:
				mass[d/6] += x.mass[i] + x.point[min(i/6, 1)]
			case d%6 == 5:
				inertia[d/6] += x.mass[i]
			}
		}
	}
	for n, x := range s.m.nodeMass {
		mass[n] += x.m
	}
	return mass, inertia
}

// shellShare is the mass and the rotary inertia that a shell gives each of its nodes.
func shellShare(el *element) (mt, jt float64) {
	rho := el.mat.Rho
	if math.IsNaN(rho) {
		rho = 0
	}
	t, area := el.sec.T, el.shell.area
	mt = rho * t * area / 3
	jt = mt * t * t / 12
	if el.law != nil && !el.law.plain {
		jt = el.law.rhoI * area / 3
	}
	return mt, math.Max(jt, explicitInertia*mt*area)
}

// explicitStable is the stable step of the central differences: 2/ω_max, with stiffness damping β
// 2/ω·(√(1+ξ²) − ξ), ξ = β·ω/2. ω_max² is bounded by that of each element that moves, as it is deformed now, plus that of
// the springs on the masses of their nodes (Gershgorin).
func (s *system) explicitStable(p *geoProblem, parts []*explicitPart, mass, inertia []float64, beta float64) float64 {
	worst := 0.0
	solids, trusses := 0, 0
	for _, x := range parts {
		grown := 1.0
		switch {
		case x.solid != nil:
			grown = p.solids[solids].grown()
			solids++
		case len(x.mass) == 6:
			grown = p.grown(p.trusses[trusses])
			trusses++
		}
		free := false
		for _, d := range x.dofs {
			free = free || s.eq[d] >= 0
		}
		if free { // else it is rigid: all its nodes held, or moved by their supports
			worst = math.Max(worst, x.omega*grown)
		}
	}
	rows := map[int]float64{}
	for _, sp := range s.linearSprings() {
		for i, d := range sp.dofs {
			for j := range sp.dofs {
				rows[d] += math.Abs(sp.k[i*sp.n+j])
			}
		}
	}
	p.jointRates(rows)
	extra := 0.0
	for d, k := range rows {
		mm := mass[d/6]
		if d%6 >= 3 {
			mm = inertia[d/6]
		}
		if s.eq[d] >= 0 && mm > 0 {
			extra = math.Max(extra, k/mm)
		}
	}
	om := math.Sqrt(worst + extra)
	xi := beta * om / 2
	return 2 / om * (math.Sqrt(1+xi*xi) - xi)
}

// deforms tells whether the stable step changes as the structure moves: the elements of the continuum and the trusses
// stretch; the shells and the frames turn, with small strains.
func (p *geoProblem) deforms() bool { return len(p.solids)+len(p.trusses) > 0 }

// grown bounds how many times its first stiffness an element of the continuum has in its last evaluation: that of the
// material goes with ‖F‖² = the greatest eigenvalue of C = I + 2·E (with the logarithmic strain, j2_finite.go, with 1 over the
// least one: C's times the 1/λ² of its tangent), and that of its stresses with S over D.
func (e *geoSolid) grown() float64 {
	out := 1.0
	for q := range e.pts {
		var c, st [3][3]float64
		F := &e.F[q]
		for v, ab := range e.voigt() {
			a, b := ab[0], ab[1]
			for k := range 3 {
				c[a][b] += F[k][a] * F[k][b]
			}
			c[b][a] = c[a][b]
			st[a][b], st[b][a] = e.S[q][v], e.S[q][v]
		}
		big, stress := 0.0, 0.0
		for a := range 3 {
			x, y := 0.0, 0.0
			for b := range 3 {
				x += math.Abs(c[a][b])
				y += math.Abs(st[a][b])
			}
			big, stress = math.Max(big, x), math.Max(stress, y)
		}
		if e.law != nil && e.law.finite {
			var g [3][3]float64
			for v, ab := range e.voigt() {
				x := e.E[q][v]
				if ab[0] != ab[1] {
					x /= 2
				}
				g[ab[0]][ab[1]], g[ab[1]][ab[0]] = x, x
			}
			mu, _ := spectral(g)
			big = 1 / (1 + 2*min(mu[0], mu[1], mu[2]))
			if big < 0 {
				big = math.NaN()
			}
		}
		if now := big + stress/e.d[0][0]; !(now <= out) {
			out = now
		}
	}
	return out
}

// grown is the same of a truss: EA·(l/L)²/L + N/l.
func (p *geoProblem) grown(t *geoTruss) float64 {
	if t.ea == 0 {
		return 1
	}
	_, x, dl2 := p.chord(t.n[0], t.n[1])
	l := x.norm() / t.L
	return math.Max(1, l*l+math.Abs(dl2)/(2*t.L*t.L))
}

// largestEigen bounds the largest eigenvalue of D·K·D (K symmetric by rows, D = diag(w)) by power iteration, raised a
// little for what the iteration has not reached, and never above Gershgorin's bound.
func largestEigen(k, w []float64) float64 {
	n := len(w)
	a := make([]float64, n*n)
	gersh := 0.0
	for i := range n {
		row := 0.0
		for j := range n {
			a[i*n+j] = w[i] * k[i*n+j] * w[j]
			row += math.Abs(a[i*n+j])
		}
		gersh = math.Max(gersh, row)
	}
	x, y := make([]float64, n), make([]float64, n)
	for i := range x {
		x[i] = 1 + 0.1*float64(i%7) - 0.05*float64(i%3)
	}
	lam := 0.0
	for range 80 {
		norm := 0.0
		for i := range n {
			y[i] = dotf(a[i*n:(i+1)*n], x)
			norm += y[i] * y[i]
		}
		norm = math.Sqrt(norm)
		if norm == 0 {
			return 0
		}
		xx, xy := 0.0, 0.0
		for i := range n {
			xx += x[i] * x[i]
			xy += x[i] * y[i]
			x[i] = y[i] / norm
		}
		lam = xy / xx
	}
	return math.Min(1.1*lam, gersh)
}
