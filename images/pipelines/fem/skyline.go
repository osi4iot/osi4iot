package fem

import (
	"context"
	"fmt"
	"math"
	"math/cmplx"
)

type scalar interface{ float64 | complex128 }

func modulus[T scalar](x T) float64 {
	switch v := any(x).(type) {
	case float64:
		return math.Abs(v)
	case complex128:
		return cmplx.Abs(v)
	}
	return 0
}

// skyline is a symmetric matrix (not Hermitian when complex) stored by columns,
// each from its first non-zero row down to the diagonal.
type skyline[T scalar] struct {
	n     int
	first []int // first stored row of each column
	start []int // position in v of the first stored row
	v     []T
}

func newSkyline[T scalar](first []int) *skyline[T] {
	s := &skyline[T]{n: len(first), first: first, start: make([]int, len(first)+1)}
	for j, f := range first {
		s.start[j+1] = s.start[j] + j - f + 1
	}
	s.v = make([]T, s.start[s.n])
	return s
}

// column returns the stored part of column j, from row first[j] to the diagonal.
func (s *skyline[T]) column(j int) []T { return s.v[s.start[j]:s.start[j+1]] }

// add accumulates on the entry (i, j), which must be inside the profile.
func (s *skyline[T]) add(i, j int, x T) {
	if i > j {
		i, j = j, i
	}
	s.v[s.start[j]+i-s.first[j]] += x
}

func (s *skyline[T]) diag(j int) T { return s.v[s.start[j+1]-1] }

func (s *skyline[T]) clone() *skyline[T] {
	c := *s
	c.v = append([]T(nil), s.v...)
	return &c
}

// mul returns A·x. It must not be called on a factorised matrix.
func (s *skyline[T]) mul(x []T) []T {
	y := make([]T, s.n)
	for j := 0; j < s.n; j++ {
		col, f := s.column(j), s.first[j]
		var sum T
		for k, a := range col[:len(col)-1] {
			y[f+k] += a * x[j]
			sum += a * x[f+k]
		}
		y[j] += sum + col[len(col)-1]*x[j]
	}
	return y
}

// pivotError reports an equation whose pivot vanishes.
type pivotError struct{ eq int }

func (e *pivotError) Error() string { return fmt.Sprintf("zero pivot in equation %d", e.eq) }

// pivotTol is the smallest pivot accepted, relative to the diagonal before
// eliminating. The flexibility of a long chain of elements lowers its last
// pivots, so it cannot be much larger.
const pivotTol = 1e-12

// factorise replaces the matrix by its L·D·Lᵀ factors, without pivoting. It
// returns the number of negative pivots: the eigenvalues below zero of a real
// matrix (Sturm).
func (s *skyline[T]) factorise(ctx context.Context) (negative int, err error) {
	for j := 0; j < s.n; j++ {
		if j%64 == 0 && ctx.Err() != nil {
			return 0, ctx.Err()
		}
		cj, fj := s.column(j), s.first[j]
		h := j - fj
		scale := modulus(cj[h])
		for i := fj + 1; i < j; i++ {
			ci, fi := s.column(i), s.first[i]
			from := max(fi, fj)
			if from < i {
				a, b := ci[from-fi:i-fi], cj[from-fj:i-fj]
				var sum T
				for k, x := range a {
					sum += x * b[k]
				}
				cj[i-fj] -= sum
			}
		}
		d := cj[h]
		for k := 0; k < h; k++ {
			u := cj[k]
			l := u / s.diag(fj+k)
			d -= l * u
			cj[k] = l
		}
		cj[h] = d
		if m := modulus(d); !(m > pivotTol*scale) || math.IsInf(m, 0) {
			return negative, &pivotError{j}
		}
		if r, ok := any(d).(float64); ok && r < 0 {
			negative++
		}
	}
	return negative, nil
}

// solve overwrites b with the solution; the matrix must be factorised.
func (s *skyline[T]) solve(b []T) {
	for j := 0; j < s.n; j++ {
		col, f := s.column(j), s.first[j]
		sum := b[j]
		for k, l := range col[:len(col)-1] {
			sum -= l * b[f+k]
		}
		b[j] = sum
	}
	for j := 0; j < s.n; j++ {
		b[j] /= s.diag(j)
	}
	for j := s.n - 1; j >= 0; j-- {
		col, f, x := s.column(j), s.first[j], b[j]
		for k, l := range col[:len(col)-1] {
			b[f+k] -= l * x
		}
	}
}

// work estimates the operations of the factorisation.
func work(first []int) float64 {
	w := 0.0
	for j, f := range first {
		w += 0.5 * sq(float64(j-f))
	}
	return w
}
