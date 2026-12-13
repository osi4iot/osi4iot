package fem

import (
	"math"
	"testing"
)

// The law of finite strains: its tangent is the derivative of its stress, also with equal stretches; a rotation of the
// directions turns its stress; for small strains it is the one of small strains.
func TestFiniteLaw(t *testing.T) {
	l := j2Law{K: 160e9, G: 80e9, fy: 400e6, H: 1e9, Hk: 5e8, finite: true}
	st := j2State{ep: [6]float64{0.02, -0.015, -0.005, 0.01, -0.02, 0.005}, alpha: 0.03, beta: [6]float64{1e7, -2e7, 1e7, 5e6, 0, 3e6}}
	for name, E := range map[string][6]float64{
		"large":      {0.4, -0.2, 0.05, 0.3, -0.2, 0.1},
		"equal":      {0.1, 0.1, 0.1, 0, 0, 0},
		"two equal":  {0.3, -0.15, -0.15, 0, 0, 0},
		"near equal": {0.1, 0.1 + 1e-5, 0.1 - 2e-5, 1e-5, 2e-5, 0},
		"small":      {1e-5, -2e-5, 1e-5, 3e-5, 0, 0},
	} {
		S, c, _, _ := l.update(E, 1e-3, st, true)
		for j := range 6 {
			h := 1e-6
			a, b := E, E
			a[j] += h
			b[j] -= h
			sa, _, _, _ := l.update(a, 1e-3, st, false)
			sb, _, _, _ := l.update(b, 1e-3, st, false)
			for i := range 6 {
				if num := (sa[i] - sb[i]) / (2 * h); math.Abs(num-c[i][j]) > 2e-5*l.K {
					t.Errorf("%s: c[%d][%d] = %g, %g", name, i, j, c[i][j], num)
				}
				if math.Abs(c[i][j]-c[j][i]) > 1e-9*l.K {
					t.Errorf("%s: not symmetric at %d %d", name, i, j)
				}
			}
		}
		if name == "small" {
			small := l
			small.finite = false
			s2, _, _, _ := small.update(E, 1e-3, st, true)
			for i := range 6 {
				if math.Abs(S[i]-s2[i]) > 1e-2*l.fy {
					t.Errorf("small strains: %g, %g", S[i], s2[i])
				}
			}
		}
	}
}

// A bar pulled to 1.5 times its length (and pressed to 0.6): its force is the true stress fy + H·ε, ε the logarithmic
// plastic strain, on the area left by a flow that keeps the volume, in 2D and 3D, by Newton and by the explicit method.
func TestFiniteBar(t *testing.T) {
	const E, nu, fy, H = 2e11, 0.3, 4e8, 1e9
	for _, typ := range []string{"HEXA8", "TETRA4", "TETRA10", "WEDGE6", "PYRA5", "QU04", "QU08"} {
		for _, stretch := range []float64{1.5, 0.6} {
			for _, method := range []string{"static", "explicit"} {
				if method == "explicit" && typ != "HEXA8" && typ != "WEDGE6" && typ != "PYRA5" && typ != "QU04" {
					continue
				}
				g, area := map[string]any{}, 0.01
				supports := []any{map[string]any{"nodes": map[string]any{"x": 0}, "fix": []any{"ux"}}, map[string]any{"nodes": map[string]any{"y": 0}, "fix": []any{"uy"}},
					map[string]any{"nodes": map[string]any{"x": 0.2}, "fix": map[string]any{"ux": 0.2 * (stretch - 1)}}}
				if elemTypes[typ].dim == 3 {
					g, _ = Generate("brick", map[string]any{"lx": 0.2, "ly": 0.1, "lz": 0.1, "nx": 2, "ny": 1, "nz": 1, "elemType": typ})
					supports = append(supports, map[string]any{"nodes": map[string]any{"z": 0}, "fix": []any{"uz"}})
				} else {
					g, _ = Generate("rect", map[string]any{"lx": 0.2, "ly": 0.1, "nx": 2, "ny": 1, "elemType": typ})
					area = 0.1
				}
				analysis := map[string]any{"type": "static", "geometry": "nonlinear", "increments": 20}
				model := map[string]any{"problem": "structural", "elemType": typ, "nodes": g["nodes"], "elements": g["elements"], "supports": supports,
					"materials": map[string]any{"m": map[string]any{"E": E, "nu": nu, "rho": 7850, "fy": fy}}, "analysis": analysis,
					"properties": []any{map[string]any{"elements": "all", "material": "m", "plasticity": map[string]any{"hardening": H}}}}
				if area == 0.1 {
					model["sections"], model["planeType"] = map[string]any{"s": map[string]any{"t": 1}}, "planeStress"
				}
				if method == "explicit" {
					model["analysis"] = map[string]any{"type": "transient", "geometry": "nonlinear", "method": "explicit", "dt": 2e-4, "steps": 50,
						"damping": map[string]any{"rayleigh": map[string]any{"alpha": 1000, "beta": 0}}}
				}
				r := solveModel(t, model)
				f := 0.0
				if method == "explicit" {
					f = math.Abs(r.Explicit.Drive[50][0])
				} else {
					if !r.Convergence.Converged {
						t.Fatalf("%s %g: %+v", typ, stretch, r.Convergence)
					}
					for _, v := range r.Reactions["fx"] {
						f += math.Max(0, v)
					}
				}
				// T = fy + H·(ε − T/E)
				eps := math.Abs(math.Log(stretch))
				sig := (fy + H*eps) / (1 + H/E)
				want := sig * area / stretch // T·ε̇·V₀ = F·L̇: exact
				t.Logf("%s %s %g: force %.6g, %.6g; plastic strain %.5g", typ, method, stretch, f, want, r.Plastic.MaxPlasticStrain)
				tol := 1e-4
				if method == "explicit" {
					tol = 0.03 // (the bar vibrates)
				}
				near(t, typ+" "+method+" force", f, want, tol)
				near(t, typ+" plastic strain", r.Plastic.MaxPlasticStrain, eps-sig/E, math.Max(tol, 1e-3))
			}
		}
	}
}
