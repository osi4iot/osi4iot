package fem

import (
	"context"
	"errors"
	"fmt"
	"math"
	"math/rand"
	"sort"

	"gonum.org/v1/gonum/blas"
	"gonum.org/v1/gonum/blas/blas64"
	"gonum.org/v1/gonum/mat"
)

// eigenpair is a vibration mode, on the equations and normalised to the mass.
type eigenpair struct {
	lambda float64
	phi    []float64
	rigid  bool
}

func (e *eigenpair) omega() float64 {
	if e.rigid {
		return 0
	}
	return math.Sqrt(math.Max(0, e.lambda))
}

func dot(a, b []float64) float64 {
	s := 0.0
	for i, x := range a {
		s += x * b[i]
	}
	return s
}

func interrupted(err error) error {
	return &SolveError{"the analysis was interrupted: " + err.Error()}
}

// combine returns a·A + b·B, of the same profile.
func combine(a float64, x *skyline[float64], b float64, y *skyline[float64]) *skyline[float64] {
	r := *x
	r.v = make([]float64, len(x.v))
	for i := range r.v {
		r.v[i] = a*x.v[i] + b*y.v[i]
	}
	return &r
}

// eigen finds the lowest modes: count elastic ones, and the rigid body modes of
// the structure, which are not counted.
func (s *system) eigen(ctx context.Context, k, m *skyline[float64], count int) ([]eigenpair, error) {
	n := k.n
	rank, sumK, sumM := 0, 0.0, 0.0
	for j := 0; j < n; j++ {
		if m.diag(j) > 0 {
			rank++
			sumK += k.diag(j)
			sumM += m.diag(j)
		}
	}
	if rank == 0 {
		return nil, &SolveError{"the model has no mass that can move: give rho to the materials, or masses"}
	}
	// An unsupported structure has a singular K: shift it. The shift is small
	// against the elastic modes, but enough to factorise.
	shift := 0.0
	fact := k.clone()
	for try := 0; ; try++ {
		_, err := fact.factorise(ctx)
		if err == nil {
			break
		}
		var pivot *pivotError
		if !errors.As(err, &pivot) {
			return nil, interrupted(err)
		}
		if try == 3 {
			return nil, &SolveError{s.free(s.dofOf[pivot.eq]) + "; that motion has no mass"}
		}
		shift = sumK / sumM * []float64{1e-9, 1e-7, 1e-5}[try]
		fact = combine(1, k, shift, m)
	}
	want := min(count, rank)
	rnd := rand.New(rand.NewSource(1))
	var pairs []eigenpair
	extra := 0
	for round := 0; ; round++ {
		asked := min(max(2*want, want+8)+extra, rank)
		// Subspace iteration is not for a large part of the modes.
		if n <= s.denseMax || asked > n/3 && n <= 1200 {
			pairs, err := denseModes(k, m, shift)
			if err != nil {
				return nil, err
			}
			rigid := 0
			for i := range pairs {
				if pairs[i].rigid = isRigid(k, &pairs[i]); pairs[i].rigid {
					rigid++
				}
			}
			return pairs[:min(len(pairs), count+rigid)], nil
		}
		x := startVectors(k, m, asked, rnd, pairs)
		if s.start != nil {
			s.start(x)
		}
		var err error
		if pairs, err = subspace(ctx, fact, k, m, x, shift, min(want, asked)); err != nil {
			return nil, err
		}
		size := len(pairs)
		rigid := 0
		for i := range pairs {
			p := &pairs[i]
			if p.rigid = isRigid(k, p); p.rigid {
				rigid++
			}
		}
		if need := min(rank, count+rigid); need > want {
			want = need // the rigid body modes are added to those asked for
			if round < 20 {
				continue
			}
		}
		if asked == rank {
			want = min(want, size)
		}
		if size < want || size == 0 {
			if round > 8 || asked == rank {
				return nil, &SolveError{"the modes could not be computed: ask for fewer"}
			}
			extra += 8
			continue
		}
		missed, err := s.sturm(ctx, k, m, pairs, want)
		if err != nil {
			return nil, err
		}
		if missed == 0 {
			return pairs[:want], nil
		}
		if round > 8 || asked == rank {
			return nil, &SolveError{fmt.Sprintf("%d modes could not be found in the range asked for", missed)}
		}
		extra += missed + 4
	}
}

// denseModes finds every mode of a small model.
func denseModes(k, m *skyline[float64], shift float64) ([]eigenpair, error) {
	n := k.n
	failed := &SolveError{"the modes could not be computed: the model is too ill-conditioned"}
	dk, dm := mat.NewSymDense(n, nil), mat.NewDense(n, n, nil)
	for j := 0; j < n; j++ {
		mc := m.column(j)
		for i, v := range k.column(j) {
			dk.SetSym(k.first[j]+i, j, v+shift*mc[i])
			dm.Set(k.first[j]+i, j, mc[i])
			dm.Set(j, k.first[j]+i, mc[i])
		}
	}
	// K + σ·M = L·Lᵀ, and L⁻¹·M·L⁻ᵀ·z = μ·z with μ = 1/(λ+σ).
	var ch mat.Cholesky
	if !ch.Factorize(dk) {
		return nil, failed
	}
	var l mat.TriDense
	ch.LTo(&l)
	blas64.Trsm(blas.Left, blas.NoTrans, 1, l.RawTriangular(), dm.RawMatrix())
	blas64.Trsm(blas.Right, blas.Trans, 1, l.RawTriangular(), dm.RawMatrix())
	sym := mat.NewSymDense(n, nil)
	for i := 0; i < n; i++ {
		for j := i; j < n; j++ {
			sym.SetSym(i, j, (dm.At(i, j)+dm.At(j, i))/2)
		}
	}
	var eig mat.EigenSym
	if !eig.Factorize(sym, true) {
		return nil, failed
	}
	mu := eig.Values(nil)
	var z mat.Dense
	eig.VectorsTo(&z)
	blas64.Trsm(blas.Left, blas.Trans, 1, l.RawTriangular(), z.RawMatrix())
	var pairs []eigenpair
	for c := n - 1; c >= 0 && mu[c] > 1e-14*mu[n-1]; c-- {
		phi := make([]float64, n)
		for i := range phi {
			phi[i] = z.At(i, c)
		}
		mass := dot(phi, m.mul(phi))
		if !(mass > 0) {
			break
		}
		for i := range phi {
			phi[i] /= math.Sqrt(mass)
		}
		pairs = append(pairs, eigenpair{lambda: dot(phi, k.mul(phi)), phi: phi})
	}
	sort.SliceStable(pairs, func(a, b int) bool { return pairs[a].lambda < pairs[b].lambda })
	return pairs, nil
}

// startVectors begins with the mass, the found vectors and random ones, which
// cannot be orthogonal to a mode by symmetry.
func startVectors(k, m *skyline[float64], size int, rnd *rand.Rand, found []eigenpair) [][]float64 {
	x := [][]float64{}
	for _, p := range found {
		if len(x) < size {
			x = append(x, m.mul(p.phi))
		}
	}
	for len(x) < size {
		v := make([]float64, k.n)
		for j := range v {
			if d := m.diag(j); d > 0 {
				v[j] = d * rnd.NormFloat64()
			}
		}
		x = append(x, v)
	}
	return x
}

// subspace iterates K⁻¹·M on a set of vectors, until the lowest converge. y are
// the vectors already multiplied by M.
func subspace(ctx context.Context, fact, k, m *skyline[float64], y [][]float64, shift float64, want int) ([]eigenpair, error) {
	var old []float64
	for it := 0; it < 300; it++ {
		if ctx.Err() != nil {
			return nil, interrupted(ctx.Err())
		}
		q := len(y)
		x := make([][]float64, q)
		for i := range x {
			x[i] = append([]float64(nil), y[i]...)
			fact.solve(x[i])
			// Unit size in the energy of K, so that the reduced matrix is well scaled.
			if e := dot(x[i], y[i]); e > 0 {
				f := 1 / math.Sqrt(e)
				for j := range x[i] {
					x[i][j] *= f
					y[i][j] *= f
				}
			}
		}
		// Reduced problem M·z = μ·K·z with μ = 1/(λ+σ): K is positive definite
		// even when some of the degrees of freedom have no mass.
		mx := make([][]float64, q)
		kr, mr := mat.NewSymDense(q, nil), mat.NewSymDense(q, nil)
		for i := range x {
			mx[i] = m.mul(x[i])
		}
		for i := range x {
			for j := i; j < q; j++ {
				kr.SetSym(i, j, (dot(x[i], y[j])+dot(x[j], y[i]))/2)
				mr.SetSym(i, j, (dot(x[i], mx[j])+dot(x[j], mx[i]))/2)
			}
		}
		// An orthonormal basis in K, without the directions that are repeated.
		var ek mat.EigenSym
		if !ek.Factorize(kr, true) {
			return nil, &SolveError{"the modes could not be computed"}
		}
		ev := ek.Values(nil)
		var vk mat.Dense
		ek.VectorsTo(&vk)
		keep := []int{}
		for i, v := range ev {
			if v > 1e-13*ev[q-1] {
				keep = append(keep, i)
			}
		}
		r := len(keep)
		basis := mat.NewDense(q, r, nil)
		for c, i := range keep {
			for j := 0; j < q; j++ {
				basis.Set(j, c, vk.At(j, i)/math.Sqrt(ev[i]))
			}
		}
		var t, red mat.Dense
		t.Mul(mr, basis)
		red.Mul(basis.T(), &t)
		sym := mat.NewSymDense(r, nil)
		for i := 0; i < r; i++ {
			for j := i; j < r; j++ {
				sym.SetSym(i, j, (red.At(i, j)+red.At(j, i))/2)
			}
		}
		var em mat.EigenSym
		if !em.Factorize(sym, true) {
			return nil, &SolveError{"the modes could not be computed"}
		}
		mu := em.Values(nil)
		var vm, z mat.Dense
		em.VectorsTo(&vm)
		z.Mul(basis, &vm)
		top := mu[r-1]
		var pairs []eigenpair
		y = y[:0]
		var now []float64
		for c := r - 1; c >= 0; c-- {
			if mu[c] <= 1e-15*top {
				break // an infinite frequency
			}
			v, w := make([]float64, k.n), make([]float64, k.n)
			f := 1 / math.Sqrt(mu[c])
			for i := range x {
				a := f * z.At(i, c)
				for j := range v {
					v[j] += a * x[i][j]
					w[j] += a * mx[i][j]
				}
			}
			pairs = append(pairs, eigenpair{lambda: 1/mu[c] - shift, phi: v})
			now = append(now, mu[c])
			y = append(y, w)
		}
		done := len(old) == len(now) && it > 1 || len(now) == 0
		for i := 0; i < min(want, len(now)) && done; i++ {
			tol := 1e-13 * now[i]
			if it > 30 { // round-off may not allow more
				tol = 1e-10*now[i] + 1e-14*top
			}
			done = math.Abs(now[i]-old[i]) <= tol
		}
		old = now
		if !done {
			continue
		}
		// The shift cancels the digits of the small eigenvalues: take them from
		// the energy of the mode.
		for i := range pairs {
			p := &pairs[i]
			p.lambda = dot(p.phi, k.mul(p.phi)) / dot(p.phi, m.mul(p.phi))
		}
		sort.SliceStable(pairs, func(a, b int) bool { return pairs[a].lambda < pairs[b].lambda })
		return pairs, nil
	}
	return nil, &SolveError{"the modes did not converge: ask for fewer, or check the stiffnesses and masses"}
}

// isRigid tells whether the energy of a mode is only round-off: compared with
// the sum of its terms without their signs.
func isRigid(k *skyline[float64], p *eigenpair) bool {
	sum := 0.0
	for j := 0; j < k.n; j++ {
		col, f := k.column(j), k.first[j]
		for i, v := range col[:len(col)-1] {
			sum += 2 * math.Abs(v*p.phi[f+i]*p.phi[j])
		}
		sum += col[len(col)-1] * sq(p.phi[j])
	}
	return p.lambda < 1e-12*sum
}

// sturm counts the modes that were missed: the eigenvalues below a value just
// above the last one, against those found.
func (s *system) sturm(ctx context.Context, k, m *skyline[float64], pairs []eigenpair, want int) (int, error) {
	last := pairs[want-1].lambda
	if pairs[want-1].rigid {
		return 0, nil // only rigid modes: there is nothing to separate them from
	}
	gap := 1e-5 * last
	for try := 0; try < 6; try++ {
		sigma := last + gap
		neg, err := combine(1, k, -sigma, m).factorise(ctx)
		var pivot *pivotError
		if errors.As(err, &pivot) {
			gap *= 1.7
			continue
		} else if err != nil {
			return 0, interrupted(err)
		}
		found := 0
		for _, p := range pairs {
			if p.lambda < sigma {
				found++
			}
		}
		return max(0, neg-found), nil
	}
	return 0, &SolveError{"the number of modes could not be checked"}
}

// Mode of vibration, normalised to the mass.
type Mode struct {
	F             float64              `json:"f"`
	Omega         float64              `json:"omega"`
	Period        *float64             `json:"period"`
	Rigid         bool                 `json:"rigid,omitempty"`
	Participation map[string]float64   `json:"participation"`
	EffectiveMass map[string]float64   `json:"effectiveMass"`
	Ratio         map[string]float64   `json:"effectiveMassRatio"`
	Shape         map[string][]float64 `json:"shape"`
}

// ModeSummary is a row of the table of modes.
type ModeSummary struct {
	F          float64            `json:"f"`
	Rigid      bool               `json:"rigid,omitempty"`
	Ratio      map[string]float64 `json:"effectiveMassRatio"`
	Cumulative map[string]float64 `json:"cumulative"`
}

func (s *system) modalAnalysis(ctx context.Context) (*Result, error) {
	k, m := s.matrices()
	pairs, err := s.eigen(ctx, k, m, s.m.dyn.modes)
	if err != nil {
		return nil, err
	}
	r := s.emptyResult()
	s.addModes(r, pairs)
	return r, nil
}

func (s *system) emptyResult() *Result {
	r := &Result{Problem: s.m.Problem, Analysis: s.m.Analysis, ElemType: s.m.elemType, FreeDOFs: s.k.n, Solver: "skyline",
		Profile: s.profile, Summary: &Summary{}, Warnings: append([]string{}, s.m.warnings...)}
	for _, e := range s.eq {
		if e != -2 {
			r.DOFs++
		}
	}
	for k, el := range s.m.elems {
		if math.IsNaN(el.mat.Rho) && s.m.massLine[k] == 0 {
			r.Warnings = append(r.Warnings, fmt.Sprintf("element %d (and maybe others) has no mass: its material has no rho", k))
			break
		}
	}
	return r
}

func (s *system) addModes(r *Result, pairs []eigenpair) {
	s.pairs = pairs
	m := s.m
	names := []string{"x", "y", "z"}[:m.Dim]
	if m.barAxis != (vec3{}) {
		names = names[:1]
	}
	r.TotalMass = map[string]float64{}
	load := make([][]float64, len(names))
	for c := range names {
		var dir vec3
		dir[c] = 1
		load[c], r.TotalMass[names[c]] = s.massTimes(s.influence(dir))
	}
	sum := map[string]float64{}
	for i := range pairs {
		p := &pairs[i]
		// The largest component is positive, so that the sign is always the same.
		big := 0.0
		for _, v := range p.phi {
			if math.Abs(v) > math.Abs(big)*(1+1e-6) {
				big = v
			}
		}
		if big < 0 {
			for j := range p.phi {
				p.phi[j] = -p.phi[j]
			}
		}
		w := p.omega()
		mode := Mode{F: w / (2 * math.Pi), Omega: w, Rigid: p.rigid, Participation: map[string]float64{},
			EffectiveMass: map[string]float64{}, Ratio: map[string]float64{}, Shape: map[string][]float64{}}
		if w > 0 {
			t := 2 * math.Pi / w
			mode.Period = &t
		}
		if p.rigid {
			r.RigidBodyModes++
		}
		for c, name := range names {
			g := dot(p.phi, load[c])
			mode.Participation[name], mode.EffectiveMass[name] = g, g*g
			if t := r.TotalMass[name]; t > 0 {
				mode.Ratio[name] = g * g / t
				sum[name] += g * g / t
			}
		}
		cumulative := map[string]float64{}
		for name, v := range sum {
			cumulative[name] = v
		}
		mode.Shape = s.shape(p.phi)
		r.Modes = append(r.Modes, mode)
		r.Summary.Modes = append(r.Summary.Modes, ModeSummary{mode.F, p.rigid, mode.Ratio, cumulative})
	}
	if r.RigidBodyModes > 0 {
		r.Warnings = append(r.Warnings, fmt.Sprintf("the structure has %d rigid body modes: it is free to move, a support is missing or it is a mechanism", r.RigidBodyModes))
	}
	if elastic := len(pairs) - r.RigidBodyModes; elastic < m.dyn.modes {
		r.Warnings = append(r.Warnings, fmt.Sprintf("the model only has %d elastic modes", elastic))
	}
}

// shape takes a vector on the equations to the nodes of the model.
func (s *system) shape(x []float64) map[string][]float64 {
	out := map[string][]float64{}
	for d, name := range dofNames {
		v, used := make([]float64, len(s.m.Nodes)), false
		for i := range v {
			e := s.eq[6*i+d]
			used = used || e != -2
			if e >= 0 {
				v[i] = x[e]
			}
		}
		if used {
			out[name] = v
		}
	}
	return out
}
