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
// Read: triangles of 3 nodes, with results on the nodes or on 1 or 3 Gauss points (or on others whose coordinates are
// given). Any other element is left out with a warning. The binary files (.post.bin, .post.h5) are refused.

const gidNoResult = -3.40282346638528860e+38

// the natural coordinates of the Gauss points that GiD knows by their number
var gidTrianglePoints = map[int][][2]float64{
	1: {{1.0 / 3, 1.0 / 3}},
	3: {{0.5, 0}, {0.5, 0.5}, {0, 0.5}},
}

type gidMesh struct {
	name     string
	elements []gidTriangle
}

type gidTriangle struct {
	id    int
	nodes [3]int
}

type gidMeshes struct {
	nodes    map[int][3]float64
	meshes   []gidMesh
	warnings []string
}

// gidSeries is a result with its values in each analysis and step.
type gidSeries struct {
	path    string // "Shells//Stresses_Top"
	kind    string // in lower case: scalar, vector, matrix…
	onNodes bool
	names   []string // of its components; "" those that the file does not name
	given   int      // how many names the file gives, which may be more than the values
	unit    string
	// of each frame (gidResults.frames) and component: one value for each node, or three for each triangle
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
	// of each triangle: the local x of its shell
	axes map[int][3]float64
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
			elemType = strings.ToLower(after(words, "elemtype")) + after(words, "nnode")
			name = ""
			if len(words) > 1 && !strings.EqualFold(words[1], "dimension") && !strings.EqualFold(words[1], "elemtype") {
				name = words[1]
			}
			mesh = nil
			if elemType == "triangle3" {
				out.meshes = append(out.meshes, gidMesh{name: name})
				mesh = &out.meshes[len(out.meshes)-1]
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
				if len(row) < 4 {
					// (RamSeries calls triangles the lines with a support)
					leave(fmt.Sprintf("triangle%d", len(row)-1))
					continue
				}
				mesh.elements = append(mesh.elements, gidTriangle{int(row[0]), [3]int{int(row[1]), int(row[2]), int(row[3])}})
			}
		case "group":
			return nil, l.fail("the meshes that change (Group) cannot be read")
		}
	}
	for _, m := range out.meshes {
		for _, e := range m.elements {
			for _, n := range e.nodes {
				if _, ok := out.nodes[n]; !ok {
					return nil, fmt.Errorf("%s: the triangle %d of %q has the node %d, which has no coordinates", file, e.id, m.name, n)
				}
			}
		}
	}
	types := make([]string, 0, len(other))
	for t := range other {
		types = append(types, t)
	}
	sort.Strings(types)
	for _, t := range types {
		out.warnings = append(out.warnings, fmt.Sprintf("%d elements of type %s (its number of nodes last) are left out: only triangles of 3 nodes are read", other[t], t))
	}
	if out.dropCopies(); len(out.meshes) == 0 {
		return nil, fmt.Errorf("%s has no triangles of 3 nodes, the only elements that are read", file)
	}
	return out, nil
}

var (
	gidStructureName = regexp.MustCompile(`(?i)^mesh(_\d+)?$`)
	gidLoadName      = regexp.MustCompile(`(?i)constraint|load|weight|pressure|support|carga|apoyo|peso|presi[oó]n`)
)

// dropCopies leaves out the meshes whose triangles are all in others: GiD repeats those that have a load or a support
// in a mesh of it. Between two that are the same, the one of the structure stays.
func (g *gidMeshes) dropCopies() {
	rank := func(m gidMesh) int {
		switch {
		case gidStructureName.MatchString(m.name):
			return 2
		case gidLoadName.MatchString(m.name):
			return 0
		}
		return 1
	}
	key := func(e gidTriangle) [3]int {
		n := e.nodes
		slices.Sort(n[:])
		return n
	}
	times := map[[3]int]int{}
	var order []int
	for i, m := range g.meshes {
		order = append(order, i)
		for _, e := range m.elements {
			times[key(e)]++
		}
	}
	sort.SliceStable(order, func(i, j int) bool {
		a, b := g.meshes[order[i]], g.meshes[order[j]]
		if rank(a) != rank(b) {
			return rank(a) < rank(b)
		}
		if len(a.elements) != len(b.elements) {
			return len(a.elements) < len(b.elements)
		}
		return order[i] > order[j]
	})
	dropped := map[int]bool{}
	for _, i := range order {
		all := true
		for _, e := range g.meshes[i].elements {
			all = all && times[key(e)] > 1
		}
		if all {
			dropped[i] = true
			for _, e := range g.meshes[i].elements {
				times[key(e)]--
			}
		}
	}
	var kept []gidMesh
	for i, m := range g.meshes {
		if !dropped[i] {
			kept = append(kept, m)
		}
	}
	g.meshes = kept
}

// gidPlaces says where the values of each node and triangle go.
type gidPlaces struct {
	node  map[int]int   // of each node, its place
	elem  map[int][]int // of each triangle, its places: it may be in two meshes
	elems int
}

// gidPoints are the Gauss points of a result: how their values go to the 3 vertices.
type gidPoints struct {
	triangle bool
	count    int
	given    bool
	at       [][2]float64
	// of each vertex, what it takes of each point; nil when it is not known
	vertices [][]float64
}

// extrapolate finds the plane of the values on the Gauss points (by least squares, when they are more than 3).
func (p *gidPoints) extrapolate() {
	if !p.triangle {
		return
	}
	at := p.at
	if !p.given {
		at = gidTrianglePoints[p.count]
	}
	if len(at) != p.count || p.count < 1 {
		return
	}
	if p.count < 3 { // no plane: the mean
		for range 3 {
			w := make([]float64, p.count)
			for i := range w {
				w[i] = 1 / float64(p.count)
			}
			p.vertices = append(p.vertices, w)
		}
		return
	}
	shape := func(q [2]float64) [3]float64 { return [3]float64{1 - q[0] - q[1], q[0], q[1]} }
	var a [3][3]float64 // NᵀN
	for _, q := range at {
		n := shape(q)
		for i := range 3 {
			for j := range 3 {
				a[i][j] += n[i] * n[j]
			}
		}
	}
	cofactor := func(i, j int) float64 {
		i1, i2, j1, j2 := (i+1)%3, (i+2)%3, (j+1)%3, (j+2)%3
		return a[i1][j1]*a[i2][j2] - a[i1][j2]*a[i2][j1]
	}
	det := a[0][0]*cofactor(0, 0) + a[0][1]*cofactor(0, 1) + a[0][2]*cofactor(0, 2)
	if math.Abs(det) < 1e-9 { // on a line
		return
	}
	for i := range 3 {
		w := make([]float64, len(at))
		for k, q := range at {
			n := shape(q)
			for j := range 3 {
				w[k] += cofactor(j, i) / det * n[j]
			}
		}
		p.vertices = append(p.vertices, w)
	}
}

var gidPredefined = regexp.MustCompile(`(?i)triangle_(\d+)$`) // GP_TRIANGLE_3, __internal_Triangle_1

// gidHeader is a result of the header of some values: those of a ResultGroup have several.
type gidHeader struct {
	path, kind, unit string
	names            []string
	count            int // of its values; 0: those of the first line
}

func readGidResults(file string, r io.Reader, places gidPlaces) (*gidResults, error) {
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
	var frame gidFrame
	var headers []gidHeader
	var onNodes bool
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
			p, err := l.gaussPoints(strings.EqualFold(after(words, "elemtype"), "triangle"))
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
			why := ""
			p := points[gp]
			if !onNodes {
				if m := gidPredefined.FindStringSubmatch(gp); p == nil && m != nil {
					n, _ := strconv.Atoi(m[1])
					p = &gidPoints{triangle: true, count: n}
					p.extrapolate()
					points[gp] = p
				}
				if p == nil || p.vertices == nil {
					why = fmt.Sprintf("only the Gauss points of triangles of 3 nodes are read, with 1 or 3 points or with their coordinates, and not %q", gp)
				}
			}
			if len(headers) == 1 && headers[0].kind == "localaxes" && !onNodes && gidShellAxes.MatchString(headers[0].path) && out.axes == nil {
				if out.axes, err = l.localAxes(p); err != nil {
					return nil, err
				}
				headers = nil
				continue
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
			if err := l.values(headers, into, at, onNodes, p, places); err != nil {
				return nil, err
			}
			headers = nil
		}
	}
}

// the local axes of the shells, in which their forces and moments are (not those of the loads)
var gidShellAxes = regexp.MustCompile(`(?i)^shells//local_axes$`)

// localAxes reads the local x of each triangle, at its first Gauss point. The file has the three Euler angles of the axes
// (z, x, z), by rows: checked with the results of RamSeries, whose z is the normal of the triangle.
func (l *gidLines) localAxes(points *gidPoints) (map[int][3]float64, error) {
	out := map[int][3]float64{}
	more := 0
	if points != nil {
		more = max(1, points.count) - 1
	}
	var row []float64
	for {
		line, err := l.inside("Values")
		if err != nil {
			return nil, err
		}
		if line == nil {
			return out, nil
		}
		if row, err = l.numbers(line, row[:0]); err != nil {
			return nil, err
		}
		if len(row) == 4 {
			sa, ca := math.Sincos(row[1])
			sb, cb := math.Sincos(row[2])
			sc, cc := math.Sincos(row[3])
			out[int(row[0])] = [3]float64{cc*ca - sc*cb*sa, -sc*ca - cc*cb*sa, sb * sa}
		}
		for range more {
			if line, err = l.inside("Values"); err != nil {
				return nil, err
			}
			if line == nil {
				return out, nil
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

func (l *gidLines) gaussPoints(triangle bool) (*gidPoints, error) {
	p := &gidPoints{triangle: triangle}
	for {
		line, err := l.inside("GaussPoints")
		if err != nil {
			return nil, err
		}
		if line == nil {
			p.extrapolate()
			return p, nil
		}
		text := strings.ToLower(string(line))
		_, value, _ := strings.Cut(text, ":")
		switch {
		case strings.HasPrefix(text, "number"):
			p.count, _ = strconv.Atoi(strings.TrimSpace(value))
		case strings.HasPrefix(text, "natural"):
			p.given = strings.TrimSpace(value) == "given"
		case strings.HasPrefix(text, "nodes"):
		default:
			row, err := l.numbers(line, nil)
			if err != nil {
				return nil, err
			}
			if len(row) >= 2 {
				p.at = append(p.at, [2]float64{row[0], row[1]})
			}
		}
	}
}

// values reads the block of values of one or several results in a frame.
func (l *gidLines) values(headers []gidHeader, into []*gidSeries, frame int, onNodes bool, points *gidPoints, places gidPlaces) error {
	perPlace, size := 1, len(places.node)
	if !onNodes {
		size = 3 * places.elems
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
	var row []float64
	for {
		line, err := l.inside("Values")
		if err != nil {
			return err
		}
		if line == nil {
			return nil
		}
		if !keep {
			continue
		}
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
				return l.fail("%d %v needs %d values", int(row[0]), map[bool]string{true: "(a node)", false: "(a triangle)"}[onNodes], perPlace*columns)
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
		for _, at := range places.elem[int(row[0])] {
			for c, f := range fields {
				if f == nil {
					continue
				}
				for v, weights := range points.vertices {
					sum := 0.0
					for g, w := range weights {
						sum += w * row[1+c+g*columns]
					}
					f[3*at+v] = float32(sum)
				}
			}
		}
	}
}
