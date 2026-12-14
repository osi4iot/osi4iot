package utils

import (
	"bufio"
	"bytes"
	"errors"
	"fmt"
	"io"
	"math"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"
	"unsafe"
)

// The text files of GiD: <project>.post.msh, the meshes, and <project>.post.res, the results
// (https://gidsimulation.atlassian.net/wiki/spaces/GCM/pages/2385543532). This file reads them as they are;
// gidResults.go makes of them a set of FEM results.
//
// Read: bars, triangles, quadrilaterals, tetrahedra, hexahedra, prisms and pyramids (gidShapes.go), also all in one model,
// with results on the nodes or on their Gauss points. The points alone (the loads and the supports) are left out. The
// binary files (.post.bin, .post.h5) are refused.

const gidNoResult = -3.40282346638528860e+38

// gidMesh are elements of the same type: those of each one are per consecutive nodes.
type gidMesh struct {
	name  string
	shape *gidShape
	per   int
	ids   []int
	nodes []int
}

func (m *gidMesh) of(element int) []int { return m.nodes[element*m.per : (element+1)*m.per] }

type gidMeshes struct {
	nodes    map[int][3]float64
	meshes   []*gidMesh
	faces    map[*gidMesh][]gidFace // those drawn (facesOf)
	warnings []string
}

// gidSeries is a result with its values in each analysis and step.
type gidSeries struct {
	path    string // "Shells//Stresses_Top"
	kind    string // in lower case: scalar, vector, matrix…
	onNodes bool
	family  string   // of the elements of its Gauss points
	names   []string // of its components; "" those that the file does not name
	given   int      // how many names the file gives, which may be more than the values
	unit    string
	// of each frame (gidResults.frames) and component: one value for each node, or those of the slots of the elements
	// (gidPlaces)
	values map[int][][]float32
}

type gidFrame struct {
	analysis string
	step     float64
}

type gidResults struct {
	frames   []gidFrame
	series   []*gidSeries
	warnings []string
	// of each element, of the shells and of the bars: its local axes x and y
	shellAxes, barAxes map[int][2][3]float64
	places             gidPlaces
	// the displacements on the stations of the bars, if the file has them
	barDisplacement *gidSeries
}

// gidLines reads a text file line by line, without its comments and empty lines.
type gidLines struct {
	file   string
	r      *bufio.Reader
	number int
	long   []byte
}

func newGidLines(file string, r io.Reader) *gidLines {
	return &gidLines{file: file, r: bufio.NewReaderSize(r, 1<<20)}
}

// next gives the next line, valid until the one after it.
func (l *gidLines) next() ([]byte, error) {
	for {
		line, err := l.r.ReadSlice('\n')
		if errors.Is(err, bufio.ErrBufferFull) {
			l.long = append(l.long[:0], line...)
			for errors.Is(err, bufio.ErrBufferFull) {
				line, err = l.r.ReadSlice('\n')
				l.long = append(l.long, line...)
			}
			line = l.long
		}
		if err != nil && !errors.Is(err, io.EOF) {
			return nil, err
		}
		l.number++
		if line = bytes.TrimSpace(line); len(line) > 0 && line[0] != '#' {
			return line, nil
		}
		if err != nil {
			return nil, io.EOF
		}
	}
}

func (l *gidLines) fail(format string, a ...any) error {
	return fmt.Errorf("%s, line %d: %s", l.file, l.number, fmt.Sprintf(format, a...))
}

// inside gives the next line of a block, or nil at its End
func (l *gidLines) inside(block string) ([]byte, error) {
	line, err := l.next()
	if errors.Is(err, io.EOF) {
		return nil, l.fail("the file ends inside of %s: it is not complete", block)
	}
	if err != nil {
		return nil, err
	}
	if gidKeyword(line) == "end" {
		return nil, nil
	}
	return line, nil
}

// numbers adds to out the numbers of a line
func (l *gidLines) numbers(line []byte, out []float64) ([]float64, error) {
	for i := 0; i < len(line); {
		for i < len(line) && (line[i] == ' ' || line[i] == '\t') {
			i++
		}
		first := i
		for i < len(line) && line[i] != ' ' && line[i] != '\t' {
			i++
		}
		if first == i {
			break
		}
		word := line[first:i]
		v, err := strconv.ParseFloat(unsafe.String(&word[0], len(word)), 64)
		if err != nil && !errors.Is(err, strconv.ErrRange) {
			if _, end := l.r.Peek(1); end != nil {
				return out, l.fail("the file ends in the middle of a number: it is not complete")
			}
			return out, l.fail("%q is not a number", string(word))
		}
		out = append(out, v)
	}
	return out, nil
}

func gidKeyword(line []byte) string {
	end := bytes.IndexAny(line, " \t\"{:")
	if end < 0 {
		end = len(line)
	}
	if end > 40 {
		return ""
	}
	return strings.ToLower(string(line[:end]))
}

// gidWords splits a line in words; those in quotes or braces are one.
func gidWords(line []byte) []string {
	s := string(line)
	if !utf8.ValidString(s) { // older files are in Latin-1
		runes := make([]rune, len(line))
		for i, b := range line {
			runes[i] = rune(b)
		}
		s = string(runes)
	}
	var words []string
	for s = strings.TrimSpace(s); s != ""; s = strings.TrimSpace(s) {
		closing := map[byte]string{'"': `"`, '{': "}"}[s[0]]
		if closing != "" {
			if word, rest, ok := strings.Cut(s[1:], closing); ok {
				words, s = append(words, word), rest
				continue
			}
		}
		end := strings.IndexAny(s, " \t")
		if end < 0 {
			end = len(s)
		}
		words, s = append(words, s[:end]), s[end:]
	}
	return words
}

// after is the word that follows a keyword
func after(words []string, keyword string) string {
	for i := range len(words) - 1 {
		if strings.EqualFold(words[i], keyword) {
			return words[i+1]
		}
	}
	return ""
}

func readGidMeshes(file string, r io.Reader) (*gidMeshes, error) {
	out := &gidMeshes{nodes: map[int][3]float64{}}
	l := newGidLines(file, r)
	var mesh *gidMesh // nil: one that is not read
	other := map[string]int{}
	var elemType, name string
	var row []float64
	// those of the loads and the supports are no loss
	leave := func(elemType string) {
		if !strings.HasPrefix(elemType, "point") && !gidLoadName.MatchString(name) {
			other[elemType]++
		}
	}
	for {
		line, err := l.next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, err
		}
		if l.number == 1 && !utf8.Valid(line) && bytes.IndexByte(line, 0) >= 0 {
			return nil, fmt.Errorf("%s is a binary file: export it from GiD as text (ASCII)", file)
		}
		switch gidKeyword(line) {
		case "mesh":
			words := gidWords(line)
			family, per := gidFamily(after(words, "elemtype")), after(words, "nnode")
			elemType = family + per
			name = ""
			if len(words) > 1 && !strings.EqualFold(words[1], "dimension") && !strings.EqualFold(words[1], "elemtype") {
				name = words[1]
			}
			mesh = nil
			n, _ := strconv.Atoi(per)
			if shape := gidShapes[family]; shape != nil && slices.Contains(shape.per, n) {
				out.meshes = append(out.meshes, &gidMesh{name: name, shape: shape, per: n})
				mesh = out.meshes[len(out.meshes)-1]
			}
		case "coordinates":
			for {
				if line, err = l.inside("Coordinates"); err != nil {
					return nil, err
				}
				if line == nil {
					break
				}
				if row, err = l.numbers(line, row[:0]); err != nil {
					return nil, err
				}
				if len(row) < 3 {
					return nil, l.fail("a node needs its number and its coordinates")
				}
				p := [3]float64{}
				copy(p[:], row[1:])
				out.nodes[int(row[0])] = p
			}
		case "elements":
			for {
				if line, err = l.inside("Elements"); err != nil {
					return nil, err
				}
				if line == nil {
					break
				}
				if mesh == nil {
					leave(elemType)
					continue
				}
				if row, err = l.numbers(line, row[:0]); err != nil {
					return nil, err
				}
				if len(row) < 1+mesh.per {
					// (RamSeries calls triangles the lines with a support)
					leave(fmt.Sprintf("%s%d", mesh.shape.family, len(row)-1))
					continue
				}
				mesh.ids = append(mesh.ids, int(row[0]))
				for _, n := range row[1 : 1+mesh.per] { // (the number of its material may follow)
					mesh.nodes = append(mesh.nodes, int(n))
				}
			}
		case "group":
			return nil, l.fail("the meshes that change (Group) cannot be read")
		}
	}
	for _, m := range out.meshes {
		for i, n := range m.nodes {
			if _, ok := out.nodes[n]; !ok {
				return nil, fmt.Errorf("%s: the element %d of %q has the node %d, which has no coordinates", file, m.ids[i/m.per], m.name, n)
			}
		}
	}
	types := make([]string, 0, len(other))
	for t := range other {
		types = append(types, t)
	}
	sort.Strings(types)
	for _, t := range types {
		out.warnings = append(out.warnings, fmt.Sprintf("%d elements of type %s (its number of nodes last) are left out: they are not read", other[t], t))
	}
	out.dropCopies()
	names := map[string]int{} // each one its own: they are the objects of the viewer
	for _, m := range out.meshes {
		if m.name == "" {
			m.name = "mesh"
		}
		if names[m.name]++; names[m.name] > 1 {
			m.name = fmt.Sprintf("%s (%d)", m.name, names[m.name])
		}
	}
	if len(out.meshes) == 0 {
		return nil, fmt.Errorf("%s has no elements that can be drawn: only bars, surfaces and volumes are read", file)
	}
	return out, nil
}

var (
	gidStructureName = regexp.MustCompile(`(?i)^mesh(_\d+)?$`)
	gidLoadName      = regexp.MustCompile(`(?i)constraint|load|weight|pressure|support|carga|apoyo|peso|presi[oó]n`)
)

// gidKey is an element, or a face or an edge of one, by its corners, whatever their order
type gidKey [8]int

func newGidKey(nodes []int, corners []int) (key gidKey) {
	for i, c := range corners {
		key[i] = nodes[c]
	}
	slices.Sort(key[:len(corners)])
	return key
}

func (m *gidMesh) keys(each func(element int, key gidKey)) {
	corners := gidCount(len(m.shape.corners))
	for i := range m.ids {
		each(i, newGidKey(m.of(i), corners))
	}
}

func gidCount(n int) []int {
	out := make([]int, n)
	for i := range out {
		out[i] = i
	}
	return out
}

// dropCopies leaves out the meshes whose elements are all in others: GiD repeats those that have a load or a support
// in a mesh of it. Between two that are the same, the one of the structure stays.
func (g *gidMeshes) dropCopies() {
	rank := func(m *gidMesh) int {
		switch {
		case gidStructureName.MatchString(m.name):
			return 2
		case gidLoadName.MatchString(m.name):
			return 0
		}
		return 1
	}
	// (a quadrilateral and a tetrahedron may have the same corners)
	type copied struct {
		shape *gidShape
		key   gidKey
	}
	times := map[copied]int{}
	var order []int
	for i, m := range g.meshes {
		order = append(order, i)
		m.keys(func(_ int, key gidKey) { times[copied{m.shape, key}]++ })
	}
	sort.SliceStable(order, func(i, j int) bool {
		a, b := g.meshes[order[i]], g.meshes[order[j]]
		if rank(a) != rank(b) {
			return rank(a) < rank(b)
		}
		if len(a.ids) != len(b.ids) {
			return len(a.ids) < len(b.ids)
		}
		return order[i] > order[j]
	})
	dropped := map[int]bool{}
	for _, i := range order {
		m, all := g.meshes[i], true
		m.keys(func(_ int, key gidKey) { all = all && times[copied{m.shape, key}] > 1 })
		if all {
			dropped[i] = true
			m.keys(func(_ int, key gidKey) { times[copied{m.shape, key}]-- })
		}
	}
	var kept []*gidMesh
	for i, m := range g.meshes {
		if !dropped[i] {
			kept = append(kept, m)
		}
	}
	g.meshes = kept
}

// onOthers says which meshes are only a part of others: surfaces that are faces of volumes, or lines that are edges of
// surfaces or volumes. They are those of loads and supports, unless they have results of their own (stiffeners).
func (g *gidMeshes) onOthers() map[*gidMesh]bool {
	var of [4]map[gidKey]bool // the faces (2) and the edges (1)
	for dim := 1; dim <= 2; dim++ {
		if !slices.ContainsFunc(g.meshes, func(m *gidMesh) bool { return m.shape.dim == dim }) {
			continue
		}
		of[dim] = map[gidKey]bool{}
		for _, m := range g.meshes {
			if m.shape.dim <= dim {
				continue
			}
			parts := m.shape.faces
			if dim == 1 {
				parts = nil
				for _, e := range m.shape.edges {
					parts = append(parts, e[:])
				}
			}
			for i := range m.ids {
				for _, p := range parts {
					of[dim][newGidKey(m.of(i), p)] = true
				}
			}
		}
	}
	out := map[*gidMesh]bool{}
	for _, m := range g.meshes {
		if m.shape.dim < 3 {
			all := true
			m.keys(func(_ int, key gidKey) { all = all && of[m.shape.dim][key] })
			out[m] = all
		}
	}
	return out
}

// gidPlaces says where the values of each node and element go. An element has a slot for each of its nodes, or a bar for
// each of its stations; only those that are drawn have them.
type gidPlaces struct {
	node     map[int]int                  // of each node, its place
	elem     map[string]map[int][]gidSlot // of each family and element: it may be in two meshes
	slots    int
	stations int // of the bars, from end to end
	// the elements that have had some value
	found map[*gidMesh]bool
}

type gidSlot struct {
	first int
	mesh  *gidMesh
}

// gidPoints are the Gauss points of a result
type gidPoints struct {
	family  string // of its elements; "" any
	count   int
	ends    bool // of a bar: with its ends
	at      [][3]float64
	unknown bool // where they are: the mean is taken
	weights map[*gidShape]map[int][][]float64
}

// to says what the value in each slot of an element takes of each point
func (p *gidPoints) to(shape *gidShape, slots int) [][]float64 {
	if w := p.weights[shape][slots]; w != nil {
		return w
	}
	var to [][3]float64
	if shape.dim == 1 {
		to = gidLine(slots, true)
	} else {
		for n := range slots {
			to = append(to, shape.natural(n))
		}
	}
	at := p.at
	if len(at) != p.count {
		if shape.dim == 1 {
			at = gidLine(p.count, p.ends)
		} else {
			at = gidInternal(shape.family, p.count)
		}
	}
	var w [][]float64
	switch {
	case shape.dim == 1 && p.ends && p.count == slots: // each station has its own point
		w = make([][]float64, slots)
		for i := range w {
			w[i] = make([]float64, slots)
			w[i][i] = 1
		}
	case shape.dim == 1 && p.count > 1: // between the two nearest
		for _, t := range to {
			v := make([]float64, p.count)
			i := 0
			for i+2 < p.count && at[i+1][0] < t[0] {
				i++
			}
			f := (t[0] - at[i][0]) / (at[i+1][0] - at[i][0])
			v[i], v[i+1] = 1-f, f
			w = append(w, v)
		}
	case len(at) == p.count && !p.unknown:
		w = gidExtrapolate(shape.family, at, to)
	}
	if w == nil {
		p.unknown = true
		for range to {
			v := make([]float64, p.count)
			for i := range v {
				v[i] = 1 / float64(p.count)
			}
			w = append(w, v)
		}
	}
	if p.weights == nil {
		p.weights = map[*gidShape]map[int][][]float64{}
	}
	if p.weights[shape] == nil {
		p.weights[shape] = map[int][][]float64{}
	}
	p.weights[shape][slots] = w
	return w
}

// GP_TRIANGLE_3, GP_HEXAHEDRA_8_VERTICES, __internal_Triangle_1, GP_ELEMENT_1
var gidPredefined = regexp.MustCompile(`(?i)(line|linear|triangle|quadrilateral|tetrahedra|hexahedra|prism|pyramid|piramid|element)_(\d+)(_inner|_vertices)?$`)

func gidPredefinedPoints(name string) *gidPoints {
	m := gidPredefined.FindStringSubmatch(name)
	if m == nil {
		return nil
	}
	n, _ := strconv.Atoi(m[2])
	p := &gidPoints{family: gidFamily(m[1]), count: max(1, n)}
	if p.family == "element" {
		p.family = ""
	}
	switch shape := gidShapes[p.family]; {
	case strings.EqualFold(m[3], "_vertices") && shape != nil && n == len(shape.corners):
		p.at = shape.corners
	case strings.EqualFold(m[3], "_inner") && n == 3:
		p.at = [][3]float64{{1.0 / 6, 1.0 / 6}, {4.0 / 6, 1.0 / 6}, {1.0 / 6, 4.0 / 6}}
	}
	return p
}

// gidHeader is a result of the header of some values: those of a ResultGroup have several.
type gidHeader struct {
	path, kind, unit string
	names            []string
	count            int // of its values; 0: those of the first line
}

func readGidResults(file string, r io.Reader, meshes *gidMeshes) (*gidResults, error) {
	out := &gidResults{}
	l := newGidLines(file, r)
	first, err := l.next()
	if err != nil {
		return nil, fmt.Errorf("%s is empty or cannot be read", file)
	}
	if !strings.HasPrefix(strings.ToLower(string(first[:min(len(first), 40)])), "gid post results file") {
		return nil, fmt.Errorf("%s is not a text file of results of GiD (its first line must be \"GiD Post Results File 1.x\"): export it from GiD as text (ASCII)", file)
	}
	points := map[string]*gidPoints{}
	frames, series, left := map[gidFrame]int{}, map[string]*gidSeries{}, map[string]bool{}
	unknown := map[string]bool{}
	axesRead := map[string]bool{}
	var frame gidFrame
	var headers []gidHeader
	var onNodes, placed bool
	var gp string
	place := func(words []string) {
		for i, w := range words {
			switch strings.ToLower(w) {
			case "onnodes":
				onNodes, gp = true, ""
			case "ongausspoints":
				onNodes, gp = false, ""
				if i+1 < len(words) {
					gp = words[i+1]
				}
			}
		}
	}
	for {
		line, err := l.next()
		if errors.Is(err, io.EOF) {
			return out, nil
		}
		if err != nil {
			return nil, err
		}
		switch gidKeyword(line) {
		case "gausspoints":
			words := gidWords(line)
			if len(words) < 2 {
				return nil, l.fail("the Gauss points have no name")
			}
			p, err := l.gaussPoints(gidFamily(after(words, "elemtype")))
			if err != nil {
				return nil, err
			}
			points[words[1]] = p
		case "result", "resultgroup":
			words := gidWords(line)
			group := strings.EqualFold(words[0], "resultgroup")
			if !group && len(words) > 1 { // its name
				headers = []gidHeader{{path: words[1]}}
				words = words[1:]
			} else {
				headers = nil
			}
			if len(words) < 4 || !group && len(words) < 5 {
				return nil, l.fail("a result needs its analysis, its step and its place")
			}
			step, err := strconv.ParseFloat(words[2], 64)
			if err != nil {
				return nil, l.fail("the step %q is not a number", words[2])
			}
			frame = gidFrame{words[1], step}
			if !group {
				headers[0].kind, headers[0].count = gidKind(words[3])
			}
			place(words[3:])
		case "resultdescription":
			words := gidWords(line)
			if len(words) < 3 {
				return nil, l.fail("a ResultDescription needs its name and its type")
			}
			h := gidHeader{path: words[1]}
			h.kind, h.count = gidKind(words[2])
			if h.count == 0 {
				h.count = map[string]int{"scalar": 1, "vector": 3, "matrix": 6, "plaindeformationmatrix": 4, "mainmatrix": 12, "localaxes": 3}[h.kind]
			}
			headers = append(headers, h)
		case "componentnames":
			if len(headers) > 0 {
				headers[len(headers)-1].names = gidWords(line)[1:]
			}
		case "unit":
			if words := gidWords(line); len(headers) > 0 && len(words) > 1 {
				headers[len(headers)-1].unit = words[1]
			}
		case "ongroup", "group":
			return nil, l.fail("the meshes that change (Group) cannot be read")
		case "include":
			return nil, l.fail("the results in other files (include) cannot be read")
		case "values":
			if len(headers) == 0 {
				return nil, l.fail("there are values without a result")
			}
			if !placed { // the Gauss points come first
				stations := 2
				for _, p := range points {
					if p.family == "linear" && p.ends {
						stations = max(stations, min(p.count, gidMostStations))
					}
				}
				out.places, placed = meshes.places(stations), true
			}
			why := ""
			p := points[gp]
			if !onNodes {
				if p == nil {
					p = gidPredefinedPoints(gp)
					points[gp] = p
				}
				if p == nil || p.family != "" && gidShapes[p.family] == nil || p.count < 1 {
					why = fmt.Sprintf("its Gauss points, %q, are not known", gp)
				}
			}
			if len(headers) == 1 && headers[0].kind == "localaxes" && !onNodes && p != nil {
				if m := gidLocalAxes.FindStringSubmatch(headers[0].path); m != nil && !axesRead[headers[0].path] {
					axesRead[headers[0].path] = true
					into := &out.shellAxes
					if strings.EqualFold(m[1], "beams") {
						into = &out.barAxes
					}
					if *into == nil {
						*into = map[int][2][3]float64{}
					}
					if err := l.localAxes(p.count, *into); err != nil {
						return nil, err
					}
					headers = nil
					continue
				}
			}
			var into []*gidSeries // nil: not kept
			for _, h := range headers {
				key := fmt.Sprintf("%t|%s", onNodes, h.path)
				keep := why == "" && (h.kind == "scalar" || h.kind == "vector" || h.kind == "matrix" || h.kind == "plaindeformationmatrix" || h.kind == "mainmatrix")
				// (the local axes are no result to show)
				if !keep && h.kind != "localaxes" && !left[key] {
					left[key] = true
					reason := why
					if reason == "" {
						reason = "it is a " + h.kind
					}
					out.warnings = append(out.warnings, fmt.Sprintf("the result %s is left out: %s", h.path, reason))
				}
				if !keep {
					into = append(into, nil)
					continue
				}
				if series[key] == nil {
					series[key] = &gidSeries{path: h.path, kind: h.kind, onNodes: onNodes, names: h.names, given: len(h.names), unit: h.unit, values: map[int][][]float32{}}
					if !onNodes {
						series[key].family = p.family
					}
					out.series = append(out.series, series[key])
				}
				into = append(into, series[key])
			}
			at := -1
			if slices.ContainsFunc(into, func(s *gidSeries) bool { return s != nil }) {
				var ok bool
				if at, ok = frames[frame]; !ok {
					at = len(out.frames)
					frames[frame] = at
					out.frames = append(out.frames, frame)
				}
			}
			if err := l.values(headers, into, at, onNodes, p, &out.places); err != nil {
				return nil, err
			}
			if !onNodes && p != nil && p.unknown && !unknown[gp] {
				unknown[gp] = true
				out.warnings = append(out.warnings, fmt.Sprintf("it is not known where the Gauss points %q are: their results have the mean of each element", gp))
			}
			headers = nil
		}
	}
}

// a bar is drawn with at most these sections
const gidMostStations = 21

// the local axes of the shells and the bars, in which their forces and moments are (not those of the loads). "_2": those
// of the membranes or of the cables
var gidLocalAxes = regexp.MustCompile(`(?i)^(shells|beams)//local_axes(_\d+)?$`)

// localAxes reads the local x and y of each element, at its first Gauss point. The file has the three Euler angles of the
// axes (z, x, z), by rows: checked with the results of RamSeries, whose z is the normal of the triangle and whose x is the
// direction of the bar.
func (l *gidLines) localAxes(points int, out map[int][2][3]float64) error {
	var row []float64
	for {
		line, err := l.inside("Values")
		if err != nil || line == nil {
			return err
		}
		if row, err = l.numbers(line, row[:0]); err != nil {
			return err
		}
		if len(row) == 4 {
			sa, ca := math.Sincos(row[1])
			sb, cb := math.Sincos(row[2])
			sc, cc := math.Sincos(row[3])
			out[int(row[0])] = [2][3]float64{{cc*ca - sc*cb*sa, -sc*ca - cc*cb*sa, sb * sa}, {cc*sa + sc*cb*ca, -sc*sa + cc*cb*ca, 0 - sb*ca}}
		}
		for range max(1, points) - 1 {
			if line, err = l.inside("Values"); err != nil || line == nil {
				return err
			}
		}
	}
}

// gidKind is the type of a result and, as in Vector:4, how many values it has (0: not said)
func gidKind(word string) (string, int) {
	kind, number, _ := strings.Cut(strings.ToLower(word), ":")
	n, _ := strconv.Atoi(number)
	if kind == "scalar" {
		n = 1
	}
	return kind, n
}

func (l *gidLines) gaussPoints(family string) (*gidPoints, error) {
	p := &gidPoints{family: family}
	given := false
	for {
		line, err := l.inside("GaussPoints")
		if err != nil {
			return nil, err
		}
		if line == nil {
			if given && len(p.at) != p.count {
				p.unknown = true
			}
			if !given {
				p.at = nil
			}
			return p, nil
		}
		text := strings.ToLower(string(line))
		_, value, _ := strings.Cut(text, ":")
		switch {
		case strings.HasPrefix(text, "number"):
			p.count, _ = strconv.Atoi(strings.TrimSpace(value))
		case strings.HasPrefix(text, "natural"):
			given = strings.TrimSpace(value) == "given"
		case strings.HasPrefix(text, "nodes"):
			p.ends = !strings.Contains(text, "not")
		default:
			row, err := l.numbers(line, nil)
			if err != nil {
				return nil, err
			}
			if len(row) >= 2 {
				at := [3]float64{}
				copy(at[:], row)
				p.at = append(p.at, at)
			}
		}
	}
}

// values reads the block of values of one or several results in a frame.
func (l *gidLines) values(headers []gidHeader, into []*gidSeries, frame int, onNodes bool, points *gidPoints, places *gidPlaces) error {
	perPlace, size := 1, len(places.node)
	if !onNodes {
		size = places.slots
		if points != nil {
			perPlace = max(1, points.count)
		}
	}
	columns := 0 // of a line, without its number
	if len(headers) > 1 {
		for _, h := range headers {
			columns += h.count
		}
	}
	fields := make([][]float32, 0, 16) // of each column; nil: not kept
	start := func() {
		for i, s := range into {
			n := headers[i].count
			if len(headers) == 1 {
				n = columns
			}
			if s == nil {
				fields = append(fields, make([][]float32, n)...)
				continue
			}
			of := make([][]float32, n)
			// what has no value is left without it, but for the reactions, which are only given where there are supports
			missing := float32(math.NaN())
			if s.onNodes && strings.Contains(strings.ToLower(s.path), "reac") {
				missing = 0
			}
			for c := range of {
				of[c] = make([]float32, size)
				for k := range of[c] {
					of[c][k] = missing
				}
			}
			s.values[frame] = of
			fields = append(fields, of...)
		}
	}
	keep := frame >= 0
	families := []map[int][]gidSlot{}
	if !onNodes && points != nil {
		for family, of := range places.elem {
			if points.family == "" || points.family == family {
				families = append(families, of)
			}
		}
	}
	lines := 0
	var row []float64
	for {
		line, err := l.inside("Values")
		if err != nil {
			return err
		}
		if line == nil {
			// (the energies of the whole model come in one node)
			if lines == 1 && onNodes && len(fields) == 1 && fields[0] != nil && gidGlobal.MatchString(headers[0].path) {
				for i := range fields[0] {
					fields[0][i] = float32(row[1])
				}
			}
			return nil
		}
		if !keep {
			continue
		}
		lines++
		if row, err = l.numbers(line, row[:0]); err != nil {
			return err
		}
		if columns == 0 {
			columns = len(row) - 1
		}
		if len(fields) == 0 {
			if columns < 1 {
				return l.fail("there are no values after the number")
			}
			start()
		}
		for len(row) < 1+perPlace*columns { // the other Gauss points
			if line, err = l.inside("Values"); err != nil {
				return err
			}
			before := len(row)
			if line != nil {
				if row, err = l.numbers(line, row); err != nil {
					return err
				}
			}
			if len(row) == before || len(row) > 1+perPlace*columns {
				return l.fail("%d %v needs %d values", int(row[0]), map[bool]string{true: "(a node)", false: "(an element)"}[onNodes], perPlace*columns)
			}
		}
		if len(row) != 1+perPlace*columns {
			return l.fail("there are %d values where the first line has %d", len(row)-1, perPlace*columns)
		}
		for i, v := range row[1:] {
			if v <= gidNoResult*0.999 {
				row[i+1] = math.NaN()
			} else if math.Abs(v) < 1e-30 {
				row[i+1] = 0
			}
		}
		if onNodes {
			if at, ok := places.node[int(row[0])]; ok {
				for c, f := range fields {
					if f != nil {
						f[at] = float32(row[1+c])
					}
				}
			}
			continue
		}
		for _, of := range families {
			for _, slot := range of[int(row[0])] {
				places.found[slot.mesh] = true
				slots := slot.mesh.per
				if slot.mesh.shape.dim == 1 {
					slots = places.stations
				}
				weights := points.to(slot.mesh.shape, slots)
				for c, f := range fields {
					if f == nil {
						continue
					}
					for v, of := range weights {
						sum := 0.0
						for g, w := range of {
							if w != 0 {
								sum += w * row[1+c+g*columns]
							}
						}
						f[slot.first+v] = float32(sum)
					}
				}
			}
		}
	}
}

var gidGlobal = regexp.MustCompile(`(?i)energy|energ[ií]a`)
