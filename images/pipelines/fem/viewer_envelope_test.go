package fem

import (
	"context"
	"fmt"
	"math"
	"strings"
	"testing"
)

const spectrumDynamics = `{"name":"EC8","label":"EN 1998-1","analysis":{"type":"spectrum","modes":%d,"directions":{"x":1,"y":0.7},"modalCombination":%q,"directionCombination":%q,
	"spectrum":{"ec8":{"ag":2.5,"ground":"C"}}},"masses":[{"elements":1,"mPerLength":800}]}`

// quadratic is the spectrum of a file at a vertex, by its definition (docs/formato_resultados_fem.md, section 6).
func (f *fakeViewer) quadratic(mesh, v int, field string, s ViewerSpectrum) float64 {
	m := f.Results.Metadata
	var one []float64
	for _, d := range s.Directions {
		sum := 0.0
		for i, a := range s.States {
			for j, b := range s.States {
				rho := 0.0
				if i == j {
					rho = 1
				} else if s.Rule == "CQC" {
					rho = cqc(m.States[a-1].Frequency, m.States[b-1].Frequency, s.Damping)
				}
				sum += rho * d.Peaks[i] * d.Peaks[j] * f.field(mesh, v, field, f.only(a)) * f.field(mesh, v, field, f.only(b))
			}
		}
		one = append(one, d.Factor*math.Sqrt(math.Max(0, sum)))
	}
	if s.DirectionRule == "SRSS" || len(one) == 1 {
		return math.Hypot(one[0], append(one, 0)[1])
	}
	return math.Max(one[0]+0.3*one[1], one[1]+0.3*one[0])
}

func (f *fakeViewer) only(id int) []float64 {
	q := make([]float64, len(f.Results.MeshResults[0].ResultFields["Disp_X"].DefaultModalValues))
	q[id-1] = 1
	return q
}

// The spectrum of the file gives what the response spectrum analysis does.
func TestSuperposedSpectrum(t *testing.T) {
	for _, rule := range [][2]string{{"CQC", "SRSS"}, {"SRSS", "30%"}} {
		dynamics := fmt.Sprintf(spectrumDynamics, 4, rule[0], rule[1])
		f := view(t, portal(0, portalCases), `{"superposition":{"dynamics":[`+dynamics+`],"combinations":[{"name":"seismic","factors":{"G":1,"Q":0.3,"EC8":1}}]}}`)
		m := f.Results.Metadata
		if len(m.Spectra) != 1 || m.Spectra[0].Rule != rule[0] || m.Spectra[0].DirectionRule != rule[1] || len(m.Spectra[0].States) != 4 || len(m.Spectra[0].Directions) != 2 || m.Spectra[0].Directions[1].Factor != 0.7 {
			t.Fatalf("spectra %+v", m.Spectra)
		}
		if m.DefaultCombination != "seismic" || len(m.Histories) != 0 || len(m.Sequences) != 0 || m.Animation != nil {
			t.Errorf("default %q, %d histories, %d sequences", m.DefaultCombination, len(m.Histories), len(m.Sequences))
		}
		r := f.Dynamics["EC8"]
		if r == nil || r.Spectrum == nil {
			t.Fatal("there is no result of the spectrum")
		}
		// the force of the bars, and the displacement of the nodes on their axes
		for force, want := range map[string][][]float64{"N": r.Elements.N, "Vy": r.Elements.Vy, "Mz": r.Elements.Mz} {
			k := f.index(t, "fem_mesh_"+force)
			got, top := 0.0, 0.0
			for v := range f.pos[k] {
				got = math.Max(got, f.quadratic(k, v, forceFields[force], m.Spectra[0]))
			}
			for _, list := range want {
				for _, x := range list {
					top = math.Max(top, x)
				}
			}
			near(t, strings.Join(rule[:], " ")+" "+force, got, top, 2e-5*top)
		}
		// the colour scale takes in both ends
		seismic := f.mix(t, map[string]float64{"G": 1, "Q": 0.3}, 0)
		k := f.index(t, "fem_mesh_Mz")
		lo, hi := 0.0, 0.0
		for v := range f.pos[k] {
			x, e := f.field(k, v, "Bending_Moment_Z", seismic), f.quadratic(k, v, "Bending_Moment_Z", m.Spectra[0])
			lo, hi = math.Min(lo, x-e), math.Max(hi, x+e)
		}
		for _, fd := range m.ResultFields {
			if fd.ResultName == "Bending_Moment_Z" {
				near(t, "least", fd.MinValue, lo, 1e-5*(hi-lo))
				near(t, "greatest", fd.MaxValue, hi, 1e-5*(hi-lo))
			}
			if fd.Derived != nil && !(fd.MaxValue > 1e-5) { // of the combinations that have it
				t.Errorf("%s goes to %g", fd.ResultName, fd.MaxValue)
			}
		}
	}
}

// The envelope is the least and the greatest of each combination in each instant, and of both ends of the spectrum.
func TestSuperposedEnvelope(t *testing.T) {
	dynamics := fmt.Sprintf(`{"name":"quake_x","analysis":%s,"functions":%s,"masses":[{"elements":1,"mPerLength":800}]},`, fmt.Sprintf(quakeAnalysis, 3, "x"), quake) + fmt.Sprintf(spectrumDynamics, 3, "CQC", "SRSS")
	combinations := `"combinations":[{"name":"a","factors":{"G":1,"Q":0.3,"quake_x":1}},{"name":"b","factors":{"G":1,"quake_x":-1.2}},{"name":"c","factors":{"G":1,"Q":0.3,"EC8":0.8}}]`
	f := view(t, portal(-0.002, portalCases), `{"symbols":true,"superposition":{"dynamics":[`+dynamics+`],`+combinations+`,"envelope":{"name":"all","combinations":["a","b","c","mine"]},"show":"all"}}`)
	m := f.Results.Metadata
	n := len(m.States)
	if m.DefaultCombination != "all" || len(m.Sequences) != 1 || m.Sequences[0].Axis != "envelope" || m.Sequences[0].Entries[0] != n+1 || m.Sequences[0].Entries[1] != n+2 || len(m.ModeScales) != n+2 {
		t.Fatalf("%d states, sequences %+v, default %q", n, m.Sequences, m.DefaultCombination)
	}
	// the modes of the earthquake are those of the spectrum
	if fmt.Sprint(m.Spectra[0].States) != fmt.Sprint(m.Histories[0].States[:3]) {
		t.Errorf("states %v and %v", m.Spectra[0].States, m.Histories[0].States)
	}
	for _, c := range []struct{ mesh, field string }{{"fem_mesh", "Disp_X"}, {"fem_mesh", "Axial_Stress"}, {"fem_mesh_Mz", "Bending_Moment_Z"}} {
		k := f.index(t, c.mesh)
		if f.Results.MeshResults[k].ResultFields[c.field].ModalValues == nil {
			continue
		}
		for v := 0; v < len(f.pos[k]); v += 1 + len(f.pos[k])/12 {
			lo, hi := math.Inf(1), math.Inf(-1)
			of := make([]float64, n)
			for s := range of {
				of[s] = f.field(k, v, c.field, f.only(s+1))
			}
			add := func(factors map[string]float64, frame int, e float64) {
				x := 0.0
				for s, q := range f.mix(t, factors, frame) {
					x += q * of[s]
				}
				lo, hi = math.Min(lo, x-e), math.Max(hi, x+e)
			}
			for frame := range m.Histories[0].Values {
				add(map[string]float64{"G": 1, "Q": 0.3, "quake_x": 1, "imposed": 1}, frame, 0)
				add(map[string]float64{"G": 1, "quake_x": -1.2, "imposed": 1}, frame, 0)
			}
			add(map[string]float64{"G": 1, "Q": 0.3, "imposed": 1}, 0, 0.8*f.quadratic(k, v, c.field, m.Spectra[0]))
			add(map[string]float64{"G": 1, "Q": 0.3, "T": -0.5, "imposed": 1}, 0, 0)
			tol := 1e-5 * math.Max(1e-9, hi-lo)
			near(t, c.field+" min", f.field(k, v, c.field, f.only(n+1)), lo, tol)
			near(t, c.field+" max", f.field(k, v, c.field, f.only(n+2)), hi, tol)
		}
	}
	for _, fd := range m.ResultFields {
		if !(fd.MaxValue > fd.MinValue) {
			t.Errorf("%s: %g to %g", fd.ResultName, fd.MinValue, fd.MaxValue)
		}
	}
}

func TestSuperposedSpectrumErrors(t *testing.T) {
	dynamics := `"dynamics":[` + fmt.Sprintf(spectrumDynamics, 2, "CQC", "SRSS") + `,` + strings.Replace(fmt.Sprintf(spectrumDynamics, 2, "CQC", "SRSS"), `"EC8"`, `"EC8_b"`, 1) + `]`
	export := func(options string) error {
		m, err := ParseJSON([]byte(portal(0, portalCases)))
		if err != nil {
			t.Fatal(err)
		}
		_, err = ExportViewer(context.Background(), m, Options{}, jsonValue(t, options))
		return err
	}
	for options, want := range map[string]string{
		`{"superposition":{` + dynamics + `,"combinations":[{"name":"x","factors":{"EC8":1,"EC8_b":1}}]}}`: "one spectrum",
		`{"superposition":{"envelope":{"combinations":["nothing"]}}}`:                                      "no combination",
		`{"superposition":{"envelope":{"name":"a b"}}}`:                                                    "1 to 60 letters",
		`{"superposition":{"envelope":{"nme":"a"}}}`:                                                       "nme",
	} {
		if err := export(options); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: %v, want %q", options, err, want)
		}
	}
	// a message cannot show them
	m, _ := ParseJSON([]byte(portal(0, portalCases)))
	if _, err := UpdateViewer(context.Background(), m, Options{}, jsonValue(t, `{"superposition":{"envelope":true,"show":"envelope"}}`)); err == nil || !strings.Contains(err.Error(), "femResultsModalValues") {
		t.Error(err)
	}
	m, _ = ParseJSON([]byte(portal(0, portalCases)))
	u, err := UpdateViewer(context.Background(), m, Options{}, jsonValue(t, `{"superposition":{"envelope":true}}`))
	if err != nil || len(u.Meshes[0].Values[0]) != len(u.States) {
		t.Error(err)
	}
}

func jsonValue(t *testing.T, s string) any {
	t.Helper()
	v, err := decodeJSON([]byte(s))
	if err != nil {
		t.Fatal(err)
	}
	return v
}
