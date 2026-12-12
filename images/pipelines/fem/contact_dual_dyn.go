package fem

import (
	"context"
	"errors"
	"math"
	"slices"
)

// The contact by dual multipliers (contact_dual.go) in the nonlinear transient (energy.go). The multipliers are unknowns
// of each step: the mean traction of the contact in it, constant from its start to its end. Their conditions are those of
// the static analysis, in the shape at the end of the step: no gap in contact, no slip since its start where it sticks,
// |t| = μ·p where it slips. The forces of the contact act with the weights and the normals of that shape too. A node
// pressed at the end has no gap there and had none or an open one at the start, so the work of its pressure, −p·(g₁ − g₀),
// is never positive: the contact takes energy or none, and gives none (but for how much the normals turn in a step, of
// the order of Δt²).
//
// The mid-point rule has no damping: a node held at a place from one step to the next (Δq = 0) would have v₁ = −v₀, a
// velocity that changes its sign at each step, pulled and pushed in turns. So at the end of each step the nodes in
// contact lose the velocity that goes against it (the persistency condition; T. A. Laursen and G. R. Love, IJNME 53
// (2002)): an impulse between the surfaces leaves the relative velocity of each pressed node zero along its normal,
// and that of those that stick zero in all directions. With the impulses ι and the weights W of the nodes (S, −M),
//
//	M·v* = M·v₁ + Wᵀ·ι,   W·v* = 0,
//
// v* is the velocity nearest to v₁, by its kinetic energy, of those the contact allows. The linear momentum is kept and the
// energy falls by that of the difference. It is what a perfectly inelastic impact of the mass of the nodes of the surface
// takes: the bodies bounce all the same, by their waves, and it goes to zero as the mesh is refined.

// ecMultipliers is a body with contact by dual multipliers: their unknowns go after the displacements.
type ecMultipliers interface {
	dual() *dualContact
	contactProfile(current []int) []int
	dualEvaluate(tangent bool)    // in the state now
	dualForces(f []float64)       // adds those of the last evaluation on the structure, on the equations
	dualEquations() (eq, l []int) // of each degree of freedom, and the place of each equation in the factorisation
}

func (p *geoProblem) dualEvaluate(tangent bool) {
	p.s.con.dual.evaluate(p.u, p.s.con.uc, tangent)
}

func (p *geoProblem) dualForces(f []float64) {
	fint := make([]float64, len(p.u))
	p.s.con.dual.forces(fint)
	for d, e := range p.s.eq {
		if e >= 0 {
			f[e] -= fint[d]
		}
	}
}

func (p *geoProblem) dualEquations() (eq, place []int) { return p.s.eq, p.order() }

// addDual prepares a nonlinear analysis for the contact by dual multipliers of the model, if it has any: the state with
// its multipliers, and the solver with their equations.
func (p *geoProblem) addDual(ns *nlSolver) {
	s := p.s
	if s.con == nil {
		return
	}
	dc := newDualContact(s.m, s.k.n)
	if dc == nil {
		return
	}
	s.con.dual = dc
	p.r = make([]float64, s.k.n+dc.dim*len(dc.nodes))
	ns.n = len(p.r)
	ns.first = s.fullProfile(dc)
	ns.k = newSkyline[float64](ns.first)
	ns.energy = false // its equations are not the gradient of an energy
}

// longer is a vector on the equations of the displacements with zeros for the multipliers.
func (ec *ecDynamics) longer(x []float64) []float64 {
	if ec.dual == nil {
		return x
	}
	return append(append(make([]float64, 0, len(ec.r)), x...), make([]float64, len(ec.r)-ec.n)...)
}

// dualMatrix is an empty matrix with the profile of the structure and of the contact of the last evaluation.
func (ec *ecDynamics) dualMatrix() *luSkyline {
	if first := ec.dual.contactProfile(ec.dualFirst); first != nil {
		ec.dualFirst = first
	}
	return newLUSkyline(ec.dualFirst)
}

// solveDual solves with a matrix of dualMatrix, its equations in the order of the contact.
func (ec *ecDynamics) solveDual(ctx context.Context, a *luSkyline, b []float64) error {
	_, place := ec.dual.dualEquations()
	lu := a.ordered(place)
	if err := lu.factorise(ctx); err != nil {
		return err
	}
	(&orderedSolver{lu, place}).solve(b)
	return nil
}

// addDualTangent adds that of the contact, in the state now, which is the end of the step.
func (ec *ecDynamics) addDualTangent(a *luSkyline) {
	ec.dual.dualEvaluate(true)
	eq, _ := ec.dual.dualEquations()
	dc := ec.dual.dual()
	dc.each(eq, a.add)
	for i, dn := range dc.nodes { // a node that cannot move against the master (both held) leaves its traction as it is
		for c := range dc.dim {
			a.add(dc.at+dc.dim*i+c, dc.at+dc.dim*i+c, 1e-9*dn.full)
		}
	}
}

// persist takes from the velocities at the end of a step, in global axes, what goes against the contact, and returns the
// kinetic energy they lose.
func (ec *ecDynamics) persist(ctx context.Context, v []float64) (float64, error) {
	dc := ec.dual.dual()
	if !slices.ContainsFunc(dc.nodes, func(dn *dualNode) bool { return dn.on && dn.p > 0 }) {
		return 0, nil
	}
	eq, _ := ec.dual.dualEquations()
	a := ec.dualMatrix()
	ec.addMass(a, 1)
	if len(ec.axes) > 0 {
		localLU(ec.axes, a, true)
	}
	heavy := 0.0
	for j := range ec.n {
		heavy = math.Max(heavy, math.Abs(a.u[a.start[j+1]-1]))
	}
	x := ec.longer(ec.mass(v))
	localVector(ec.axes, x)
	dim := dc.dim
	for i, dn := range dc.nodes {
		at := dc.at + dim*i
		active := dn.on && dn.p > 0
		// the directions without relative velocity: all of them, or the normal. In the others the impulse is zero
		var held [3][3]float64
		for c := range dim {
			for b := range dim {
				switch {
				case active && dn.slip:
					held[c][b] = dn.n[c] * dn.n[b]
				case active && dn.pair.mu > 0:
					if c == b {
						held[c][b] = 1
					}
				case active:
					held[c][b] = dn.n[c] * dn.n[b]
				}
				free := -held[c][b]
				if c == b {
					free += 1 + 1e-12
				}
				// (the sign that the pivots of the directions held have, −W·M⁻¹·Wᵀ; of the size of them)
				a.add(at+c, at+b, -free*dn.full*dn.full/math.Max(heavy, math.SmallestNonzeroFloat64))
			}
		}
		if !active {
			continue
		}
		for k, n := range dn.nodes {
			for c := range dim {
				e := eq[6*n+c]
				if e < 0 || dn.w[k] == 0 {
					continue
				}
				for b := range dim {
					if h := dn.w[k] * held[c][b]; h != 0 {
						a.add(e, at+b, h)
						a.add(at+b, e, h)
					}
				}
			}
		}
	}
	if err := ec.solveDual(ctx, a, x); err != nil {
		if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
			return 0, err
		}
		return 0, nil // without it the step is right all the same: only the velocities oscillate
	}
	x = x[:ec.n]
	globalVector(ec.axes, x)
	before, after := ec.kinetic(v), ec.kinetic(x)
	if math.IsNaN(after) || after > before*(1+1e-9) {
		return 0, nil
	}
	copy(v, x)
	return before - after, nil
}
