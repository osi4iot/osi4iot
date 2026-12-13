package fem

import (
	"context"
	"fmt"
	"math"
)

// The ties of the explicit dynamics (explicit.go): the released ends of the frames and the line hinges of the shells, whose
// hidden node moves with its node and turns with it about the axes that are not released (hinges.go), and the supports in
// local axes. No penalty holds them, which would make the stable step short: they are exact, by impulses. The accelerations
// and the velocities of each group of nodes are changed as little as possible, weighed by their masses (Gauss's principle of least
// constraint), to ones that the ties allow; the impulses come in equal and opposite pairs and do no work. The turn that
// the ties do not allow and each step leaves, of second order, is taken out of the hidden node.

// explicitTie is a node with the hidden ones joined to it, or held in local axes.
type explicitTie struct {
	node   int
	joints []*frameJoint
	held   [2][]vec3 // the directions in which its supports hold its translations and its rotations (local axes)
}

type explicitTies struct {
	s             *system
	p             *geoProblem
	mass, inertia []float64
	list          []*explicitTie
}

func (s *system) newExplicitTies(p *geoProblem, mass, inertia []float64) *explicitTies {
	t := &explicitTies{s: s, p: p, mass: mass, inertia: inertia}
	of := map[int]*explicitTie{}
	at := func(n int) *explicitTie {
		x := of[n]
		if x == nil {
			x = &explicitTie{node: n}
			of[n] = x
			t.list = append(t.list, x)
		}
		return x
	}
	for _, sk := range s.skew {
		if sk.node < 0 {
			continue
		}
		x := at(sk.node)
		for _, d := range sortedKeys(s.m.fixed[sk.node]) {
			if s.eq[6*sk.node+d] >= 0 {
				x.held[d/3] = append(x.held[d/3], vec3(sk.r[d%3]))
			}
		}
	}
	for i := range s.joints {
		j := &s.joints[i]
		x := at(j.node)
		x.joints = append(x.joints, j)
		// a node that has only hinged ends has no mass of its own: half of that of the first
		if mass[j.node] == 0 {
			mass[j.hidden] /= 2
			mass[j.node] = mass[j.hidden]
		}
		if inertia[j.node] == 0 {
			inertia[j.hidden] /= 2
			inertia[j.node] = inertia[j.hidden]
		}
	}
	return t
}

// whole is the mass of each node with that of the hidden ones that move with it.
func (t *explicitTies) whole() []float64 {
	out := append([]float64(nil), t.mass...)
	for _, x := range t.list {
		for _, j := range x.joints {
			out[x.node] += t.mass[j.hidden]
		}
	}
	return out
}

// start gives the hidden nodes the values of their nodes (the displacements or the velocities given at the start).
func (t *explicitTies) start(v []float64) {
	for _, x := range t.list {
		for _, j := range x.joints {
			copy(v[6*j.hidden:6*j.hidden+6], v[6*j.node:6*j.node+6])
		}
	}
}

// without takes from v its parts along the directions (orthonormal) of held.
func without(v vec3, held []vec3) vec3 {
	for _, a := range held {
		v = v.sub(a.scale(a.dot(v)))
	}
	return v
}

// tiedTurns are the directions about which the hidden node of a joint cannot turn against its node now: those in which the
// force of the penalty would act (jointState).
func (t *explicitTies) tiedTurns(j *frameJoint) []vec3 {
	if t.p.rot == nil {
		return nil // in 2D a joint releases its only rotation
	}
	ln := t.p.rot[j.node]
	h := hRot(logRot(ln.t().mul(t.p.rot[j.hidden])))
	var out []vec3
	for c := range 3 {
		if j.rel.tied(c) {
			out = append(out, ln.vec(h.t().vec(vec3(j.axes[c]))))
		}
	}
	return out
}

// project takes x (accelerations or velocities) to the nearest that the ties allow.
func (t *explicitTies) project(x []float64) {
	get := func(n, b int) vec3 { return vec3{x[6*n+3*b], x[6*n+3*b+1], x[6*n+3*b+2]} }
	set := func(n, b int, v vec3) {
		for c := range 3 {
			if t.s.eq[6*n+3*b+c] >= 0 {
				x[6*n+3*b+c] = v[c]
			}
		}
	}
	for _, tie := range t.list {
		n := tie.node
		v, m := get(n, 0).scale(t.mass[n]), t.mass[n]
		for _, j := range tie.joints {
			v, m = v.add(get(j.hidden, 0).scale(t.mass[j.hidden])), m+t.mass[j.hidden]
		}
		v = without(v.scale(1/m), tie.held[0])
		set(n, 0, v)
		for _, j := range tie.joints {
			set(j.hidden, 0, v)
		}
		if len(tie.held[1]) > 0 {
			set(n, 1, without(get(n, 1), tie.held[1]))
		}
		// the rotations: the impulses g along the directions a, G·g = −a·(ω_H − ω_N)
		type row struct {
			a vec3
			h int
		}
		var rows []row
		for _, j := range tie.joints {
			for _, a := range t.tiedTurns(j) {
				rows = append(rows, row{a, j.hidden})
			}
		}
		if len(rows) == 0 {
			continue
		}
		free := func(v vec3) vec3 { // what the node can take of an impulse
			for c := range 3 {
				if t.s.eq[6*n+3+c] < 0 {
					v[c] = 0
				}
			}
			return without(v, tie.held[1]).scale(1 / t.inertia[n])
		}
		k := len(rows)
		g := make([][]float64, k)
		rhs := make([]float64, k)
		wn := get(n, 1)
		for i, r := range rows {
			g[i] = make([]float64, k)
			fi := free(r.a)
			for q, o := range rows {
				g[i][q] = fi.dot(o.a)
				if o.h == r.h {
					g[i][q] += r.a.dot(o.a) / t.inertia[r.h]
				}
			}
			rhs[i] = -r.a.dot(get(r.h, 1).sub(wn))
		}
		inv := invertSmall(g)
		turn := vec3{}
		add := map[int]vec3{}
		for i, r := range rows {
			v := dotf(inv[i], rhs)
			turn = turn.sub(r.a.scale(v))
			add[r.h] = add[r.h].add(r.a.scale(v / t.inertia[r.h]))
		}
		set(n, 1, wn.add(free(turn)))
		for h, v := range add {
			set(h, 1, get(h, 1).add(v))
		}
	}
}

// square takes out of the hidden nodes the turns that their ties do not allow.
func (t *explicitTies) square() {
	p := t.p
	if p.rot == nil {
		return
	}
	for _, tie := range t.list {
		for _, j := range tie.joints {
			ln := p.rot[j.node]
			local := j.axes.vec(logRot(ln.t().mul(p.rot[j.hidden])))
			for c := range 3 {
				if j.rel.tied(c) {
					local[c] = 0
				}
			}
			p.rot[j.hidden] = ln.mul(expRot(j.axes.t().vec(local)))
		}
	}
}

// loose leaves in the joints of the penalty only the springs of the semi-rigid connections: the ties hold the rest.
func (p *geoProblem) loose() {
	kept := p.joints[:0]
	for _, g := range p.joints {
		for c := range 3 {
			if g.j.rel.tied(c) {
				g.k[c] = 0
			}
		}
		if g.k != ([3]float64{}) {
			kept = append(kept, g)
		}
	}
	p.joints = kept
}

// explicitStatic takes the structure to its equilibrium under the loads (and the part of the displacements of the supports) at t = 0.
func (s *system) explicitStatic(ctx context.Context, p *geoProblem, loads, factors []float64, moved float64, conv *Convergence) error {
	m := s.m
	F, fixed := p.F, append([]float64(nil), p.fixed...)
	p.F, p.fscale = loads, factors
	for d := range p.fixed {
		p.fixed[d] *= moved
	}
	defer func() {
		p.F = F
		copy(p.fixed, fixed)
	}()
	st := &nlSolver{n: s.k.n, first: s.k.first, k: newSkyline[float64](s.k.first), tol: m.geo.tol, maxIter: m.geo.maxIter, maxStep: 1, what: "nonlinear",
		maxLoad: 1 / float64(max(1, m.geo.increments)), scaled: true, energy: true, watchdog: true}
	st.after = func(lam float64) *branchStart { // the plastic strains are those of each load step reached
		p.evaluate(lam)
		for _, e := range s.j2s {
			e.commit()
		}
		for _, e := range s.j2 {
			e.commit()
		}
		return nil
	}
	if err := st.ramp(ctx, p, conv); err == errNoConvergence {
		return &SolveError{fmt.Sprintf("initial: static found no equilibrium beyond %.0f%% of the loads at t = 0", 100*conv.Load)}
	} else if err != nil {
		return err
	}
	return nil
}

// jointRates adds to rows, for each rotation of the joints with springs, twice their stiffness (explicitStable).
func (p *geoProblem) jointRates(rows map[int]float64) {
	for _, g := range p.joints {
		k := 0.0
		for c := range 3 {
			if !g.j.rel.tied(c) { // the rest is held by the ties
				k = math.Max(k, g.k[c])
			}
		}
		for _, d := range g.dofs() {
			rows[d] += 2 * k
		}
	}
}
