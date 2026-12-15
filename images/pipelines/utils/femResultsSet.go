package utils

import (
	"archive/zip"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"

	"github.com/apache/arrow/go/v14/parquet"
	"github.com/apache/arrow/go/v14/parquet/compress"
	"github.com/apache/arrow/go/v14/parquet/file"
)

// A set of Parquet files with its manifest.json that another program wrote, in a .zip (docs/formato_resultados_fem.md,
// section 10). Its files are not written again: they are checked, reading them by parts because they may not fit in
// memory, and what only pipelines knows is added (the extremes of the steps, the ranges of the combinations, where each
// result is). The readers take the rows by their position, and so their order is checked whole.

const (
	femManifestMaxBytes = 64 << 20
	// the columns kept in memory while the ranges are looked for
	femColumnsCache = 512 << 20
	femGivenWarning = 20
	// beyond these the viewer is slow, and it is said
	femSlowChunkBytes = 16 << 20
	// of a row group, which is read whole
	femGroupMaxRows  = 64 << 20
	femSlowFileBytes = 4 * femFileBytes
)

var (
	femFileName    = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,100}\.parquet$`)
	femStateColumn = regexp.MustCompile(`^(.+)__([1-9][0-9]{0,8})$`)
	// those that every reader can decompress: this one, DuckDB and the viewer's
	femCodecs = []compress.Compression{compress.Codecs.Uncompressed, compress.Codecs.Snappy, compress.Codecs.Gzip, compress.Codecs.Brotli, compress.Codecs.Zstd}
)

// The files that WriteFemResultsSet leaves next to the folder of the set
const FemResultsZipFile = "results.zip"

// WriteFemResultsSet converts the JSON of some results, to be saved in a file fileName (a .zip), and leaves in dir the folder
// of the set, its manifest.json and the .zip with both. It returns the name of the folder.
func WriteFemResultsSet(results []byte, fileName, dir string) (string, error) {
	var data simulationData
	if err := json.Unmarshal(results, &data); err != nil {
		return "", err
	}
	fr := NewFemResultsProcessor(dir, fileName, "")
	if err := fr.process(&data, nil); err != nil {
		return "", err
	}
	out, err := os.Create(filepath.Join(dir, FemResultsZipFile))
	if err != nil {
		return "", err
	}
	defer out.Close()
	if err := fr.zipSet(out); err != nil {
		return "", err
	}
	return fr.path(), out.Close()
}

// FemResultsZip makes the .zip of a set from the JSON of some results, with the 3D model that they are of (nil: without it).
func FemResultsZip(results, glb []byte, out io.Writer) error {
	dir, err := os.MkdirTemp("", "femzip_")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	var data simulationData
	if err := json.Unmarshal(results, &data); err != nil {
		return err
	}
	fr := NewFemResultsProcessor(dir, "results.json", "")
	if err := fr.process(&data, nil); err != nil {
		return err
	}
	if glb != nil {
		if err := os.WriteFile(filepath.Join(dir, GidModel), glb, 0o600); err != nil {
			return err
		}
	}
	return fr.zipSet(out)
}

// zipSet puts the set that was written, its manifest and its 3D model, if there is one, in a .zip
func (fr *FemResultsProcessor) zipSet(out io.Writer) error {
	w := zip.NewWriter(out)
	add := func(path string, method uint16) error {
		in, err := os.Open(path)
		if err != nil {
			return err
		}
		defer in.Close()
		entry, err := w.CreateHeader(&zip.FileHeader{Name: filepath.Base(path), Method: method})
		if err != nil {
			return err
		}
		_, err = io.Copy(entry, in)
		return err
	}
	files, err := filepath.Glob(filepath.Join(fr.parquetDir, fr.path(), "*"))
	if err != nil {
		return err
	}
	for _, path := range files { // (they are compressed already)
		if err := add(path, zip.Store); err != nil {
			return err
		}
	}
	if err := add(filepath.Join(fr.parquetDir, GidModel), zip.Deflate); err != nil && !os.IsNotExist(err) {
		return err
	}
	if err := add(filepath.Join(fr.parquetDir, FemManifest), zip.Deflate); err != nil {
		return err
	}
	return w.Close()
}

// processSet checks the set of a .zip and leaves its files and its manifest as those of any other results.
func (fr *FemResultsProcessor) processSet(entries []*zip.File, workDir string, maxBytes int64) (err error) {
	// (the reader of Parquet panics with some files that are damaged)
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("a Parquet file is damaged: %v", r)
		}
	}()
	in := &femSetInput{fr: fr, work: workDir, left: maxBytes, entries: map[string]*zip.File{}, used: map[string]bool{}}
	var models []string
	for _, f := range entries {
		name := entryName(f)
		if name == "" {
			continue
		}
		if in.entries[name] != nil {
			return fmt.Errorf("the .zip has two files %s", name)
		}
		in.entries[name] = f
		if strings.EqualFold(filepath.Ext(name), ".glb") {
			models = append(models, name)
		}
	}
	if len(models) > 1 {
		return fmt.Errorf("the .zip has several 3D models (%s): it may have one", strings.Join(models, ", "))
	}
	in.dir = filepath.Join(fr.parquetDir, fr.path())
	if err := os.MkdirAll(in.dir, 0o755); err != nil {
		return err
	}
	defer in.close()
	if err := in.readManifest(); err != nil {
		return err
	}
	for _, check := range []func() error{in.checkMeshes, in.checkPoints, in.checkStates, in.checkSteps, in.checkHistories} {
		if err := check(); err != nil {
			return err
		}
	}
	if len(models) == 1 {
		if err := in.takeModel(models[0]); err != nil {
			return err
		}
	}
	for name := range in.entries {
		if strings.HasSuffix(name, ".parquet") && !in.used[name] {
			in.set.warnings = append(in.set.warnings, fmt.Sprintf("%s is not used: manifest.json does not name it", name))
		}
	}
	sort.Strings(in.set.warnings[in.givenWarnings:])

	set := in.set
	set.readResults(in.fields)
	set.findExtremes()
	if in.out.StepIndex, err = set.writeStepIndex(in.dir); err != nil {
		return fmt.Errorf("error writing the index of the steps: %w", err)
	}
	if err := fr.writeManifest(in.metadata, set, in.fields, in.out); err != nil {
		return err
	}
	return in.err
}

// femSetInput is a set being checked.
type femSetInput struct {
	fr      *FemResultsProcessor
	work    string
	dir     string // of the set
	left    int64  // bytes that may still be decompressed
	entries map[string]*zip.File
	used    map[string]bool
	open    []*femParquet

	metadata      map[string]json.RawMessage
	fields        []map[string]any
	given         FemSetFiles
	out           FemSetFiles
	set           *femSet
	givenWarnings int

	// the columns read last, and the first error reading them
	cache      map[string][]float32
	order      []string
	cacheBytes int
	err        error
}

func (in *femSetInput) close() {
	for _, p := range in.open {
		p.close()
	}
}

func (in *femSetInput) readManifest() error {
	fail := func(format string, a ...any) error { return fmt.Errorf(FemManifest+": "+format, a...) }
	entry, err := in.entries[FemManifest].Open()
	if err != nil {
		return fail("%w", err)
	}
	defer entry.Close()
	raw, err := io.ReadAll(io.LimitReader(entry, femManifestMaxBytes+1))
	if err != nil {
		return fail("%w", err)
	}
	if len(raw) > femManifestMaxBytes {
		return fail("it is larger than %d MB", femManifestMaxBytes>>20)
	}
	var m struct {
		FemContent
		Type              string           `json:"type"`
		Format            int              `json:"format"`
		ResultFields      []map[string]any `json:"resultFields"`
		DeformationFields []string         `json:"deformationFields"`
		Meshes            []FemMeshInfo    `json:"meshes"`
		Files             FemSetFiles      `json:"files"`
		Warnings          []string         `json:"warnings"`
	}
	if err := json.Unmarshal(raw, &m); err != nil {
		return fail("%w", err)
	}
	if m.Type != FemResultsType {
		return fail("its type must be %q", FemResultsType)
	}
	if m.Format != FemResultsFormat {
		return fail("its format is %d, and this platform reads the %d", m.Format, FemResultsFormat)
	}
	if err := json.Unmarshal(raw, &in.metadata); err != nil {
		return fail("%w", err)
	}
	content := m.FemContent
	if len(content.States) == 0 && len(content.Sequences) == 0 {
		return fail("it has no states and no sequences")
	}
	sort.SliceStable(content.States, func(i, j int) bool { return content.States[i].ID < content.States[j].ID })
	// the steps of the sequences, one after another
	steps := 0
	sort.SliceStable(content.Sequences, func(i, j int) bool { return content.Sequences[i].First < content.Sequences[j].First })
	for _, q := range content.Sequences {
		if q.First != steps || q.Last < q.First {
			return fail("the sequence %q must have steps from %d on: they go from 0, one sequence after another", q.Name, steps)
		}
		steps = q.Last + 1
	}
	row := 0
	for i := range content.Histories {
		content.Histories[i].FirstRow = row
		row += max(content.Histories[i].Frames, 0)
	}
	if err := content.Check(); err != nil {
		return fail("%w", err)
	}
	entriesOf := make([]int, steps)
	for i := range entriesOf {
		entriesOf[i] = i
	}
	content.setDefault(nil, entriesOf)

	results := map[string]bool{} // and whether each is calculated from others
	for i, f := range m.ResultFields {
		name, _ := f["resultName"].(string)
		if _, again := results[name]; name == "" || len(name) > 200 || again {
			return fail("resultFields: the name of the result %d is missing, too long or repeated (%q)", i+1, name)
		}
		results[name] = f["derived"] != nil
	}
	moves := map[string]bool{}
	for _, name := range m.DeformationFields {
		if derived, ok := results[name]; !ok || derived {
			return fail("deformationFields: there is no result %q", name)
		}
		moves[name] = true
	}
	if len(m.DeformationFields) > 3 {
		return fail("deformationFields has the components of the displacement: three at most")
	}
	if len(m.Meshes) == 0 {
		return fail("it has no meshes")
	}
	set := &femSet{content: content, steps: steps}
	kinds := []*femKind{&set.nodal, &set.elem}
	for i, name := range []string{"nodal", "elem"} {
		*kinds[i] = femKind{name: name, stateColumns: map[string]map[int]bool{}, source: &femKindFiles{in: in, name: name, fields: map[string][]bool{}, states: map[int]*femParquet{}}}
	}
	meshNames := map[string]bool{}
	for i, mesh := range m.Meshes {
		if mesh.Name == "" || meshNames[mesh.Name] {
			return fail("meshes: the name of the mesh %d is missing or repeated (%q)", i, mesh.Name)
		}
		meshNames[mesh.Name] = true
		if mesh.NumNodes < 3 || mesh.NumElems < 1 || mesh.NumNodes > math.MaxInt32 || mesh.NumElems > math.MaxInt32/3 {
			return fail("the mesh %s: numNodes and numElems are not those of a mesh of triangles", mesh.Name)
		}
		if len(mesh.BarAxes)%7 != 0 {
			return fail("the mesh %s: barAxes has 7 numbers for each bar", mesh.Name)
		}
		if d := mesh.Diagram; d != nil {
			if _, ok := results[d.Field]; !ok {
				return fail("the mesh %s: there is no result %q, that of its diagram", mesh.Name, d.Field)
			}
		}
		for _, name := range mesh.Of {
			if !slices.Contains(content.names(), name) {
				return fail("the mesh %s: there is no state %q", mesh.Name, name)
			}
		}
		seen := map[string]bool{}
		for j, names := range [][]string{mesh.NodalFields, mesh.ElemFields} {
			for _, name := range names {
				if derived, ok := results[name]; !ok || derived || seen[name] {
					return fail("the mesh %s: the result %q is not in resultFields, is calculated from others or is repeated", mesh.Name, name)
				}
				if mesh.Symbols != "" && !moves[name] {
					return fail("the mesh %s is of symbols: it can only have the displacements, and not %s", mesh.Name, name)
				}
				seen[name] = true
				fields := kinds[j].source.fields
				if fields[name] == nil {
					fields[name] = make([]bool, len(m.Meshes))
					kinds[j].columns = append(kinds[j].columns, name)
				}
				fields[name][i] = true
			}
		}
		for j, rows := range []int{mesh.NumNodes, mesh.NumElems * gaussPointsPerElement} {
			if len([][]string{mesh.NodalFields, mesh.ElemFields}[j]) == 0 {
				rows = 0
			}
			kinds[j].rows = append(kinds[j].rows, rows)
		}
		mesh.NodalFields, mesh.ElemFields = list(mesh.NodalFields), list(mesh.ElemFields)
		set.info = append(set.info, mesh)
		set.meshes = append(set.meshes, MeshResult{Name: mesh.Name, Symbols: mesh.Symbols})
	}
	if set.nodal.empty() && set.elem.empty() {
		return fail("no mesh has results")
	}
	set.warnings = append(set.warnings, m.Warnings[:min(len(m.Warnings), femGivenWarning)]...)
	in.givenWarnings = len(set.warnings)
	in.fields, in.given, in.set = m.ResultFields, m.Files, set
	in.cache = map[string][]float32{}
	return nil
}

// take decompresses a file that the manifest names and opens it. It goes to the set with the name that the platform
// gives it or, when that is "", to the folder of work.
func (in *femSetInput) take(what string, given *FemFile, name string) (*femParquet, *FemFile, error) {
	if given == nil {
		return nil, nil, fmt.Errorf("%s: files does not name the file of the %s", FemManifest, what)
	}
	if !femFileName.MatchString(given.Name) {
		return nil, nil, fmt.Errorf("%s: %q is not the name of a Parquet file", FemManifest, given.Name)
	}
	entry := in.entries[given.Name]
	if entry == nil {
		return nil, nil, fmt.Errorf("the .zip has no %s, which %s names", given.Name, FemManifest)
	}
	if in.used[given.Name] {
		return nil, nil, fmt.Errorf("%s names %s twice", FemManifest, given.Name)
	}
	in.used[given.Name] = true
	path := filepath.Join(in.dir, name)
	if name == "" {
		path = filepath.Join(in.work, "given_"+given.Name)
	}
	n, err := extract(entry, path, in.left)
	if err != nil {
		return nil, nil, err
	}
	in.left -= n
	p, err := openFemParquet(path, given.Name)
	if err != nil {
		return nil, nil, err
	}
	in.open = append(in.open, p)
	return p, &FemFile{Name: name, Bytes: n}, nil
}

func (in *femSetInput) checkMeshes() error {
	p, f, err := in.take("meshes", in.given.Mesh, "mesh.parquet")
	if err != nil {
		return err
	}
	in.out.Mesh = f
	info := in.set.info
	rows := 0
	for _, m := range info {
		rows += m.NumElems
	}
	if err := p.hasRows(rows, "a row for each triangle of the meshes"); err != nil {
		return err
	}
	if err := p.known([]string{"mesh", "elem", "node_1", "node_2", "node_3"}, []string{"local_x", "local_y", "local_z", "edges"}); err != nil {
		return err
	}
	elems := make([]int, len(info))
	for i, m := range info {
		elems[i] = m.NumElems
	}
	if err := p.inOrder("mesh", "elem", func() func() (int, int) { return meshRows(elems, 1) }); err != nil {
		return err
	}
	for _, c := range []string{"node_1", "node_2", "node_3"} {
		mesh, left := 0, elems[0]
		if err := p.int32s(c, false, func(row int, node int32, _ bool) error {
			for left == 0 {
				mesh++
				left = elems[mesh]
			}
			left--
			if node < 1 || int(node) > info[mesh].NumNodes {
				return fmt.Errorf("%s, row %d: the mesh %s has no node %d (they go from 1 to %d)", p.name, row+1, info[mesh].Name, node, info[mesh].NumNodes)
			}
			return nil
		}); err != nil {
			return err
		}
	}
	if _, ok := p.columns["edges"]; ok {
		if err := p.int32s("edges", false, func(row int, v int32, _ bool) error {
			if v < 0 || v > 7 {
				return fmt.Errorf("%s, row %d: edges is %d, and it goes from 0 to 7", p.name, row+1, v)
			}
			return nil
		}); err != nil {
			return err
		}
	}
	return p.vectors("local")
}

func (in *femSetInput) checkPoints() error {
	if in.given.Points == nil {
		for _, m := range in.set.info {
			if m.Diagram != nil {
				return fmt.Errorf("the mesh %s has a diagram: files must name points.parquet, with its offsets", m.Name)
			}
		}
		return nil
	}
	p, f, err := in.take("points", in.given.Points, "points.parquet")
	if err != nil {
		return err
	}
	in.out.Points = f
	if err := p.known([]string{"mesh", "node"}, []string{"ring", "label", "lift_x", "lift_y", "lift_z",
		"axis_shift_x", "axis_shift_y", "axis_shift_z", "offset_x", "offset_y", "offset_z"}); err != nil {
		return err
	}
	info := in.set.info
	// the meshes that it has, in order, each with all its nodes
	var of []int32
	mesh, node := -1, 0
	if err := p.int32s("mesh", false, func(row int, m int32, _ bool) error {
		if int(m) != mesh {
			if int(m) < mesh || int(m) >= len(info) || mesh >= 0 && node != info[mesh].NumNodes {
				return fmt.Errorf("%s, row %d: the rows go by meshes, in order, and each one has all its nodes", p.name, row+1)
			}
			mesh, node = int(m), 0
			of = append(of, m)
		}
		node++
		return nil
	}); err != nil {
		return err
	}
	rows := make([]int, len(info))
	total := 0
	for _, m := range of {
		rows[m] = info[m].NumNodes
		total += rows[m]
	}
	if err := p.hasRows(total, "a row for each node of its meshes"); err != nil {
		return err
	}
	if total == 0 {
		return fmt.Errorf("%s has no rows: files must not name it", p.name)
	}
	if err := p.inOrder("", "node", func() func() (int, int) { return meshRows(rows, 1) }); err != nil {
		return err
	}
	for i, m := range info {
		if m.Diagram != nil && rows[i] == 0 {
			return fmt.Errorf("%s has no rows of the mesh %s, which has a diagram", p.name, m.Name)
		}
	}
	next := meshRows(rows, 1)
	for _, c := range []string{"ring", "label"} {
		if _, ok := p.columns[c]; !ok {
			continue
		}
		next = meshRows(rows, 1)
		if err := p.int32s(c, true, func(row int, v int32, ok bool) error {
			mesh, _ := next()
			if ok && (v < 0 || c == "label" && int(v) > len(info[mesh].Labels)) {
				return fmt.Errorf("%s, row %d: %s is %d, which the mesh %s has not", p.name, row+1, c, v, info[mesh].Name)
			}
			return nil
		}); err != nil {
			return err
		}
	}
	for _, v := range []string{"lift", "axis_shift", "offset"} {
		if err := p.vectors(v); err != nil {
			return err
		}
	}
	return nil
}

// kindFiles takes the files of a range of states or steps, and checks what each of their rows is
func (in *femSetInput) kindFiles(what, name string, r FemStepRange, nodal, elem *FemFile, steps int, use func(k *femKind, p *femParquet) error) (*FemFile, *FemFile, error) {
	out := [2]*FemFile{}
	for i, k := range []*femKind{&in.set.nodal, &in.set.elem} {
		given := []*FemFile{nodal, elem}[i]
		if k.empty() {
			if given != nil {
				return nil, nil, fmt.Errorf("%s: no mesh has results for %s", FemManifest, given.Name)
			}
			continue
		}
		p, f, err := in.take(fmt.Sprintf("%s %d-%d (%s)", what, r.First, r.Last, k.name), given, fmt.Sprintf("%s_%s_%04d-%04d.parquet", k.name, name, r.First, r.Last))
		if err != nil {
			return nil, nil, err
		}
		out[i] = f
		if f.Bytes > femSlowFileBytes {
			in.set.warnings = append(in.set.warnings, fmt.Sprintf("%s takes %d MB: with files of about %d MB the viewer is more fluent", p.name, f.Bytes>>20, femFileBytes>>20))
		}
		rows := k.totalRows()
		if err := p.hasRows(rows*max(steps, 1), "a row for each node (or vertex of each triangle) of the meshes with results, in each step"); err != nil {
			return nil, nil, err
		}
		if steps > 0 {
			if err := p.int32s("step", false, func(row int, step int32, _ bool) error {
				if want := r.First + row/rows; int(step) != want {
					return fmt.Errorf("%s, row %d: its step is %d and must be %d (the rows go by step, mesh and node)", p.name, row+1, step, want)
				}
				return nil
			}); err != nil {
				return nil, nil, err
			}
		}
		id := "node"
		ids := k.rows
		if k.name == "elem" {
			id = "elem"
			if err := p.int32s("point", false, func(row int, point int32, _ bool) error {
				if want := row%gaussPointsPerElement + 1; int(point) != want {
					return fmt.Errorf("%s, row %d: its point is %d and must be %d", p.name, row+1, point, want)
				}
				return nil
			}); err != nil {
				return nil, nil, err
			}
		}
		each := 1
		if k.name == "elem" {
			each = gaussPointsPerElement
		}
		if err := p.inOrder("mesh", id, func() func() (int, int) { return meshRows(ids, each) }); err != nil {
			return nil, nil, err
		}
		if err := use(k, p); err != nil {
			return nil, nil, err
		}
	}
	return out[0], out[1], nil
}

func (k *femKind) idNames() []string {
	if k.name == "elem" {
		return []string{"mesh", "elem", "point"}
	}
	return []string{"mesh", "node"}
}

func (in *femSetInput) checkStates() error {
	states := in.set.content.States
	given := slices.Clone(in.given.States)
	sort.SliceStable(given, func(i, j int) bool { return given[i].First < given[j].First })
	for _, k := range []*femKind{&in.set.nodal, &in.set.elem} {
		for _, name := range k.columns {
			k.stateColumns[name] = map[int]bool{}
		}
	}
	next := 0 // the first state without a file
	for _, r := range given {
		ids := map[int]bool{}
		if next < len(states) && r.First > states[next].ID {
			return fmt.Errorf("%s: no file has the state %d", FemManifest, states[next].ID)
		}
		for ; next < len(states) && states[next].ID <= r.Last; next++ {
			if states[next].ID >= r.First {
				ids[states[next].ID] = true
			}
		}
		if len(ids) == 0 || !ids[r.First] || !ids[r.Last] {
			return fmt.Errorf("%s: the files of the states %d-%d are not of states that others do not have", FemManifest, r.First, r.Last)
		}
		nodal, elem, err := in.kindFiles("states", "states", r.FemStepRange, r.Nodal, r.Elem, 0, func(k *femKind, p *femParquet) error {
			for name := range p.columns {
				if slices.Contains(k.idNames(), name) {
					continue
				}
				m := femStateColumn.FindStringSubmatch(name)
				id := 0
				if m != nil {
					id, _ = strconv.Atoi(m[2])
				}
				if m == nil || !ids[id] || !k.has(m[1]) {
					return fmt.Errorf("%s: the column %s is not <result>__<state> of one of its states (%d-%d) and of a result of a mesh", p.name, name, r.First, r.Last)
				}
				if err := p.isFloat(name); err != nil {
					return err
				}
				k.stateColumns[m[1]][id] = true
				k.source.states[id] = p
			}
			if len(p.columns) > femFileColumns+3 {
				in.set.warnings = append(in.set.warnings, fmt.Sprintf("%s has %d columns: every reader downloads their index whole. With %d at most it opens sooner", p.name, len(p.columns), femFileColumns))
			}
			return nil
		})
		if err != nil {
			return err
		}
		in.out.States = append(in.out.States, FemStatesFiles{r.FemStepRange, nodal, elem})
	}
	if next < len(states) {
		return fmt.Errorf("%s: no file has the state %d", FemManifest, states[next].ID)
	}
	// a result that no state has, and no step: a name written wrong
	for _, k := range []*femKind{&in.set.nodal, &in.set.elem} {
		for _, name := range k.columns {
			if len(states) > 0 && in.set.steps == 0 && len(k.stateColumns[name]) == 0 {
				return fmt.Errorf("no file has a column of %s (%s__%d…)", name, name, states[0].ID)
			}
		}
	}
	return nil
}

func (in *femSetInput) checkSteps() error {
	given := slices.Clone(in.given.Steps)
	sort.SliceStable(given, func(i, j int) bool { return given[i].First < given[j].First })
	next := 0
	slow, uneven := false, false
	for _, r := range given {
		if r.First != next || r.Last < r.First || r.Last >= in.set.steps {
			return fmt.Errorf("%s: the files of the steps %d-%d: they go from 0 to %d, without gaps", FemManifest, r.First, r.Last, in.set.steps-1)
		}
		steps := r.Last - r.First + 1
		// The steps that the viewer downloads at once: those of a row group or, when they do not begin with a step, about
		// them. Of the file with more row groups, when both do not have the same.
		begins := map[int]bool{}
		nodal, elem, err := in.kindFiles("steps", "results", r.FemStepRange, r.Nodal, r.Elem, steps, func(k *femKind, p *femParquet) error {
			if err := p.known(append([]string{"step"}, append(k.idNames(), k.columns...)...), nil); err != nil {
				return err
			}
			for _, name := range k.columns {
				if err := p.isFloat(name); err != nil {
					return err
				}
			}
			own := map[int]bool{}
			row := 0
			for g := range p.r.NumRowGroups() {
				meta := p.r.MetaData().RowGroup(g)
				if step := r.First + (row+k.totalRows()-1)/k.totalRows(); step <= r.Last {
					own[step] = true
				}
				uneven = uneven || row%k.totalRows() != 0
				row += int(meta.NumRows())
				for c := range meta.NumColumns() {
					if chunk, err := meta.ColumnChunk(c); err == nil {
						slow = slow || chunk.TotalCompressedSize() > femSlowChunkBytes
					}
				}
			}
			if len(begins) > 0 && !maps.Equal(begins, own) {
				uneven = true
			}
			if len(own) > len(begins) {
				begins = own
			}
			k.source.steps = append(k.source.steps, femStepsFile{r.FemStepRange, p})
			return nil
		})
		if err != nil {
			return err
		}
		begins[r.First] = true
		firsts := sortedKeys(begins)
		var groups []FemStepRange
		for i, first := range firsts {
			last := r.Last
			if i+1 < len(firsts) {
				last = firsts[i+1] - 1
			}
			groups = append(groups, FemStepRange{first, last})
		}
		in.out.Steps = append(in.out.Steps, FemFileRange{r.FemStepRange, nodal, elem, groups})
		next = r.Last + 1
	}
	if next != in.set.steps {
		return fmt.Errorf("%s: no file has the step %d", FemManifest, next)
	}
	if slow {
		in.set.warnings = append(in.set.warnings, "the row groups of the steps are large: with those of about 1.5 MB for each result the animation starts sooner")
	}
	if uneven {
		in.set.warnings = append(in.set.warnings, "the row groups of the steps do not begin with a step, or those of nodes and elements are not of the same steps: the viewer downloads some of them twice")
	}
	if in.set.steps == 0 {
		return nil
	}

	p, _, err := in.take("index of the steps (stepIndex)", in.given.StepIndex, "")
	if err != nil {
		return err
	}
	if err := p.hasRows(in.set.steps, "a row for each step"); err != nil {
		return err
	}
	if err := p.int32s("step", false, func(row int, step int32, _ bool) error {
		if int(step) != row {
			return fmt.Errorf("%s, row %d: its step is %d and must be %d", p.name, row+1, step, row)
		}
		return nil
	}); err != nil {
		return err
	}
	values, labels := []float64(nil), []string(nil)
	for i := range in.set.content.Sequences {
		q := &in.set.content.Sequences[i]
		if q.Axis == "parameters" {
			if err := in.readPoints(p, q); err != nil {
				return err
			}
			continue
		}
		named := q.Axis == "case" || q.Axis == "envelope"
		if named && labels == nil {
			if labels, err = p.strings("label"); err != nil {
				return err
			}
		}
		if !named && values == nil {
			if values, err = p.doubles("value"); err != nil {
				return err
			}
		}
		for step := q.First; step <= q.Last; step++ {
			switch {
			case named && labels[step] == "":
				return fmt.Errorf("%s: the step %d, of the sequence %s, has no label", p.name, step, q.Name)
			case named:
				q.Labels = append(q.Labels, labels[step])
			case math.IsNaN(values[step]) || math.IsInf(values[step], 0):
				return fmt.Errorf("%s: the step %d, of the sequence %s, has no value", p.name, step, q.Name)
			default:
				q.Values = append(q.Values, values[step])
			}
		}
	}
	missing, err := in.set.content.checkPoints()
	if err != nil {
		return fmt.Errorf("%s: %w", p.name, err)
	}
	in.set.warnings = append(in.set.warnings, missing...)
	return nil
}

// readPoints reads the values of the variables in the steps of a sequence
func (in *femSetInput) readPoints(p *femParquet, q *FemSequence) error {
	q.Points = make([]map[string]float64, q.Last-q.First+1)
	for i := range q.Points {
		q.Points[i] = map[string]float64{}
	}
	for _, parameter := range in.set.content.Parameters {
		values, err := p.doubles(FemParameterColumn + parameter.Name)
		if err != nil {
			return err
		}
		for i := range q.Points {
			q.Points[i][parameter.Name] = values[q.First+i]
		}
	}
	return nil
}

func (in *femSetInput) checkHistories() error {
	histories := in.set.content.Histories
	given := slices.Clone(in.given.Histories)
	sort.SliceStable(given, func(i, j int) bool { return given[i].First < given[j].First })
	rows := 0
	for _, h := range histories {
		rows += h.Frames
	}
	next := 0
	for _, r := range given {
		if r.First != next || r.Last < r.First || r.Last >= rows {
			return fmt.Errorf("%s: the files of the histories have the rows 0 to %d, without gaps", FemManifest, rows-1)
		}
		p, f, err := in.take("histories", &r.FemFile, fmt.Sprintf("histories_%04d-%04d.parquet", r.First, r.Last))
		if err != nil {
			return err
		}
		if err := p.hasRows(r.Last-r.First+1, "those that "+FemManifest+" says"); err != nil {
			return err
		}
		first := r.First
		at := func(row int) (int, int) { // the history and the instant of a row
			row += first
			for i, h := range histories {
				if row < h.FirstRow+h.Frames {
					return i, row - h.FirstRow
				}
			}
			return -1, 0
		}
		if err := p.inOrder("history", "frame", func() func() (int, int) {
			n := -1
			return func() (int, int) {
				n++
				return at(n)
			}
		}); err != nil {
			return err
		}
		values, err := p.doubles("value")
		if err != nil {
			return err
		}
		coefs := map[int][]float64{}
		for row, value := range values {
			i, frame := at(row)
			h := &histories[i]
			if math.IsNaN(value) || len(h.Values) > 0 && value < h.Values[len(h.Values)-1] && h.Axis == "time" {
				return fmt.Errorf("%s: the history %s, instant %d: its value is missing, or goes back in time", p.name, h.Name, frame)
			}
			q := make([]float64, len(h.States))
			for j, id := range h.States {
				if coefs[id] == nil {
					if coefs[id], err = p.doubles(fmt.Sprintf("c__%d", id)); err != nil {
						return err
					}
				}
				if q[j] = coefs[id][row]; math.IsNaN(q[j]) || math.IsInf(q[j], 0) {
					return fmt.Errorf("%s: the history %s, instant %d, has no coefficient of the state %d", p.name, h.Name, frame, id)
				}
			}
			h.Values, h.Coefficients = append(h.Values, value), append(h.Coefficients, q)
		}
		in.out.Histories = append(in.out.Histories, FemRowsFile{r.FemStepRange, *f})
		next = r.Last + 1
	}
	if next != rows {
		return fmt.Errorf("%s: no file has the row %d of the histories", FemManifest, next)
	}
	for i := range histories {
		if h := &histories[i]; h.Parameter != "" {
			if err := h.checkAxis(); err != nil {
				return err
			}
		}
	}
	return nil
}

// takeModel leaves the 3D model of the .zip, which must be that of the meshes
func (in *femSetInput) takeModel(name string) error {
	path := filepath.Join(in.fr.parquetDir, GidModel)
	if _, err := extract(in.entries[name], path, in.left); err != nil {
		return err
	}
	glb, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	if err := checkFemModel(glb, in.set.info); err != nil {
		return fmt.Errorf("%s: %w", name, err)
	}
	return nil
}

func checkFemModel(glb []byte, meshes []FemMeshInfo) error {
	if len(glb) < 20 || string(glb[:4]) != "glTF" || int64(binary.LittleEndian.Uint32(glb[12:]))+20 > int64(len(glb)) {
		return errors.New("it is not a binary glTF")
	}
	var doc struct {
		Nodes []struct {
			Name   string         `json:"name"`
			Mesh   *int           `json:"mesh"`
			Extras map[string]any `json:"extras"`
		} `json:"nodes"`
		Meshes []struct {
			Primitives []struct {
				Indices    *int           `json:"indices"`
				Attributes map[string]int `json:"attributes"`
			} `json:"primitives"`
		} `json:"meshes"`
		Accessors []struct {
			Count int `json:"count"`
		} `json:"accessors"`
	}
	if err := json.Unmarshal(glb[20:20+binary.LittleEndian.Uint32(glb[12:])], &doc); err != nil {
		return fmt.Errorf("it is not a binary glTF: %w", err)
	}
	at := 0
	for _, node := range doc.Nodes {
		if node.Extras["type"] != "femObject" {
			continue
		}
		if at >= len(meshes) || node.Name != meshes[at].Name {
			return fmt.Errorf("its femObjects must be the meshes of %s, in the same order: %q is not there", FemManifest, node.Name)
		}
		if node.Mesh == nil || *node.Mesh < 0 || *node.Mesh >= len(doc.Meshes) || len(doc.Meshes[*node.Mesh].Primitives) != 1 {
			return fmt.Errorf("%s must be one mesh", node.Name)
		}
		primitive := doc.Meshes[*node.Mesh].Primitives[0]
		position, ok := primitive.Attributes["POSITION"]
		if primitive.Indices != nil || !ok || position < 0 || position >= len(doc.Accessors) || doc.Accessors[position].Count != 3*meshes[at].NumElems {
			return fmt.Errorf("%s must have the 3 vertices of each of its %d triangles, without indices", node.Name, meshes[at].NumElems)
		}
		at++
	}
	if at < len(meshes) {
		return fmt.Errorf("it has no femObject %s", meshes[at].Name)
	}
	return nil
}

// femKindFiles gives the values of a kind of results from the files of a set.
type femKindFiles struct {
	in     *femSetInput
	name   string
	fields map[string][]bool   // of each result, the meshes that have it
	states map[int]*femParquet // of each state, its file
	steps  []femStepsFile
}

type femStepsFile struct {
	FemStepRange
	p *femParquet
}

func (f *femKindFiles) kind() *femKind {
	if f.name == "elem" {
		return &f.in.set.elem
	}
	return &f.in.set.nodal
}

func (f *femKindFiles) state(name string, mesh, id int) []float32 {
	k := f.kind()
	p := f.states[id]
	if p == nil || !k.hasState(name, id) || !k.hasIn(name, mesh) {
		return nil
	}
	return f.ofMesh(f.in.column(p, fmt.Sprintf("%s__%d", name, id), 0, k.totalRows()), mesh)
}

func (f *femKindFiles) step(name string, mesh, step int) []float32 {
	k := f.kind()
	if !k.hasIn(name, mesh) {
		return nil
	}
	for _, file := range f.steps {
		if step >= file.First && step <= file.Last {
			return f.ofMesh(f.in.column(file.p, name, (step-file.First)*k.totalRows(), k.totalRows()), mesh)
		}
	}
	return nil
}

func (f *femKindFiles) ofMesh(values []float32, mesh int) []float32 {
	if values == nil {
		return nil
	}
	first := 0
	for _, rows := range f.kind().rows[:mesh] {
		first += rows
	}
	return values[first : first+f.kind().rows[mesh]]
}

// column gives some rows of a column. The row groups are read whole, and those read last are kept: the steps of one are
// asked for one after another. After an error it gives nothing: what is being calculated is not used.
func (in *femSetInput) column(p *femParquet, name string, first, n int) []float32 {
	if in.err != nil {
		return nil
	}
	var out []float32
	row := 0
	for g := range p.r.NumRowGroups() {
		begin, rows := row, int(p.r.MetaData().RowGroup(g).NumRows())
		row += rows
		if row <= first || begin >= first+n || rows == 0 {
			continue
		}
		values := in.group(p, name, g, begin, rows)
		if values == nil {
			return nil
		}
		from, to := max(first, begin), min(first+n, row)
		if to-from == n {
			return values[from-begin : to-begin]
		}
		out = append(out, values[from-begin:to-begin]...)
	}
	return out
}

func (in *femSetInput) group(p *femParquet, name string, g, first, n int) []float32 {
	key := fmt.Sprintf("%s:%s@%d", p.name, name, g)
	if values, ok := in.cache[key]; ok {
		return values
	}
	values, err := p.floats(name, first, n)
	if err != nil {
		in.err = err
		return nil
	}
	for in.cacheBytes+4*n > femColumnsCache && len(in.order) > 0 {
		in.cacheBytes -= 4 * len(in.cache[in.order[0]])
		delete(in.cache, in.order[0])
		in.order = in.order[1:]
	}
	in.cache[key], in.order, in.cacheBytes = values, append(in.order, key), in.cacheBytes+4*n
	return values
}

// meshRows gives the mesh and the number (from 1; each of them in `each` rows) of one row after another,
// and begins again after the last (the next step). There must be some row
func meshRows(rows []int, each int) func() (int, int) {
	mesh, row := 0, 0
	return func() (int, int) {
		for row == rows[mesh] {
			mesh, row = (mesh+1)%len(rows), 0
		}
		row++
		return mesh, (row-1)/each + 1
	}
}

func sortedKeys(m map[int]bool) []int {
	keys := make([]int, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Ints(keys)
	return keys
}

// femParquet is a Parquet file of plain columns, read by parts.
type femParquet struct {
	name    string // as the .zip gives it
	f       *os.File
	r       *file.Reader
	columns map[string]int
}

func openFemParquet(path, name string) (*femParquet, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	r, err := file.NewParquetReader(f)
	if err != nil {
		f.Close()
		return nil, fmt.Errorf("%s is not a valid Parquet file: %w", name, err)
	}
	p := &femParquet{name: name, f: f, r: r, columns: map[string]int{}}
	fail := func(format string, a ...any) (*femParquet, error) {
		p.close()
		return nil, fmt.Errorf(name+": "+format, a...)
	}
	schema := r.MetaData().Schema
	for c := range schema.NumColumns() {
		column := schema.Column(c)
		if column.MaxRepetitionLevel() > 0 || column.MaxDefinitionLevel() > 1 || len(column.ColumnPath()) != 1 {
			return fail("the column %s is a list or a structure: they must be plain", column.Path())
		}
		if _, again := p.columns[column.Name()]; again {
			return fail("it has two columns %s", column.Name())
		}
		p.columns[column.Name()] = c
	}
	for g := range r.NumRowGroups() {
		meta := r.MetaData().RowGroup(g)
		if meta.NumRows() > femGroupMaxRows {
			return fail("it has a row group of %d rows: the most is %d", meta.NumRows(), femGroupMaxRows)
		}
		for c := range meta.NumColumns() {
			chunk, err := meta.ColumnChunk(c)
			if err != nil {
				return fail("%w", err)
			}
			if !slices.Contains(femCodecs, chunk.Compression()) {
				return fail("it is compressed with %s: use zstd", chunk.Compression())
			}
		}
	}
	return p, nil
}

func (p *femParquet) close() {
	_ = p.r.Close()
	_ = p.f.Close()
}

func (p *femParquet) hasRows(n int, what string) error {
	if got := p.r.NumRows(); got != int64(n) {
		return fmt.Errorf("%s has %d rows and must have %d: %s", p.name, got, n, what)
	}
	return nil
}

// known says whether a file has some columns, and no others but the optional ones
func (p *femParquet) known(needed, optional []string) error {
	for _, name := range needed {
		if _, ok := p.columns[name]; !ok {
			return fmt.Errorf("%s has no column %s", p.name, name)
		}
	}
	for name := range p.columns {
		if !slices.Contains(needed, name) && !slices.Contains(optional, name) {
			return fmt.Errorf("%s has a column %s, which is not of these files", p.name, name)
		}
	}
	return nil
}

func (p *femParquet) isType(name, what string, types ...parquet.Type) error {
	c, ok := p.columns[name]
	if !ok {
		return fmt.Errorf("%s has no column %s", p.name, name)
	}
	if got := p.r.MetaData().Schema.Column(c).PhysicalType(); !slices.Contains(types, got) {
		return fmt.Errorf("%s: the column %s must be %s, and it is %s", p.name, name, what, got)
	}
	return nil
}

func (p *femParquet) isFloat(name string) error {
	return p.isType(name, "of 32-bit floats", parquet.Types.Float)
}

// vectors checks the three columns of a vector, which a file has all or none of
func (p *femParquet) vectors(name string) error {
	n := 0
	for _, axis := range []string{"_x", "_y", "_z"} {
		if _, ok := p.columns[name+axis]; ok {
			n++
			if err := p.isFloat(name + axis); err != nil {
				return err
			}
		}
	}
	if n != 0 && n != 3 {
		return fmt.Errorf("%s: %s must have its three columns, _x, _y and _z", p.name, name)
	}
	return nil
}

// femChunk is what the reader of each type of column has
type femChunk[T any] interface {
	HasNext() bool
	Err() error
	ReadBatch(batchSize int64, values []T, defLvls, repLvls []int16) (total int64, valuesRead int, err error)
}

// readFemColumn goes over the rows of a column, in the row groups that have some of those from first to last (not
// included); ok false for a null
func readFemColumn[T any](p *femParquet, name string, first, last int, each func(row int, v T, ok bool) error) error {
	const batch = 8192
	c := p.columns[name]
	optional := p.r.MetaData().Schema.Column(c).MaxDefinitionLevel() > 0
	values, levels := make([]T, batch), make([]int16, batch)
	var none T
	row := 0
	for g := range p.r.NumRowGroups() {
		rows := int(p.r.MetaData().RowGroup(g).NumRows())
		if row+rows <= first || row >= last {
			row += rows
			continue
		}
		column, err := p.r.RowGroup(g).Column(c)
		if err != nil {
			return fmt.Errorf("%s, column %s: %w", p.name, name, err)
		}
		chunk, ok := column.(femChunk[T])
		if !ok {
			return fmt.Errorf("%s: the column %s is of another type", p.name, name)
		}
		end := row + rows
		for row < end && row < last && chunk.HasNext() {
			total, read, err := chunk.ReadBatch(batch, values, levels, nil)
			if err != nil {
				return fmt.Errorf("%s, column %s: %w", p.name, name, err)
			}
			if total == 0 {
				break
			}
			at := 0
			for i := range int(total) {
				v, ok := none, !optional || levels[i] > 0
				if ok && at < read {
					v = values[at]
					at++
				}
				if row >= first && row < last {
					if err := each(row, v, ok); err != nil {
						return err
					}
				}
				row++
			}
		}
		if err := chunk.Err(); err != nil {
			return fmt.Errorf("%s, column %s: %w", p.name, name, err)
		}
		if row < end && row < last {
			return fmt.Errorf("%s: the column %s has fewer values than rows", p.name, name)
		}
		row = end
	}
	return nil
}

// int32s goes over a column of integers; nulls: whether it may have them
func (p *femParquet) int32s(name string, nulls bool, each func(row int, v int32, ok bool) error) error {
	if err := p.isType(name, "of 32-bit integers", parquet.Types.Int32); err != nil {
		return err
	}
	return readFemColumn(p, name, 0, int(p.r.NumRows()), func(row int, v int32, ok bool) error {
		if !ok && !nulls {
			return fmt.Errorf("%s, row %d: %s is missing", p.name, row+1, name)
		}
		return each(row, v, ok)
	})
}

// inOrder checks the two columns that say what each row is; rows begins to go over them
func (p *femParquet) inOrder(first, second string, rows func() func() (int, int)) error {
	for i, name := range []string{first, second} {
		if name == "" {
			continue
		}
		next := rows()
		if err := p.int32s(name, false, func(row int, v int32, _ bool) error {
			want, second := next()
			if i == 1 {
				want = second
			}
			if int(v) != want {
				return fmt.Errorf("%s, row %d: %s is %d and must be %d: the rows are not complete, or not in order", p.name, row+1, name, v, want)
			}
			return nil
		}); err != nil {
			return err
		}
	}
	return nil
}

// floats are some rows of a column of results; NaN where it has no value
func (p *femParquet) floats(name string, first, n int) ([]float32, error) {
	if err := p.isFloat(name); err != nil {
		return nil, err
	}
	out := make([]float32, n)
	err := readFemColumn(p, name, first, first+n, func(row int, v float32, ok bool) error {
		if !ok {
			v = float32(math.NaN())
		}
		out[row-first] = v
		return nil
	})
	return out, err
}

// doubles are the values of a whole column; NaN where it has none
func (p *femParquet) doubles(name string) ([]float64, error) {
	if err := p.isType(name, "of 64-bit floats", parquet.Types.Double); err != nil {
		return nil, err
	}
	out := make([]float64, p.r.NumRows())
	return out, readFemColumn(p, name, 0, len(out), func(row int, v float64, ok bool) error {
		if out[row] = v; !ok {
			out[row] = math.NaN()
		}
		return nil
	})
}

func (p *femParquet) strings(name string) ([]string, error) {
	if err := p.isType(name, "of text", parquet.Types.ByteArray); err != nil {
		return nil, err
	}
	out := make([]string, p.r.NumRows())
	return out, readFemColumn(p, name, 0, len(out), func(row int, v parquet.ByteArray, _ bool) error {
		out[row] = string(v) // (a copy: the reader uses its memory again)
		return nil
	})
}
