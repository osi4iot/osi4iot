package fem

import (
	"errors"
	"math"

	"gonum.org/v1/gonum/mat"
)

// exact integrates an oscillator with a load that is linear in each step
// (Duhamel's integral). The transition comes from the exponential of the system
// [q, v, p, ṗ], which covers any damping and also ω = 0.
type exact struct {
	c, k, dt float64
	t        [2][4]float64
	q, v, p  float64
}

func newExact(c, k, dt float64) *exact {
	var e mat.Dense
	e.Exp(mat.NewDense(4, 4, []float64{
		0, dt, 0, 0,
		-k * dt, -c * dt, dt, 0,
		0, 0, 0, 1, // the fourth variable is the increment of p in the step
		0, 0, 0, 0,
	}))
	x := &exact{c: c, k: k, dt: dt}
	for i := range x.t {
		for j := range x.t[i] {
			x.t[i][j] = e.At(i, j)
		}
	}
	return x
}

func (x *exact) set(q, v, p float64) { x.q, x.v, x.p = q, v, p }

func (x *exact) next(p float64) {
	s := [4]float64{x.q, x.v, x.p, p - x.p}
	var out [2]float64
	for i := range out {
		for j, v := range s {
			out[i] += x.t[i][j] * v
		}
	}
	x.q, x.v, x.p = out[0], out[1], p
}

func (x *exact) get() (q, v, a float64) { return x.q, x.v, x.p - x.c*x.v - x.k*x.q }

// newmark1 integrates an oscillator with Newmark.
type newmark1 struct {
	c, k, dt, gamma, beta float64
	q, v, a               float64
}

func (x *newmark1) set(q, v, p float64) { x.q, x.v, x.a = q, v, p-x.c*v-x.k*q }

func (x *newmark1) next(p float64) {
	x.q += x.dt*x.v + x.dt*x.dt*(0.5-x.beta)*x.a
	x.v += x.dt * (1 - x.gamma) * x.a
	x.a = (p - x.c*x.v - x.k*x.q) / (1 + x.gamma*x.dt*x.c + x.beta*x.dt*x.dt*x.k)
	x.q += x.beta * x.dt * x.dt * x.a
	x.v += x.gamma * x.dt * x.a
}

func (x *newmark1) get() (q, v, a float64) { return x.q, x.v, x.a }

// SDOF is a system of one degree of freedom: M·ü + 2·ξ·ω·M·u̇ + K·u = F, or
// −M·ag with the motion of its base (u is then relative to it).
type SDOF struct {
	M, K, Xi, Dt float64
	F, Ag        []float64 // one of them, at the steps 0, 1, 2…
	U0, V0       float64
	Gamma, Beta  float64 // Newmark; both 0: 1/2 and 1/4
}

// SDOFResponse has a value per step.
type SDOFResponse struct {
	T []float64 `json:"t"`
	U []float64 `json:"u"`
	V []float64 `json:"v"`
	A []float64 `json:"a"`
}

func (s SDOF) run(o oscillator) (*SDOFResponse, error) {
	load, f := s.F, 1/s.M
	if s.Ag != nil {
		load, f = s.Ag, -1
	}
	r := &SDOFResponse{}
	for i, p := range load {
		if i == 0 {
			o.set(s.U0, s.V0, f*p)
		} else {
			o.next(f * p)
		}
		q, v, a := o.get()
		if math.IsNaN(q) || math.IsInf(q, 0) || math.IsInf(v, 0) || math.IsInf(a, 0) {
			return nil, errors.New("the response overflows")
		}
		r.T, r.U, r.V, r.A = append(r.T, float64(i)*s.Dt), append(r.U, q), append(r.V, v), append(r.A, a)
	}
	return r, nil
}

func (s SDOF) check() error {
	switch {
	case !(s.M > 0) || !(s.K >= 0) || !(s.Xi >= 0) || !(s.Dt > 0):
		return errors.New("m and dt must be greater than 0, and k and xi not negative")
	case (len(s.F) > 0) == (len(s.Ag) > 0):
		return errors.New("give f or ag")
	case max(len(s.F), len(s.Ag)) > 1_000_000:
		return errors.New("there are too many steps (more than 1000000)")
	}
	return nil
}

// Duhamel integrates with the exact recurrence for loads linear in each step.
func (s SDOF) Duhamel() (*SDOFResponse, error) {
	if err := s.check(); err != nil {
		return nil, err
	}
	w := math.Sqrt(s.K / s.M)
	return s.run(newExact(2*s.Xi*w, w*w, s.Dt))
}

// Newmark integrates with the parameters given.
func (s SDOF) Newmark() (*SDOFResponse, error) {
	if err := s.check(); err != nil {
		return nil, err
	}
	if s.Gamma == 0 && s.Beta == 0 {
		s.Gamma, s.Beta = 0.5, 0.25
	}
	if s.Gamma < 0.5 || s.Beta < 0 {
		return nil, errors.New("gamma must be at least 1/2 and beta not negative")
	}
	w := math.Sqrt(s.K / s.M)
	d := dynamics{gamma: s.Gamma, beta: s.Beta, dt: s.Dt}
	if err := d.stable(w); err != nil {
		return nil, err
	}
	return s.run(&newmark1{c: 2 * s.Xi * w, k: w * w, dt: s.Dt, gamma: s.Gamma, beta: s.Beta})
}

// Amplification is the dynamic factor D and the phase lag (degrees) of a
// harmonic load at β = Ω/ω. Without damping, D is +Inf at β = 1.
func Amplification(beta, xi float64) (d, phase float64) {
	a, b := 1-beta*beta, 2*xi*beta
	return 1 / math.Hypot(a, b), math.Atan2(b, a) * 180 / math.Pi
}
