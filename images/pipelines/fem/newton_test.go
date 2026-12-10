package fem

import (
	"context"
	"math"
	"testing"
)

// toyProblem: two degrees of freedom, internal forces fint(u) = (k·u₀ + c·u₀³ + g·(u₀ − u₁), k·u₁ + c·u₁³ + g·(u₁ − u₀))
// against loads lambda·F, or (soft) fint = sin u per degree of freedom, which carries no more than 1.
type toyProblem struct {
	u, f, F []float64
	k, c, g float64
	soft    bool
}

func (p *toyProblem) internal(i int) float64 {
	if p.soft {
		return math.Sin(p.u[i])
	}
	return p.k*p.u[i] + p.c*p.u[i]*p.u[i]*p.u[i] + p.g*(p.u[i]-p.u[1-i])
}

func (p *toyProblem) evaluate(lambda float64) {
	for i := range p.u {
		p.f[i] = lambda*p.F[i] - p.internal(i)
	}
}

func (p *toyProblem) residual() float64 {
	big, out := 0.0, 0.0
	for i := range p.u {
		big, out = math.Max(big, math.Abs(p.F[i])), math.Max(out, math.Abs(p.f[i]))
	}
	return out / big
}

func (p *toyProblem) outOfBalance() float64      { return math.Hypot(p.f[0], p.f[1]) }
func (p *toyProblem) outOfBalanceOn(r []float64) { copy(r, p.f) }

func (p *toyProblem) tangent(k *skyline[float64]) {
	for i := range p.u {
		if p.soft {
			k.add(i, i, math.Cos(p.u[i]))
			continue
		}
		k.add(i, i, p.k+3*p.c*p.u[i]*p.u[i]+p.g)
	}
	if !p.soft {
		k.add(0, 1, -p.g)
	}
}

func (p *toyProblem) correct(*skyline[float64], []float64) {}
func (p *toyProblem) save() any                            { return append([]float64{}, p.u...) }
func (p *toyProblem) restore(state any)                    { copy(p.u, state.([]float64)) }
func (p *toyProblem) advance(from any, du []float64, alpha float64) {
	u0 := from.([]float64)
	for i := range p.u {
		p.u[i] = u0[i] + alpha*du[i]
	}
}
func (p *toyProblem) stepLength(du []float64) float64 {
	return math.Max(math.Abs(du[0]), math.Abs(du[1]))
}

func toySolver(maxStep float64) *nlSolver {
	return &nlSolver{n: 2, first: []int{0, 0}, tol: 1e-10, maxIter: 60, maxStep: maxStep, what: "test"}
}

// The equilibrium found is that of the forces, whatever the cap on the step and the Levenberg–Marquardt term did on
// the way there.
func TestNewtonHardening(t *testing.T) {
	for _, maxStep := range []float64{0, 0.05} {
		p := &toyProblem{u: make([]float64, 2), f: make([]float64, 2), F: []float64{100, -30}, k: 1, c: 2, g: 5}
		conv := Convergence{}
		if err := toySolver(maxStep).ramp(context.Background(), p, &conv); err != nil {
			t.Fatalf("maxStep %g: %v", maxStep, err)
		}
		p.evaluate(1)
		if conv.Load != 1 || p.residual() > 1e-10 {
			t.Fatalf("maxStep %g: load %g, residual %g", maxStep, conv.Load, p.residual())
		}
		if maxStep > 0 && conv.Iterations < 20 {
			t.Errorf("a step of at most %g should take many iterations, took %d", maxStep, conv.Iterations)
		}
	}
}

// Past what the problem can carry, the load steps shrink and it gives the last fraction at equilibrium, with the
// state at that load.
func TestNewtonLimitLoad(t *testing.T) {
	p := &toyProblem{u: make([]float64, 2), f: make([]float64, 2), F: []float64{2, 1}, soft: true}
	conv := Convergence{}
	err := toySolver(0.5).ramp(context.Background(), p, &conv)
	if err != errNoConvergence {
		t.Fatalf("want errNoConvergence, got %v", err)
	}
	// sin u₀ = 2·lambda ≤ 1
	if conv.Load > 0.5 || conv.Load < 0.45 {
		t.Fatalf("load %g, want just below 0.5", conv.Load)
	}
	if got := math.Sin(p.u[0]); math.Abs(got-2*conv.Load) > 1e-8 {
		t.Errorf("the state is not that of the load reached: sin u₀ = %g, 2·load = %g", got, 2*conv.Load)
	}
}

// A cancelled call is an error, not a fraction of the loads.
func TestNewtonCancelled(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	p := &toyProblem{u: make([]float64, 2), f: make([]float64, 2), F: []float64{1, 1}, k: 1, c: 1, g: 1}
	conv := Convergence{}
	if err := toySolver(0).ramp(ctx, p, &conv); err == nil || err == errNoConvergence {
		t.Fatalf("want a SolveError, got %v", err)
	}
}
