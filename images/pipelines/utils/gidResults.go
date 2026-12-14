package utils

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
)

// GidModel is the 3D model that ProcessGiDFiles leaves next to manifest.json.
const GidModel = "model.glb"

// gidReader is the version of what is taken from the files of GiD: the sets of an earlier one are converted again.
const gidReader = 2

// ProcessGiDFiles writes the Parquet files of the results of GiD, with their manifest.json, and the 3D model of their
// meshes (GidModel), as its results need it: each triangle with its 3 vertices, in the order of the file.
//
// An analysis with one step is a state: an independent load case, whatever GiD calls it. One with several is a sequence.
// The combinations are not in the file: the pipeline writes them.
func (fr *FemResultsProcessor) ProcessGiDFiles(mshPath, resPath string) error {
	msh, err := os.Open(mshPath)
	if err != nil {
		return err
	}
	defer msh.Close()
	meshes, err := readGidMeshes(filepath.Base(mshPath), msh)
	if err != nil {
		return err
	}
	res, err := os.Open(resPath)
	if err != nil {
		return err
	}
	defer res.Close()
	results, err := readGidResults(filepath.Base(resPath), res, meshes.places())
	if err != nil {
		return err
	}
	if len(results.series) == 0 {
		return fmt.Errorf("%s has no results that can be read. %s", filepath.Base(resPath), strings.Join(results.warnings, ". "))
	}
	data, warnings, err := gidSimulationData(meshes, results)
	if err != nil {
		return err
	}
	if err := fr.process(data, warnings); err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(fr.parquetDir, GidModel), meshes.glb(), 0o644)
}

func (g *gidMeshes) places() gidPlaces {
	p := gidPlaces{node: map[int]int{}, elem: map[int][]int{}}
	for _, m := range g.meshes {
		for _, e := range m.elements {
			p.elem[e.id] = append(p.elem[e.id], p.elems)
			p.elems++
			for _, n := range e.nodes {
				if _, ok := p.node[n]; !ok {
					p.node[n] = len(p.node)
				}
			}
		}
	}
	return p
}

// gidItem is a result to show: a component of a series, or one calculated from others.
type gidItem struct {
	segments []string // of its folders, its name last
	again    string   // "_2": RamSeries gives some results twice
	level    int      // how many of its folders its name takes
	name     string
	series   *gidSeries
	column   int
	derived  *gidDerived // nil: of the file
	linear   bool
	unit     string
	hidden   bool   // only a component of others
	vector   string // how the viewer draws its arrows: force, moment, principalMax, principalMin
}

type gidDerived struct {
	rule string
	of   map[string]*gidItem
}

func (i *gidItem) title() string {
	s := strings.Join(i.segments[max(0, len(i.segments)-1-i.level):], "_") + i.again
	return strings.Join(strings.Fields(s), "_")
}

var (
	gidAgain        = regexp.MustCompile(`_\d+$`)
	gidDisplacement = regexp.MustCompile(`(?i)^(displ|desplaz|mode_?\d*$|modal)`)
	gidStress       = regexp.MustCompile(`(?i)stress|tensi`)
	// what is not a linear function of the loads: the principal values, and those that come from them
	gidNonlinear = regexp.MustCompile(`(?i)mises|tresca|rankine|equivalent|principal|energy|_in_main|(^|/)main_|(^|/)[smn]i{1,3}$`)
	gidSide      = regexp.MustCompile(`(?i)(top|bottom)(_\d+)?$`)
	gidMises     = regexp.MustCompile(`(?i)mises`)
	gidComponent = map[string][]string{
		"vector": {"X", "Y", "Z"}, "matrix": {"Sxx", "Syy", "Szz", "Sxy", "Syz", "Sxz"}, "plaindeformationmatrix": {"Sxx", "Syy", "Sxy", "Szz"},
		"mainmatrix": {"Si", "Sii", "Siii", "ViX", "ViY", "ViZ", "ViiX", "ViiY", "ViiZ", "ViiiX", "ViiiY", "ViiiZ"},
	}
	gidTensor = []string{"xx", "yy", "zz", "xy", "yz", "xz"}
)

func (s *gidSeries) columns() int {
	n := 0
	for _, v := range s.values {
		n = max(n, len(v))
	}
	return n
}

// sameAs says whether all the values of a series are in another one.
func (s *gidSeries) sameAs(o *gidSeries) bool {
	if s.onNodes != o.onNodes {
		return false
	}
	for frame, a := range s.values {
		b := o.values[frame]
		if len(a) != len(b) {
			return false
		}
		for c := range a {
			if !slices.EqualFunc(a[c], b[c], func(x, y float32) bool { return x == y || x != x && y != y }) {
				return false
			}
		}
	}
	return true
}

// gidItems are the results to show, with their names; displacements are those that move the mesh.
func gidItems(series []*gidSeries, several bool) (items []*gidItem, displacements []*gidItem, warnings []string) {
	common, displacements, series, copies, short := gidCommon(series, several)
	byPath := map[string]*gidSeries{}
	for _, s := range series {
		byPath[gidFlat(s.path)] = s
	}
	bySegments := map[string]*gidItem{}
	for _, s := range series {
		path, again, copied := gidBase(s, byPath)
		if copied {
			copies = append(copies, s.path)
			continue
		}
		segments := strings.Split(path, "//")
		last := segments[len(segments)-1]
		add := func(name string, item gidItem) *gidItem {
			item.segments = segments
			if name != "" {
				item.segments = append(slices.Clone(segments), name)
			}
			item.again, item.unit = again, s.unit
			if gidSide.FindString(item.segments[len(item.segments)-1]) == item.segments[len(item.segments)-1] {
				item.level = 1 // "Top" alone says nothing
			}
			items = append(items, &item)
			return &item
		}
		n := s.columns()
		linear := s.kind != "mainmatrix" && !gidNonlinear.MatchString(strings.ReplaceAll(path, "//", "/"))
		if n == 1 {
			name := ""
			if len(s.names) > 0 && s.kind != "scalar" {
				name = s.names[0]
			}
			bySegments[path+again] = add(name, gidItem{series: s, linear: linear})
			continue
		}
		if s.kind == "matrix" && n < s.given {
			short = append(short, path+again)
		}
		standard := gidComponent[s.kind]
		if s.kind == "matrix" && n == 3 {
			standard = []string{"Sxx", "Syy", "Sxy"}
		}
		isDisplacement := len(displacements) == 0 && s.onNodes && s.kind == "vector" && gidDisplacement.MatchString(last)
		columns := make([]*gidItem, n)
		for c := range n {
			name := ""
			if c < len(s.names) {
				name = strings.TrimSpace(s.names[c])
			}
			if name == "0" || strings.HasPrefix(name, "|") || s.kind == "vector" && c > 2 { // an empty one, or the modulus
				continue
			}
			if name == "" {
				if name = strconv.Itoa(c + 1); c < len(standard) {
					name = last + "_" + standard[c]
				}
				if isDisplacement && c < 3 {
					name = "Disp_" + standard[c]
				}
			}
			columns[c] = add(name, gidItem{series: s, column: c, linear: linear})
		}
		if s.kind == "vector" && (isDisplacement || len(s.names) > 3 && strings.HasPrefix(s.names[3], "|")) {
			of := map[string]*gidItem{}
			for c, axis := range []string{"x", "y", "z"} {
				if c < n && columns[c] != nil {
					of[axis] = columns[c]
				}
			}
			if len(of) > 1 {
				add("", gidItem{series: s, derived: &gidDerived{"magnitude", of}, linear: true})
			}
		}
		if isDisplacement && n >= 2 && columns[0] != nil && columns[1] != nil {
			displacements = columns[:min(n, 3)]
		}
	}
	// What is calculated from the stresses once they are combined takes the place of what the file gives, whose values
	// do not add up.
	for _, s := range series {
		if s.kind != "matrix" || s.columns() != 6 || !gidStress.MatchString(s.path) || gidNonlinear.MatchString(strings.ReplaceAll(s.path, "//", "/")) {
			continue
		}
		of := map[string]*gidItem{}
		var any *gidItem
		for _, i := range items {
			if i.series == s && i.derived == nil {
				any, of[gidTensor[i.column]] = i, i
			}
		}
		if len(of) != 6 {
			continue
		}
		path := strings.Join(any.segments[:len(any.segments)-1], "//")
		found := false
		// RamSeries has the von Mises in a folder of its own too: Equivalent_stresses//VonMises_top
		side := strings.ToLower(gidSide.FindString(path))
		for _, i := range items {
			if p := strings.Join(i.segments, "//"); i.derived == nil && i.series.kind == "scalar" && i.again == any.again && !i.series.onNodes &&
				side != "" && gidMises.MatchString(p) && strings.ToLower(gidSide.FindString(p)) == side {
				i.derived, i.linear, found = &gidDerived{"vonMises", of}, true, true
			}
		}
		for _, given := range []struct{ name, rule string }{{"Von_mises", "vonMises"}, {"SI", "principalMax"}, {"SIII", "principalMin"}} {
			if i := bySegments[path+"//"+given.name+any.again]; i != nil {
				i.derived, i.linear = &gidDerived{given.rule, of}, true
				found = found || given.rule == "vonMises"
			}
		}
		if !found {
			items = append(items, &gidItem{segments: append(slices.Clone(any.segments[:len(any.segments)-1]), "Von_Mises"), again: any.again,
				series: s, derived: &gidDerived{"vonMises", of}, linear: true, unit: s.unit})
		}
	}

	// the shortest names that are all different
	for range 10 {
		times := map[string]int{}
		for _, i := range items {
			times[i.title()]++
		}
		changed := false
		for _, i := range items {
			if times[i.title()] > 1 && i.level < len(i.segments)-1 {
				i.level++
				changed = true
			}
		}
		if !changed {
			break
		}
	}
	used := map[string]bool{}
	for _, i := range common {
		used[i.name] = true
	}
	for _, i := range items {
		i.name = i.title()
		for n := 2; used[i.name] || i.name == ""; n++ {
			i.name = fmt.Sprintf("%s_%d", i.title(), n)
		}
		used[i.name] = true
	}

	if len(copies) > 0 {
		warnings = append(warnings, "left out, as they are the same as others: "+strings.Join(copies, ", "))
	}
	if len(short) > 0 {
		warnings = append(warnings, "these have fewer values than components named in the file (a shear may be missing), so the von Mises of a combination cannot be calculated from them: "+strings.Join(short, ", "))
	}
	sort.Strings(warnings)
	return append(common, items...), displacements, warnings
}

func gidSimulationData(meshes *gidMeshes, results *gidResults) (*simulationData, []string, error) {
	states, sequences, entry := gidContent(results.frames)
	items, displacements, warnings := gidItems(results.series, len(states) > 1)
	warnings = append(slices.Concat(meshes.warnings, results.warnings), warnings...)
	if len(states) > FemMaxStates {
		return nil, nil, fmt.Errorf("there are %d load cases, more than %d", len(states), FemMaxStates)
	}
	entries := len(results.frames)

	metadata := map[string]any{
		"version":   1,
		"source":    map[string]any{"program": "GiD", "reader": gidReader},
		"states":    states,
		"sequences": sequences,
		// the model is drawn with y up (glb)
		"axes": [][]float64{{1, 0, 0}, {0, 0, -1}, {0, 1, 0}},
	}
	if len(displacements) > 0 {
		var names []string
		for _, i := range displacements {
			if i != nil {
				names = append(names, i.name)
			}
		}
		if len(names) == 3 { // the viewer moves the three axes
			metadata["deformationFields"], metadata["deformationSigns"] = names, []float64{1, -1, 1}
		}
	}

	data := &simulationData{Metadata: map[string]json.RawMessage{}}
	places := meshes.places()
	first := 0
	for _, m := range meshes.meshes {
		// the nodes of the mesh, by order of appearance
		of := map[int]int{}
		var nodes []int
		r := MeshResult{Name: m.name, ElemConnectivities: ElemConnectivities{ItemSize: 3}, ResultFields: map[string]ResultField{}}
		for _, e := range m.elements {
			for _, n := range e.nodes {
				if _, ok := of[n]; !ok {
					nodes = append(nodes, places.node[n])
					of[n] = len(nodes)
				}
				r.ElemConnectivities.Array = append(r.ElemConnectivities.Array, of[n])
			}
		}
		if len(results.axes) > 0 {
			for _, e := range m.elements {
				a := results.axes[e.id] // none: 0, 0, 0
				r.LocalX = append(r.LocalX, float32(a[0]), float32(a[2]), float32(0-a[1]))
			}
		}
		last := first + 3*len(m.elements)
		for _, i := range items {
			if i.derived != nil {
				continue
			}
			field := ResultField{NumberOfModes: entries, ResultLocation: "OnGaussPoints", ModalValues: map[string]ModalValue{}}
			if i.series.onNodes {
				field.ResultLocation = "OnNodes"
			}
			some := false
			for frame, columns := range i.series.values {
				if i.column >= len(columns) {
					continue
				}
				values := columns[i.column]
				if i.series.onNodes {
					all := values
					values = make([]float32, len(nodes))
					for k, n := range nodes {
						values[k] = all[n]
					}
				} else {
					values = values[first:last]
				}
				some = some || slices.ContainsFunc(values, func(v float32) bool { return v == v })
				field.ModalValues[fmt.Sprintf("%s__%d", i.name, entry[frame])] = ModalValue{ItemSize: 1, Array: values}
			}
			if some {
				r.ResultFields[i.name] = field
			}
		}
		first = last
		data.MeshResults = append(data.MeshResults, r)
	}

	var fields []map[string]any
	var nonlinear []string
	for _, i := range items {
		field := map[string]any{"resultName": i.name, "units": strings.ReplaceAll(i.unit, "*", "·")}
		if i.hidden {
			field["hidden"] = true
		}
		if i.derived != nil {
			of := map[string]string{}
			for component, c := range i.derived.of {
				of[component] = c.name
			}
			field["derived"] = FemDerived{Rule: i.derived.rule, Of: of}
			if i.vector != "" {
				field["vector"] = map[string]any{"kind": i.vector, "of": of}
			}
		} else {
			low, high := math.Inf(1), math.Inf(-1)
			for _, m := range data.MeshResults {
				for _, v := range m.ResultFields[i.name].ModalValues {
					for _, x := range v.Array {
						if x == x {
							low, high = min(low, float64(x)), max(high, float64(x))
						}
					}
				}
			}
			if low > high { // none in the meshes that are drawn
				continue
			}
			field["minValue"], field["maxValue"] = low, high
			if !i.linear {
				field["linear"] = false
				nonlinear = append(nonlinear, i.name)
			}
		}
		fields = append(fields, field)
	}
	if len(nonlinear) > 0 && len(states) > 1 {
		warnings = append(warnings, "the values of these results do not add up, so they can only be shown for one load case alone: "+strings.Join(nonlinear, ", "))
	}
	metadata["resultFields"] = fields
	for key, value := range metadata {
		raw, err := json.Marshal(value)
		if err != nil {
			return nil, nil, err
		}
		data.Metadata[key] = raw
	}
	return data, warnings, nil
}

// gidContent makes a state of each analysis with one step, and a sequence of each one with several. entry is the k of
// each frame, as "<result>__<k>": the states first.
func gidContent(frames []gidFrame) (states []FemState, sequences []FemSequence, entry []int) {
	var order []string
	of := map[string][]int{}
	for i, f := range frames {
		if of[f.analysis] == nil {
			order = append(order, f.analysis)
		}
		of[f.analysis] = append(of[f.analysis], i)
	}
	var alone, several []string
	for _, analysis := range order {
		if len(of[analysis]) == 1 {
			alone = append(alone, analysis)
		} else {
			several = append(several, analysis)
		}
	}
	gidSortNumbered(alone)
	used := map[string]bool{}
	name := func(analysis string) (string, string) {
		clean := strings.Trim(gidNotInName.ReplaceAllString(analysis, "_"), "_")
		if clean == "" {
			clean = "state"
		}
		clean = clean[:min(len(clean), 50)]
		out := clean
		for n := 2; used[out]; n++ {
			out = fmt.Sprintf("%s_%d", clean, n)
		}
		used[out] = true
		if out == analysis {
			return out, ""
		}
		return out, analysis
	}
	entry = make([]int, len(frames))
	next := 1
	for _, analysis := range alone {
		s := FemState{ID: next}
		s.Name, s.Label = name(analysis)
		states = append(states, s)
		entry[of[analysis][0]] = next
		next++
	}
	for _, analysis := range several {
		in := of[analysis]
		sort.Slice(in, func(i, j int) bool { return frames[in[i]].step < frames[in[j]].step })
		s := FemSequence{Axis: "time", Entries: []int{next, next + len(in) - 1}}
		s.Name, s.Label = name(analysis)
		for _, i := range in {
			s.Values = append(s.Values, frames[i].step)
			entry[i] = next
			next++
		}
		sequences = append(sequences, s)
	}
	return states, sequences, entry
}

var (
	gidNotInName = regexp.MustCompile(`[^A-Za-z0-9-]+`)
	gidNumbered  = regexp.MustCompile(`^(.*?)(\d+)$`)
)

// gidSortNumbered puts Mode_1, Mode_2… Mode_10 in the order of their numbers, when all are so; otherwise the order is
// that of the file.
func gidSortNumbered(names []string) {
	number := map[string]int{}
	prefix := ""
	for i, name := range names {
		m := gidNumbered.FindStringSubmatch(name)
		if m == nil || i > 0 && m[1] != prefix {
			return
		}
		prefix = m[1]
		number[name], _ = strconv.Atoi(m[2])
	}
	sort.SliceStable(names, func(i, j int) bool { return number[names[i]] < number[names[j]] })
}

// glb writes the meshes in a binary glTF, whose axes have y up: (x, z, −y).
func (g *gidMeshes) glb() []byte {
	type object = map[string]any
	var bin []byte
	var nodes, meshes, accessors, views []object
	var order []int
	put := func(v [3]float64) {
		for _, x := range v {
			bin = binary.LittleEndian.AppendUint32(bin, math.Float32bits(float32(x)))
		}
	}
	for i, m := range g.meshes {
		start := len(bin)
		low, high := [3]float64{}, [3]float64{}
		for j, e := range m.elements {
			for k, n := range e.nodes {
				p := g.nodes[n]
				p = [3]float64{p[0], p[2], 0 - p[1]}
				for c := range p {
					x := float64(float32(p[c]))
					if j == 0 && k == 0 || x < low[c] {
						low[c] = x
					}
					if j == 0 && k == 0 || x > high[c] {
						high[c] = x
					}
				}
				put(p)
			}
		}
		middle := len(bin)
		for _, e := range m.elements {
			normal := g.normal(e)
			for range 3 {
				put(normal)
			}
		}
		count := 3 * len(m.elements)
		views = append(views, object{"buffer": 0, "byteOffset": start, "byteLength": middle - start, "target": 34962},
			object{"buffer": 0, "byteOffset": middle, "byteLength": len(bin) - middle, "target": 34962})
		accessors = append(accessors, object{"bufferView": 2 * i, "componentType": 5126, "count": count, "type": "VEC3", "min": low, "max": high},
			object{"bufferView": 2*i + 1, "componentType": 5126, "count": count, "type": "VEC3"})
		meshes = append(meshes, object{"name": m.name, "primitives": []object{{"attributes": object{"POSITION": 2 * i, "NORMAL": 2*i + 1}, "material": 0}}})
		nodes = append(nodes, object{"name": m.name, "mesh": i, "extras": object{"type": "femObject"}})
		order = append(order, i)
	}
	doc, _ := json.Marshal(object{
		"asset": object{"version": "2.0", "generator": "osi4iot GiD"}, "scene": 0, "scenes": []object{{"name": "Scene", "nodes": order}},
		"nodes": nodes, "meshes": meshes, "accessors": accessors, "bufferViews": views, "buffers": []object{{"byteLength": len(bin)}},
		"materials": []object{{"name": "fem", "doubleSided": true, "pbrMetallicRoughness": object{"baseColorFactor": []float64{0.8, 0.8, 0.8, 1}, "metallicFactor": 0, "roughnessFactor": 0.8}}},
	})
	doc = append(doc, bytes.Repeat([]byte(" "), (4-len(doc)%4)%4)...)
	var out []byte
	for _, u := range []uint32{0x46546C67, 2, uint32(28 + len(doc) + len(bin)), uint32(len(doc)), 0x4E4F534A} {
		out = binary.LittleEndian.AppendUint32(out, u)
	}
	out = append(out, doc...)
	out = binary.LittleEndian.AppendUint32(out, uint32(len(bin)))
	out = binary.LittleEndian.AppendUint32(out, 0x004E4942)
	return append(out, bin...)
}

// normal is that of a triangle, in the axes of the glTF
func (g *gidMeshes) normal(e gidTriangle) [3]float64 {
	a, b, c := g.nodes[e.nodes[0]], g.nodes[e.nodes[1]], g.nodes[e.nodes[2]]
	var u, v [3]float64
	for i := range 3 {
		u[i], v[i] = b[i]-a[i], c[i]-a[i]
	}
	n := [3]float64{u[1]*v[2] - u[2]*v[1], u[2]*v[0] - u[0]*v[2], u[0]*v[1] - u[1]*v[0]}
	size := math.Sqrt(n[0]*n[0] + n[1]*n[1] + n[2]*n[2])
	if size == 0 {
		return [3]float64{0, 1, 0}
	}
	return [3]float64{n[0] / size, n[2] / size, 0 - n[1]/size}
}
