package fem

import (
	"math"
	"math/rand"
	"testing"
)

// testFabric is the fabric of a membrane element, per width: E1 and E2 along the warp and the weft, nu, G.
func testFabric(E1, E2, nu, G float64) *memElem {
	x := &memElem{}
	d := 1 - nu*nu*E2/E1
	x.D = [3][3]float64{{E1 / d, nu * E2 / d, 0}, {nu * E2 / d, E2 / d, 0}, {0, 0, G}}
	x.C = invert3(x.D)
	return x
}

// greenF is a deformation gradient (of two columns) with the Green strain E (E11, E22, 2E12).
func greenF(E [3]float64) [2]vec3 {
	f0 := math.Sqrt(1 + 2*E[0])
	a := E[2] / f0
	return [2]vec3{{f0, 0, 0}, {a, math.Sqrt(1 + 2*E[1] - a*a), 0}}
}

// The wrinkled fabric of tension field theory: uniaxial along the larger principal strain for an isotropic fabric,
// no jump of the stress at the onset of the wrinkles for an orthotropic one with little shear stiffness, and a
// tangent that is the derivative of the stress.
func TestMembraneTensionField(t *testing.T) {
	rng := rand.New(rand.NewSource(1))
	strain := func() [3]float64 {
		return [3]float64{rng.NormFloat64() * 0.01, rng.NormFloat64() * 0.01, rng.NormFloat64() * 0.01}
	}
	iso := testFabric(1e6, 1e6, 0.3, 1e6/2.6)
	states := [3]int{}
	for i := 0; i < 2000; i++ {
		E := strain()
		S, st, e1 := iso.stress(E)
		states[st]++
		if st != 1 {
			continue
		}
		th := math.Atan2(E[2], E[0]-E[1]) / 2
		c, s := math.Cos(th), math.Sin(th)
		sig := 1e6 * e1
		ref := mul3(iso.D, E)
		for k, a := range [3]float64{c * c, s * s, c * s} {
			want := (1-residualStiffness)*sig*a + residualStiffness*ref[k]
			if math.Abs(S[k]-want) > 1e-6*sig {
				t.Fatalf("E %v: S %v, uniaxial %v along the larger principal strain", E, S, want)
			}
		}
	}
	if states[1] < 500 || states[2] < 100 {
		t.Fatalf("states %v: the strains should wrinkle and slacken the fabric often", states)
	}

	ortho := testFabric(1e6, 0.8e6, 0.3, 5e4)
	// onset: along a ray of strains the smaller principal stress of the taut fabric crosses zero
	for i := 0; i < 200; i++ {
		E0, dE := strain(), strain()
		s2 := func(u float64) float64 {
			E := [3]float64{E0[0] + u*dE[0], E0[1] + u*dE[1], E0[2] + u*dE[2]}
			S := mul3(ortho.D, E)
			return (S[0]+S[1])/2 - math.Hypot((S[0]-S[1])/2, S[2])
		}
		a, b := -1.0, 1.0
		if (s2(a) < 0) == (s2(b) < 0) {
			continue
		}
		for it := 0; it < 100; it++ {
			if m := (a + b) / 2; (s2(m) < 0) == (s2(a) < 0) {
				a = m
			} else {
				b = m
			}
		}
		at := func(u float64) [3]float64 {
			S, _, _ := ortho.stress([3]float64{E0[0] + u*dE[0], E0[1] + u*dE[1], E0[2] + u*dE[2]})
			return S
		}
		Sa, Sb := at(a-1e-9), at(b+1e-9)
		scale := math.Abs(Sa[0]) + math.Abs(Sa[1]) + math.Abs(Sa[2]) + 1
		if d := math.Abs(Sa[0]-Sb[0]) + math.Abs(Sa[1]-Sb[1]) + math.Abs(Sa[2]-Sb[2]); d > 1e-4*scale {
			t.Fatalf("the stress jumps by %g of %g at the onset of the wrinkles", d, scale)
		}
	}

	for _, x := range []*memElem{iso, ortho} {
		n := 0
		for i := 0; i < 500; i++ {
			E := strain()
			if _, st, _ := x.stress(E); st != 1 {
				continue
			}
			n++
			D := x.tangentD(1, greenF(E), math.NaN())
			h := 1e-6
			for j := 0; j < 3; j++ {
				ep, em := E, E
				ep[j] += h
				em[j] -= h
				sp, _, _ := x.stress(ep)
				sm, _, _ := x.stress(em)
				for k := 0; k < 3; k++ {
					if want := (sp[k] - sm[k]) / (2 * h); math.Abs(D[k][j]-want) > 1e-4*x.D[0][0] {
						t.Fatalf("E %v: D[%d][%d] %g, difference of the stress %g", E, k, j, D[k][j], want)
					}
				}
			}
		}
		if n < 100 {
			t.Fatalf("%d wrinkled strains", n)
		}
	}
}
