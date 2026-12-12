package fem

import (
	"context"
	"encoding/base64"
	"encoding/binary"
	"fmt"
	"math"
	"strings"
	"testing"
)

func unpack(t *testing.T, s string) []uint32 {
	t.Helper()
	data, err := base64.StdEncoding.DecodeString(s)
	if err != nil || len(data)%4 != 0 {
		t.Fatalf("%v, %d bytes", err, len(data))
	}
	out := make([]uint32, len(data)/4)
	for i := range out {
		out[i] = binary.LittleEndian.Uint32(data[4*i:])
	}
	return out
}

// unpackInts reads the integers of a mesh: uint16 or uint32.
func unpackInts(t *testing.T, s string, small bool) []uint32 {
	t.Helper()
	if !small {
		return unpack(t, s)
	}
	data, err := base64.StdEncoding.DecodeString(s)
	if err != nil || len(data)%2 != 0 {
		t.Fatalf("%v, %d bytes", err, len(data))
	}
	out := make([]uint32, len(data)/2)
	for i := range out {
		out[i] = uint32(binary.LittleEndian.Uint16(data[2*i:]))
	}
	return out
}

// valuesOf reads the values of a field of a mesh at each point (by its label with perLabel).
func valuesOf(t *testing.T, mesh ViewerUpdateMesh, text string) []float64 {
	t.Helper()
	raw := unpack(t, text)
	out := make([]float64, len(raw))
	for i, b := range raw {
		out[i] = float64(math.Float32frombits(b))
	}
	if !mesh.PerLabel {
		return out
	}
	labelOf := unpackInts(t, mesh.LabelOf, mesh.Uint16)
	if len(out) != len(mesh.Labels) {
		t.Fatalf("%s: %d values for %d labels", mesh.Name, len(out), len(mesh.Labels))
	}
	at := make([]float64, len(labelOf))
	for p, label := range labelOf {
		at[p] = out[label-1]
	}
	return at
}

// The integers as uint16 when they fit.
func TestPackInts(t *testing.T) {
	list := []int{1, 2, 65535}
	if got := unpackInts(t, packInts(list, true), true); fmt.Sprint(got) != "[1 2 65535]" {
		t.Errorf("uint16 %v", got)
	}
	if got := unpackInts(t, packInts(append(list, 70000), false), false); fmt.Sprint(got) != "[1 2 65535 70000]" {
		t.Errorf("uint32 %v", got)
	}
}

// The message draws the same as the files of ToViewer.
func TestViewerUpdate(t *testing.T) {
	for name, model := range map[string]string{
		"static": dynBeam(clamped, `[{"elements":0,"at":0.3,"fy":-30}]`, `{"type":"static"}`, ""),
		"modal":  dynBeam(clamped, `[]`, `{"type":"modal","modes":3}`, ""),
		"shell": `{"problem":"structural","elemType":"SHELL3D","nodes":[[0,0,0],[1,0,0],[0,2,0]],"elements":[[0,1,2]],"materials":{"m":{"E":1000}},
		"sections":{"s":{"t":0.1}},"supports":[{"nodes":[0,1],"fix":"fixed"}],"loads":[{"elements":"all","p":-1}]}`,
		"thermal": `{"problem":"thermal","elemType":"TR03","nodes":[[0,0],[1,0],[0,1]],"elements":[[0,1,2]],"materials":{"m":{"k":5}},
		"sections":{"s":{"t":0.1}},"temperatures":[{"nodes":0,"T":10},{"nodes":1,"T":30}]}`,
	} {
		f := view(t, model, `{}`)
		m, err := ParseJSON([]byte(model))
		if err != nil {
			t.Fatal(err)
		}
		u, err := UpdateViewer(context.Background(), m, Options{}, nil)
		if err != nil {
			t.Fatal(name, err)
		}
		moves := name != "thermal"
		drawn := "[Disp_X Disp_Z Disp_Y] [1 1 1]" // 2D: its y goes up
		if name == "shell" {
			drawn = "[Disp_X Disp_Y Disp_Z] [1 -1 1]"
		}
		if len(u.Axes) != 3 || fmt.Sprint(u.Axes) != fmt.Sprint(f.Results.Metadata.Axes) {
			t.Errorf("%s: axes %v", name, u.Axes)
		}
		if fmt.Sprint(u.DeformationFields, u.DeformationSigns) != fmt.Sprint(f.Results.Metadata.DeformationFields, f.Results.Metadata.DeformationSigns) ||
			moves != (fmt.Sprint(u.DeformationFields, u.DeformationSigns) == drawn) || !moves && u.DeformationSigns != nil {
			t.Errorf("%s: deformation %v %v", name, u.DeformationFields, u.DeformationSigns)
		}
		if len(u.Meshes) != len(f.names) || len(u.Fields) != f.Layout.Fields || len(u.Coefs) != len(f.Layout.ModeScales) {
			t.Fatalf("%s: %d meshes, %d fields, %d modes", name, len(u.Meshes), len(u.Fields), len(u.Coefs))
		}
		for i, mesh := range u.Meshes {
			points, index := unpack(t, mesh.Points), unpackInts(t, mesh.Index, mesh.Uint16)
			if !mesh.Uint16 {
				t.Errorf("%s: %s of %d points has uint32 indices", name, mesh.Name, len(points)/3)
			}
			if mesh.Name != f.names[i] || len(index) != len(f.pos[i]) {
				t.Fatalf("%s: mesh %s of %d vertices", name, mesh.Name, len(index))
			}
			for v, p := range index {
				for c := range 3 {
					if x := float64(math.Float32frombits(points[3*(int(p)-1)+c])); math.Abs(x-f.pos[i][v][c]) > 1e-6 {
						t.Fatalf("%s: vertex %d is at %g, want %g", name, v, x, f.pos[i][v][c])
					}
				}
			}
			for k, fd := range u.Fields {
				for s, text := range mesh.Values[k] {
					if text == "" {
						continue
					}
					want := f.Results.MeshResults[i].ResultFields[fd.ResultName].ModalValues[fmt.Sprintf("%s__%d", fd.ResultName, s+1)].Array
					got := valuesOf(t, mesh, text)
					if len(got) != len(want) {
						t.Fatalf("%s: %d values of %s, want %d", name, len(got), fd.ResultName, len(want))
					}
					for j := range got {
						if math.Abs(got[j]-want[j]) > 1e-6*(1+math.Abs(want[j])) {
							t.Fatalf("%s: %s", name, fd.ResultName)
						}
					}
				}
			}
			if (mesh.Diagram != nil) != (f.Results.MeshResults[i].Diagram != nil) || (mesh.Rings != "") != (f.Results.MeshResults[i].Rings != nil) {
				t.Errorf("%s: the marks of %s", name, mesh.Name)
			}
		}
	}
}

// The symbols carry only the displacements that move them: they have their own colour.
func TestViewerUpdateSymbols(t *testing.T) {
	symbolsByDefault = true
	defer func() { symbolsByDefault = false }()
	model := dynBeam(clamped, `[{"elements":0,"at":0.3,"fy":-30}]`, `{"type":"static"}`, "")
	m, err := ParseJSON([]byte(model))
	if err != nil {
		t.Fatal(err)
	}
	u, err := UpdateViewer(context.Background(), m, Options{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	f := view(t, model, `{}`)
	symbols, byLabel := 0, map[string]bool{}
	for i, mesh := range u.Meshes {
		byLabel[mesh.Symbols] = mesh.PerLabel
		if mesh.Name != f.names[i] {
			t.Fatalf("mesh %s, want %s", mesh.Name, f.names[i])
		}
		for k, fd := range u.Fields {
			for s, text := range mesh.Values[k] {
				if text == "" {
					continue
				}
				want := f.Results.MeshResults[i].ResultFields[fd.ResultName].ModalValues[fmt.Sprintf("%s__%d", fd.ResultName, s+1)].Array
				got := valuesOf(t, mesh, text)
				for j := range got {
					if math.Abs(got[j]-want[j]) > 1e-6*(1+math.Abs(want[j])) {
						t.Fatalf("%s: %s at %d is %g, want %g", mesh.Name, fd.ResultName, j, got[j], want[j])
					}
				}
			}
		}
		for k, fd := range u.Fields {
			sent := false
			for _, text := range mesh.Values[k] {
				sent = sent || text != ""
			}
			if mesh.Symbols != "" && sent && !isDisplacement(fd.ResultName) {
				t.Errorf("%s has %s", mesh.Name, fd.ResultName)
			}
			if mesh.Symbols == "" && mesh.Diagram == nil && fd.ResultName == "Disp_Magnitude" && !sent {
				t.Errorf("%s has no %s", mesh.Name, fd.ResultName)
			}
		}
		if mesh.Symbols != "" {
			symbols++
		}
	}
	if symbols == 0 {
		t.Error("no symbols")
	}
	// the supports and the reactions move with their nodes, by label; the load on the bar with the bar, point by point
	if !byLabel["supports"] || !byLabel["reactions"] || byLabel["loads"] || byLabel[""] {
		t.Errorf("by label %v", byLabel)
	}
}

// The meshes do not depend on the loads: an update is of the same model.
func TestViewerUpdateNames(t *testing.T) {
	var first string
	for _, at := range []string{"0.1", "0.5", "0.9"} {
		m, err := ParseJSON([]byte(dynBeam(clamped, `[{"elements":0,"at":`+at+`,"fy":-30}]`, `{"type":"static"}`, "")))
		if err != nil {
			t.Fatal(err)
		}
		u, err := UpdateViewer(context.Background(), m, Options{}, nil)
		if err != nil {
			t.Fatal(err)
		}
		var names []string
		for _, x := range u.Meshes {
			names = append(names, x.Name)
		}
		if got := strings.Join(names, ","); first == "" {
			first = got
		} else if got != first {
			t.Errorf("%s, and %s", got, first)
		}
	}
}

func TestViewerUpdateTooLarge(t *testing.T) {
	mesh, err := Generate("rect", map[string]any{"lx": 1.0, "ly": 1.0, "nx": 80.0, "ny": 80.0, "elemType": "SHELL3D"})
	if err != nil {
		t.Fatal(err)
	}
	for k, v := range map[string]string{"problem": `"structural"`, "materials": `{"m":{"E":1000,"nu":0.3}}`, "sections": `{"s":{"t":0.1}}`,
		"supports": `[{"nodes":"left","fix":"fixed"}]`, "loads": `[{"elements":"all","p":-1}]`} {
		mesh[k], _ = decodeJSON([]byte(v))
	}
	m, err := Parse(mesh)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := UpdateViewer(context.Background(), m, Options{}, nil); err == nil || !strings.Contains(err.Error(), "too large for a message") {
		t.Errorf("%v", err)
	}
}

func TestViewerDiagramsOption(t *testing.T) {
	model := dynBeam(clamped, `[{"nodes":1,"fy":-3}]`, `{"type":"static"}`, "")
	for options, want := range map[string]string{`{}`: "N,Vy,Mz", `{"diagrams":["Mz"]}`: "Mz", `{"diagrams":[]}`: ""} {
		f := view(t, model, options)
		var got []string
		for _, n := range f.names[1:] {
			got = append(got, strings.TrimPrefix(n, "fem_mesh_"))
		}
		if strings.Join(got, ",") != want {
			t.Errorf("%s: strips %v", options, got)
		}
		forces := 0
		for _, fd := range f.Results.Metadata.ResultFields {
			for _, name := range forceFields {
				if fd.ResultName == name {
					forces++
				}
			}
		}
		if forces != len(got) {
			t.Errorf("%s: %d forces to choose and %d strips", options, forces, len(got))
		}
	}
}

// A force that is only rounding has no size, and a scale given by the script is marked.
func TestViewerDiagramScale(t *testing.T) {
	model := dynBeam(clamped, `[{"elements":0,"at":0.3,"fy":-30}]`, `{"type":"static"}`, "")
	f := view(t, model, `{"diagramScales":{"Vy":0.01}}`)
	for _, m := range f.Results.MeshResults[1:] {
		d := m.Diagram
		switch d.Field {
		case "Axial_Force":
			near(t, "N", d.Scale, 0, 1)
		case "Shear_Y":
			near(t, "V", d.Scale, 0.01, 1e-9)
		case "Bending_Moment_Z":
			near(t, "M", d.Scale, 0.2*4/(30*1.2), 1e-6)
		}
		if d.Fixed != (d.Field == "Shear_Y") {
			t.Errorf("%s: fixed %v", d.Field, d.Fixed)
		}
	}
}

// geometry false: the same results without the mesh, and the values that repeat only once
func TestViewerUpdateSameShape(t *testing.T) {
	nodes, els, root, _ := tube(0.1, 1.0, 24, 10)
	nm := len(els)
	all := append([][]int{}, els...)
	for j := range 10 {
		all = append(all, []int{root[6] + 24*j, root[6] + 24*(j+1)})
	}
	m, err := Parse(roundTrip(t, map[string]any{
		"problem": "structural", "elemType": "MEMBRANE3", "nodes": nodes, "elements": all,
		"materials": map[string]any{"fabric": map[string]any{"E": 5e6, "nu": 0.3}, "strap": map[string]any{"E": 1e5}},
		"sections":  map[string]any{"s": map[string]any{"t": 1}, "c": map[string]any{"A": 1}},
		"properties": []any{map[string]any{"elements": map[string]any{"from": 0, "to": nm - 1}, "material": "fabric", "section": "s"},
			map[string]any{"elements": map[string]any{"from": nm, "to": len(all) - 1}, "elemType": "CABLE3D", "material": "strap", "section": "c"}},
		"supports": []any{map[string]any{"nodes": root, "fix": "pinned"}},
		"chambers": []any{map[string]any{"elements": map[string]any{"from": 0, "to": nm - 1}, "p": 10000}},
		"analysis": map[string]any{"type": "membrane"},
	}))
	if err != nil {
		t.Fatal(err)
	}
	whole, err := UpdateViewer(context.Background(), m, Options{}, map[string]any{"name": "tube"})
	if err != nil {
		t.Fatal(err)
	}
	short, err := UpdateViewer(context.Background(), m, Options{}, map[string]any{"name": "tube", "geometry": false})
	if err != nil {
		t.Fatal(err)
	}
	runs := map[string]bool{}
	for i, mesh := range short.Meshes {
		w := whole.Meshes[i]
		points, vertices := len(unpack(t, w.Points))/3, len(unpackInts(t, w.Index, w.Uint16))
		if mesh.Points != "" || mesh.Index != "" || mesh.Same == nil || *mesh.Same != [2]int{points, vertices} || w.Same != nil {
			t.Fatalf("%s: same %v, want %d points and %d vertices", mesh.Name, mesh.Same, points, vertices)
		}
		for f := range mesh.Values {
			for k, text := range mesh.Values[f] {
				n, rest := 1, text
				if a, b, ok := strings.Cut(text, "*"); ok {
					if _, err := fmt.Sscan(a, &n); err != nil {
						t.Fatal(err)
					}
					rest = b
					runs[a] = true
				}
				var got []uint32
				for _, v := range unpack(t, rest) {
					for range n {
						got = append(got, v)
					}
				}
				if want := unpack(t, w.Values[f][k]); fmt.Sprint(got) != fmt.Sprint(want) {
					t.Fatalf("%s, %s: other values", mesh.Name, short.Fields[f].ResultName)
				}
			}
		}
	}
	// (the mesh of so few cables is filled up to the fewest vertices: not in runs of 24)
	if !runs["3"] || !runs["6"] || !runs["4"] {
		t.Fatalf("runs %v", runs)
	}
	if _, err := UpdateViewer(context.Background(), m, Options{}, map[string]any{"geometry": 1}); err == nil {
		t.Fatal("geometry: 1 is taken")
	}
}
