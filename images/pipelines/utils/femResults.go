package utils

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"maps"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"

	"github.com/apache/arrow/go/v14/arrow"
	"github.com/apache/arrow/go/v14/parquet"
)

// The FEM results in Parquet (docs/formato_resultados_fem.md)
//
// A set of results is a folder of its own (manifest.json's "path", inside femResParquet), so that a new one does not
// touch the files that somebody is reading:
//
//	manifest.json                            the index of the set: outside the folder, written last
//	<path>/mesh.parquet                      mesh, elem, node_1, node_2, node_3 (and local_x, local_y, local_z, edges)
//	<path>/points.parquet                    what only the drawing needs of some points
//	<path>/nodal_states_0001-0017.parquet    mesh, node, and a column for each result and state: Disp_X__1, Disp_X__2…
//	<path>/elem_states_0001-0017.parquet     mesh, elem, point, and the same
//	<path>/nodal_results_0000-0011.parquet   step, mesh, node, and a column for each result
//	<path>/elem_results_0000-0011.parquet    step, mesh, elem, point, and a column for each result
//	<path>/steps.parquet                     step, value, label, the variables (param__p_int) and the extremes of each
//	                                         result: Disp_X__min, Disp_X__max
//	<path>/histories_0000-1999.parquet       history, frame, value, and the coefficient of each state: c__1, c__2…
//
// The states (load cases, vibration modes…) are added up with coefficients, and the steps (of the sequences: instants,
// cases of a nonlinear analysis) are whole fields, taken one by one: fem_content.go says how. A result without a column
// for a state is 0 in it.
//
// mesh and step begin at 0 (mesh: that of the JSON); node, elem, point (the vertex of the triangle) and the states at 1,
// as the connectivities. The rows are in the order of step, mesh, node (or elem, point), and every step has the same
// ones: a reader may take the values by their position. A result that a mesh has not, or not in that step, is null.
//
// The two kinds of files have the same ranges. In those of the steps, two sizes are chosen apart:
//   - the file: what is uploaded at once (femFileBytes);
//   - the row group: some consecutive steps, whose values of a result are contiguous in the file. It is what a reader
//     downloads of each result to show one of its steps, and so how far ahead the animation is loaded (femChunkBytes).

const (
	// FemResultsFormat is the version of the files above. The sets of another one are converted again.
	FemResultsFormat = 3
	// FemResultsType is the "type" of their index, unlike those of other packages.
	FemResultsType = "osi4iot-fem-results"
	// FemManifest is the name of the index.
	FemManifest = "manifest.json"

	femFileBytes  = 50 << 20
	femChunkBytes = 3 << 19 // 1.5 MB
	// of the files of states: the index inside of a file, which every reader downloads, grows with them
	femFileColumns = 2000

	gaussPointsPerElement = 3

	// the instants of a combination that are looked at for its ranges, and how many sums all of them may take
	femRangeFrames = 200
	femRangeSums   = 4_000_000_000
)

type ModalValue struct {
	ItemSize int       `json:"itemSize"`
	Array    []float32 `json:"array"`
}

type ResultField struct {
	NumberOfModes      int                   `json:"numberOfModes"`
	DefaultModalValues []float64             `json:"defaultModalValues"`
	ResultLocation     string                `json:"resultLocation"`
	ModalValues        map[string]ModalValue `json:"modalValues"`
}

type ElemConnectivities struct {
	ItemSize int   `json:"itemSize"`
	Array    []int `json:"array"`
}

// MeshResult is a mesh of the JSON (fem/viewer.go, ViewerMesh, says what each thing is).
type MeshResult struct {
	Name               string                 `json:"name"`
	ElemConnectivities ElemConnectivities     `json:"elemConnectivities"`
	ResultFields       map[string]ResultField `json:"resultFields"`
	// "loads", "supports"…: symbols, which have no results but their displacements; Of: the states that they are drawn
	// with (none: always)
	Symbols   string    `json:"symbols"`
	Of        []string  `json:"of"`
	Labels    []string  `json:"labels"`
	LabelOf   []int     `json:"labelOf"`
	Rings     []int     `json:"rings"`
	LocalX    []float32 `json:"localX"`
	Lifts     []float32 `json:"lifts"`
	AxisShift []float32 `json:"axisShift"`
	// the edges of each triangle that are lines of the mesh, a digit each (0 to 7), which repeat; none: all
	Edges   string       `json:"edges"`
	BarAxes []float32    `json:"barAxes"`
	Diagram *MeshDiagram `json:"diagram"`
}

// MeshDiagram is a strip that draws a force of the bars: each point moves its offset times the scale and the value.
type MeshDiagram struct {
	Field   string    `json:"field"`
	Offsets []float32 `json:"offsets"`
	Scale   float64   `json:"scale"`
	Fixed   bool      `json:"fixed"`
}

// simulationData is the JSON of the results. Its metadata go whole to manifest.json, also what is not known here.
type simulationData struct {
	Metadata    map[string]json.RawMessage `json:"metadata"`
	MeshResults []MeshResult               `json:"meshResults"`
}

// FemMeshInfo is a mesh in manifest.json, with the results that it has in each kind of file.
type FemMeshInfo struct {
	Name        string          `json:"name"`
	Symbols     string          `json:"symbols,omitempty"`
	Of          []string        `json:"of,omitempty"`
	NumNodes    int             `json:"numNodes"`
	NumElems    int             `json:"numElems"`
	NodalFields []string        `json:"nodalFields"`
	ElemFields  []string        `json:"elemFields"`
	Labels      []string        `json:"labels,omitempty"`
	BarAxes     []float32       `json:"barAxes,omitempty"`
	Diagram     *FemMeshDiagram `json:"diagram,omitempty"`
}

// FemMeshDiagram is a strip that draws a force: its offsets are in points.parquet.
type FemMeshDiagram struct {
	Field string  `json:"field"`
	Scale float64 `json:"scale"`
	Fixed bool    `json:"fixed,omitempty"`
}

// FemStepRange is a range of steps (states, rows), both ends included.
type FemStepRange struct {
	First int `json:"first"`
	Last  int `json:"last"`
}

// FemFile is a file of a set, by its name in its folder.
type FemFile struct {
	Name  string `json:"name"`
	Bytes int64  `json:"bytes"`
}

// FemFileRange is the files of a range of steps (nil: no mesh has results of that kind) and its row groups.
type FemFileRange struct {
	FemStepRange
	Nodal  *FemFile       `json:"nodal,omitempty"`
	Elem   *FemFile       `json:"elem,omitempty"`
	Groups []FemStepRange `json:"groups"`
}

// FemStatesFiles is the files of a range of states, by their ids.
type FemStatesFiles struct {
	FemStepRange
	Nodal *FemFile `json:"nodal,omitempty"`
	Elem  *FemFile `json:"elem,omitempty"`
}

// FemRowsFile is a file with a range of rows.
type FemRowsFile struct {
	FemStepRange
	FemFile
}

// FemSetFiles is the files of a set in manifest.json.
type FemSetFiles struct {
	Mesh      *FemFile         `json:"mesh"`
	Points    *FemFile         `json:"points,omitempty"`
	States    []FemStatesFiles `json:"states"`
	StepIndex *FemFile         `json:"stepIndex,omitempty"`
	Steps     []FemFileRange   `json:"steps"`
	Histories []FemRowsFile    `json:"histories"`
}

type FemResultsProcessor struct {
	parquetDir           string
	jsonFileName         string
	jsonFileLastModified string
	fileBytes            int64
	chunkBytes           int64
	fileColumns          int
}

func NewFemResultsProcessor(femResultsDir string, jsonFileName string, jsonFileLastModified string) *FemResultsProcessor {
	return &FemResultsProcessor{
		parquetDir:           femResultsDir,
		jsonFileName:         jsonFileName,
		jsonFileLastModified: jsonFileLastModified,
		fileBytes:            femFileBytes,
		chunkBytes:           femChunkBytes,
		fileColumns:          femFileColumns,
	}
}

// FemResultsManifestMatches reports whether a manifest.json written by
// ProcessJSONFile belongs to this FEM results file (same name and same
// modification date) and has the present format: then its Parquet files
// are up to date.
func FemResultsManifestMatches(manifest []byte, fileName string, lastModified string) bool {
	var m struct {
		Format       int    `json:"format"`
		FileName     string `json:"fileName"`
		LastModified string `json:"date"`
		Source       struct {
			Program string `json:"program"`
			Reader  int    `json:"reader"`
		} `json:"source"`
	}
	if err := json.Unmarshal(manifest, &m); err != nil {
		return false
	}
	if m.Source.Program == "GiD" && strings.HasSuffix(strings.ToLower(fileName), ".zip") && m.Source.Reader != gidReader {
		return false
	}
	return m.Format == FemResultsFormat && m.FileName == fileName && m.LastModified == lastModified
}

// FemResultsPath is the folder of the set that a manifest.json describes ("" none: an older format).
func FemResultsPath(manifest []byte) string {
	var m struct {
		Path string `json:"path"`
	}
	if json.Unmarshal(manifest, &m) != nil || strings.ContainsAny(m.Path, "/.") {
		return ""
	}
	return m.Path
}

// path is the folder of the set: the same for the same JSON
func (fr *FemResultsProcessor) path() string {
	key := fmt.Sprintf("%d|%s|%s", FemResultsFormat, fr.jsonFileName, fr.jsonFileLastModified)
	if strings.HasSuffix(strings.ToLower(fr.jsonFileName), ".zip") { // (the browsers keep the files of a set)
		key += fmt.Sprintf("|%d", gidReader)
	}
	sum := sha256.Sum256([]byte(key))
	return "set_" + hex.EncodeToString(sum[:6])
}

// ProcessJSONFile writes the Parquet files of a JSON of results, and their manifest.json.
func (fr *FemResultsProcessor) ProcessJSONFile(jsonPath string) error {
	jsonData, err := os.ReadFile(jsonPath)
	if err != nil {
		return err
	}
	var data simulationData
	if err := json.Unmarshal(jsonData, &data); err != nil {
		return err
	}
	jsonData = nil
	return fr.process(&data, nil)
}

// process writes the Parquet files of some results, and their manifest.json; warnings are those of who read them.
func (fr *FemResultsProcessor) process(data *simulationData, warnings []string) error {
	if data.Metadata == nil {
		data.Metadata = map[string]json.RawMessage{}
	}

	var fields []map[string]any
	if raw := data.Metadata["resultFields"]; raw != nil {
		if err := json.Unmarshal(raw, &fields); err != nil {
			return fmt.Errorf("the resultFields of the metadata: %w", err)
		}
	}
	var deformation []string
	if raw := data.Metadata["deformationFields"]; raw != nil {
		if err := json.Unmarshal(raw, &deformation); err != nil {
			return fmt.Errorf("the deformationFields of the metadata: %w", err)
		}
	}

	dir := filepath.Join(fr.parquetDir, fr.path())
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	set := newFemSet(data.Metadata, data.MeshResults, fields, deformation)
	set.warnings = append(warnings, set.warnings...)
	var files FemSetFiles
	for _, write := range []struct {
		what string
		do   func() error
	}{
		{"meshes", func() (err error) { files.Mesh, err = writeMeshes(dir, data.MeshResults); return }},
		{"points", func() (err error) { files.Points, err = writePoints(dir, data.MeshResults, set.info); return }},
		{"states", func() (err error) { files.States, err = set.writeStates(dir, fr.fileBytes, fr.fileColumns); return }},
		{"steps", func() (err error) { files.Steps, err = set.writeSteps(dir, fr.fileBytes, fr.chunkBytes); return }},
		{"index of the steps", func() (err error) { files.StepIndex, err = set.writeStepIndex(dir); return }},
		{"histories", func() (err error) {
			files.Histories, err = writeHistories(dir, set.content.Histories, fr.fileBytes)
			return
		}},
	} {
		if err := write.do(); err != nil {
			return fmt.Errorf("error writing the %s: %w", write.what, err)
		}
	}

	return fr.writeManifest(data.Metadata, set, fields, files)
}

// writeManifest writes the index of a set whose files are done. metadata is what else it says.
func (fr *FemResultsProcessor) writeManifest(metadata map[string]json.RawMessage, set *femSet, fields []map[string]any, files FemSetFiles) error {
	files.States, files.Steps, files.Histories = list(files.States), list(files.Steps), list(files.Histories)

	set.describeFields(fields)
	ranges := set.ranges()
	// what is in the files now does not go in the index too, which every reader downloads
	content := set.content
	for i := range content.Histories {
		content.Histories[i].Values, content.Histories[i].Coefficients = nil, nil
	}
	for i := range content.Sequences {
		content.Sequences[i].Values, content.Sequences[i].Labels, content.Sequences[i].Entries, content.Sequences[i].Points = nil, nil, nil, nil
	}
	delete(metadata, "animation")
	if len(content.Parameters) > 0 {
		metadata["parameters"], _ = json.Marshal(content.Parameters)
	}
	for key, value := range map[string]any{
		"type":               FemResultsType,
		"format":             FemResultsFormat,
		"path":               fr.path(),
		"fileName":           fr.jsonFileName,
		"date":               fr.jsonFileLastModified,
		"resultFields":       fields,
		"states":             list(content.States),
		"histories":          list(content.Histories),
		"sequences":          list(content.Sequences),
		"spectra":            list(content.Spectra),
		"combinations":       list(content.Combinations),
		"defaultCombination": content.DefaultCombination,
		"numberOfSteps":      set.steps,
		"meshes":             set.info,
		"ranges":             ranges,
		"files":              files,
		"warnings":           list(set.warnings),
	} {
		raw, err := json.Marshal(value)
		if err != nil {
			return fmt.Errorf("failed to marshal the manifest: %w", err)
		}
		metadata[key] = raw
	}
	manifest, err := json.Marshal(metadata)
	if err != nil {
		return fmt.Errorf("failed to marshal the manifest: %w", err)
	}
	return os.WriteFile(filepath.Join(fr.parquetDir, FemManifest), manifest, 0o644)
}

// list writes an empty list as [], and not null
func list[T any](l []T) []T {
	if l == nil {
		return []T{}
	}
	return l
}

// femSet is the results of the JSON, ready to be written.
type femSet struct {
	meshes   []MeshResult
	info     []FemMeshInfo
	content  FemContent
	warnings []string
	steps    int
	nodal    femKind
	elem     femKind
	// the results that can be shown, with those calculated from others, and how each is combined
	results []FemResult
	// of each result, its smallest and largest value in each step (nil none)
	extremes map[string][]*[2]float64
}

// femKind is what goes to one kind of file.
type femKind struct {
	name    string // "nodal" or "elem"
	columns []string
	// of each column and mesh, the values of each entry "<result>__<k>" of the JSON, from k−1 (nil none)
	values map[string][][][]float32
	rows   []int // of each mesh, in a state or a step
	// the k−1 of each step
	stepEntry []int
	// of each column, the states that have a column in the files
	stateColumns map[string]map[int]bool
	// a set that came in files (femResultsSet.go): its values are read from them, and values is nil
	source *femKindFiles
	schema *arrow.Schema
	props  *parquet.WriterProperties
}

func (k *femKind) entry(name string, mesh, entry int) []float32 {
	if of := k.values[name]; of != nil && entry < len(of[mesh]) {
		return of[mesh][entry]
	}
	return nil
}

func (k *femKind) state(name string, mesh, id int) []float32 {
	if k.source != nil {
		return k.source.state(name, mesh, id)
	}
	return k.entry(name, mesh, id-1)
}

func (k *femKind) step(name string, mesh, step int) []float32 {
	if k.source != nil {
		return k.source.step(name, mesh, step)
	}
	return k.entry(name, mesh, k.stepEntry[step])
}

// has says whether there is such a result, and hasIn whether a mesh has it
func (k *femKind) has(name string) bool {
	if k.source != nil {
		return k.source.fields[name] != nil
	}
	return k.values[name] != nil
}

func (k *femKind) hasIn(name string, mesh int) bool {
	if k.source != nil {
		return k.has(name) && k.source.fields[name][mesh]
	}
	return k.has(name) && len(k.values[name][mesh]) > 0
}

func newFemSet(metadata map[string]json.RawMessage, meshes []MeshResult, fields []map[string]any, deformation []string) *femSet {
	s := &femSet{meshes: meshes}
	isDeformation := map[string]bool{}
	for _, name := range deformation {
		isDeformation[name] = true
	}
	nodal, elem := map[string][][][]float32{}, map[string][][][]float32{}
	put := func(kind map[string][][][]float32, name string, mesh int, entries [][]float32) {
		if kind[name] == nil {
			kind[name] = make([][][]float32, len(meshes))
		}
		kind[name][mesh] = entries
	}
	entries := 0
	for m, mesh := range meshes {
		info := FemMeshInfo{Name: mesh.Name, Symbols: mesh.Symbols, Of: mesh.Of, Labels: mesh.Labels, BarAxes: mesh.BarAxes,
			NodalFields: []string{}, ElemFields: []string{}, NumElems: len(mesh.ElemConnectivities.Array) / 3}
		if d := mesh.Diagram; d != nil {
			info.Diagram = &FemMeshDiagram{d.Field, d.Scale, d.Fixed}
		}
		for _, node := range mesh.ElemConnectivities.Array {
			info.NumNodes = max(info.NumNodes, node)
		}
		for name, field := range mesh.ResultFields {
			if mesh.Symbols != "" && !isDeformation[name] {
				continue
			}
			values := entriesOf(name, field)
			if len(values) == 0 {
				continue
			}
			switch field.ResultLocation {
			case "OnNodes":
				put(nodal, name, m, values)
				info.NodalFields = append(info.NodalFields, name)
				for _, v := range values {
					info.NumNodes = max(info.NumNodes, len(v))
				}
			case "OnGaussPoints":
				put(elem, name, m, values)
				info.ElemFields = append(info.ElemFields, name)
			default:
				continue
			}
			entries = max(entries, len(values))
		}
		s.info = append(s.info, info)
	}

	// The components of the displacements first and together, as they are always read together: one request. Then the
	// results in the order of the metadata, and those that it does not name.
	order := map[string]int{}
	rank := func(name string) {
		if _, ok := order[name]; !ok {
			order[name] = len(order)
		}
	}
	for _, name := range deformation {
		rank(name)
	}
	for _, field := range fields {
		if name, ok := field["resultName"].(string); ok {
			rank(name)
		}
	}
	less := func(a, b string) bool {
		i, inA := order[a]
		j, inB := order[b]
		if inA && inB {
			return i < j
		}
		if inA != inB {
			return inA
		}
		return a < b
	}
	for m := range s.info {
		for _, names := range [][]string{s.info[m].NodalFields, s.info[m].ElemFields} {
			sort.Slice(names, func(i, j int) bool { return less(names[i], names[j]) })
		}
	}
	defaults, differ := defaultCoefficients(meshes, deformation)
	if differ {
		s.warnings = append(s.warnings, "defaultModalValues is not the same in every result: that of the displacements is taken for all of them")
	}
	content, stepEntry, warning := readFemContent(metadata, entries, defaults)
	if warning != "" {
		s.warnings = append(s.warnings, warning)
	}
	s.content, s.steps = content, len(stepEntry)
	s.nodal = s.newKind("nodal", nodal, stepEntry, less)
	s.elem = s.newKind("elem", elem, stepEntry, less)
	for _, info := range s.info {
		nodes, points := 0, 0
		if len(info.NodalFields) > 0 {
			nodes = info.NumNodes
		}
		if len(info.ElemFields) > 0 {
			points = info.NumElems * gaussPointsPerElement
		}
		s.nodal.rows = append(s.nodal.rows, nodes)
		s.elem.rows = append(s.elem.rows, points)
	}
	s.readResults(fields)
	s.findExtremes()
	return s
}

// entriesOf are the values of each "<name>__1", "<name>__2"… of a field
func entriesOf(name string, field ResultField) [][]float32 {
	var entries [][]float32
	for key, value := range field.ModalValues {
		number, ok := strings.CutPrefix(key, name+"__")
		k, err := strconv.Atoi(number)
		// (more than these is no set of results, but a key gone wrong)
		if !ok || err != nil || k < 1 || k > 1_000_000 {
			continue
		}
		for len(entries) < k {
			entries = append(entries, nil)
		}
		entries[k-1] = value.Array
	}
	return entries
}

// defaultCoefficients are those that the results are shown with at first: of the first displacement, or else of any
// result; and whether another result has others.
func defaultCoefficients(meshes []MeshResult, deformation []string) (coefs []float64, differ bool) {
	for _, mesh := range meshes {
		for _, name := range deformation {
			if f, ok := mesh.ResultFields[name]; ok && coefs == nil {
				coefs = f.DefaultModalValues
			}
		}
	}
	for _, mesh := range meshes {
		names := make([]string, 0, len(mesh.ResultFields))
		for name := range mesh.ResultFields {
			names = append(names, name)
		}
		sort.Strings(names)
		for _, name := range names {
			other := mesh.ResultFields[name].DefaultModalValues
			if coefs == nil {
				coefs = other
			}
			differ = differ || other != nil && fmt.Sprint(other) != fmt.Sprint(coefs)
		}
	}
	return coefs, differ
}

func (s *femSet) newKind(name string, values map[string][][][]float32, stepEntry []int, less func(a, b string) bool) femKind {
	k := femKind{name: name, values: values, stepEntry: stepEntry, stateColumns: map[string]map[int]bool{}}
	for column := range values {
		k.columns = append(k.columns, column)
	}
	sort.Slice(k.columns, func(i, j int) bool { return less(k.columns[i], k.columns[j]) })
	for _, column := range k.columns {
		has := map[int]bool{}
		for _, state := range s.content.States {
			for mesh := range s.meshes {
				for _, v := range k.state(column, mesh, state.ID) {
					if v != 0 {
						has[state.ID] = true
						break
					}
				}
			}
		}
		if len(has) == 0 && len(s.content.States) > 0 { // it is 0 in all of them: a column says that there is such a result
			has[s.content.States[0].ID] = true
		}
		k.stateColumns[column] = has
	}
	fields := append([]arrow.Field{int32Column("step"), int32Column("mesh")}, k.idFields()...)
	for _, column := range k.columns {
		fields = append(fields, float32Column(column))
	}
	k.schema = arrow.NewSchema(fields, nil)
	k.props = parquet.NewWriterProperties(append(append(writerOptions(), parquet.WithDictionaryFor("step", true)), k.idOptions()...)...)
	return k
}

// the results whose values do not add up, when the JSON does not say it
var femNonlinearName = regexp.MustCompile(`(?i)mises`)

// readResults finds the results that can be shown and how each is combined.
func (s *femSet) readResults(fields []map[string]any) {
	for _, field := range fields {
		name, _ := field["resultName"].(string)
		r := FemResult{Name: name}
		if raw, ok := field["derived"]; ok {
			b, _ := json.Marshal(raw)
			d := &FemDerived{}
			problem := ""
			if err := json.Unmarshal(b, d); err != nil || femRules[d.Rule] == nil {
				problem = "its rule is not known"
			}
			for component, of := range d.Of {
				if !s.nodal.has(of) && !s.elem.has(of) {
					problem = fmt.Sprintf("there is no result %q, its component %s", of, component)
				}
			}
			if problem == "" && s.derivedKind(d) == nil {
				problem = "its components are not all on the nodes, or all on the elements"
			}
			if problem != "" {
				s.warnings = append(s.warnings, fmt.Sprintf("the derived result %q is left out: %s", name, problem))
				delete(field, "derived")
				continue
			}
			r.Derived = d
		} else if !s.nodal.has(name) && !s.elem.has(name) {
			continue
		} else if linear, ok := field["linear"].(bool); ok {
			r.Nonlinear = !linear
		} else if femNonlinearName.MatchString(name) {
			r.Nonlinear = true
			if len(s.content.States) > 1 {
				s.warnings = append(s.warnings, fmt.Sprintf("the values of %s do not add up: it can only be shown for one state alone", name))
			}
		}
		s.results = append(s.results, r)
	}
}

// derivedKind is where the components of a derived result are: nil when not all of them are in the same place
func (s *femSet) derivedKind(d *FemDerived) *femKind {
	for _, k := range []*femKind{&s.nodal, &s.elem} {
		all := len(d.Of) > 0
		for _, of := range d.Of {
			all = all && k.has(of)
		}
		if all {
			return k
		}
	}
	return nil
}

// places are the meshes with values of a result, without the symbols, and the kind of file that has them
func (s *femSet) places(r FemResult, use func(v femMeshValues)) {
	names := []string{r.Name}
	if r.Derived != nil {
		names = nil
		for _, of := range r.Derived.Of {
			names = append(names, of)
		}
	}
	for _, k := range []*femKind{&s.nodal, &s.elem} {
		if r.Derived != nil && k != s.derivedKind(r.Derived) {
			continue
		}
		for m, mesh := range s.meshes {
			has := mesh.Symbols == ""
			for _, name := range names {
				has = has && k.hasIn(name, m)
			}
			if has {
				use(femMeshValues{k, m})
			}
		}
	}
}

// femMeshValues gives the values of a mesh (FemValues)
type femMeshValues struct {
	kind *femKind
	mesh int
}

func (v femMeshValues) State(result string, id int) ([]float32, error) {
	return v.kind.state(result, v.mesh, id), nil
}

func (v femMeshValues) Step(result string, step int) ([]float32, error) {
	return v.kind.step(result, v.mesh, step), nil
}

func (v femMeshValues) rows() int { return v.kind.rows[v.mesh] }

// mixRange is the smallest and the largest value of a result for a mix; nil when it has none
func (s *femSet) mixRange(r FemResult, mix *FemMix) *[2]float64 {
	var out *[2]float64
	s.places(r, func(v femMeshValues) {
		values, err := mix.Evaluate(r, v.rows(), v)
		if err != nil {
			return
		}
		out = widen(out, values)
	})
	return out
}

func widen(r *[2]float64, values []float64) *[2]float64 {
	low, high, ok := FemRange(values)
	switch {
	case !ok:
		return r
	case r == nil:
		return &[2]float64{low, high}
	}
	return &[2]float64{math.Min(r[0], low), math.Max(r[1], high)}
}

// findExtremes looks for the smallest and the largest value of each result in each step
func (s *femSet) findExtremes() {
	s.extremes = map[string][]*[2]float64{}
	for _, r := range s.results {
		s.extremes[r.Name] = make([]*[2]float64, s.steps)
		for step := range s.steps {
			s.extremes[r.Name][step] = s.mixRange(r, s.content.StepMix(step))
		}
	}
}

// ranges are the smallest and the largest value of each result in each combination, for the colour scale: those of the
// states do not give them. With a history, in some of its instants. They are left out when they would take too long.
func (s *femSet) ranges() map[string]map[string]*[2]float64 {
	out := map[string]map[string]*[2]float64{}
	left := float64(femRangeSums)
	for _, b := range s.content.Combinations {
		mixes := s.mixesOf(b)
		if len(mixes) == 0 {
			continue
		}
		of := map[string]*[2]float64{}
		for _, r := range s.results {
			if len(b.Factors) == 1 && len(mixes[0].States) == 0 && len(mixes[0].Steps) == 1 && mixes[0].Spectrum == nil && s.sequenceRange(b, r, of) {
				continue
			}
			sums := 0.0
			s.places(r, func(v femMeshValues) {
				for _, mix := range mixes {
					sums += float64(v.rows() * (len(mix.States) + len(mix.Steps)))
					if q := mix.Spectrum; q != nil {
						sums += float64(v.rows() * len(q.Weights) * len(q.States) * len(q.States) / 2)
					}
				}
			})
			if sums > left {
				continue
			}
			left -= sums
			if len(mixes) > 1 && s.tooLarge(r, mixes) {
				continue
			}
			var found *[2]float64
			for _, mix := range mixes {
				if e := s.mixRange(r, mix); e != nil {
					found = widen(found, e[:])
				}
			}
			if found != nil {
				of[r.Name] = found
			}
		}
		out[b.Name] = of
	}
	return out
}

// tooLarge says whether the states of some mixes do not fit in memory, in a set that is in files: each mix would read
// them again
func (s *femSet) tooLarge(r FemResult, mixes []*FemMix) bool {
	ids := map[int]bool{}
	for _, mix := range mixes {
		for id := range mix.States {
			ids[id] = true
		}
		if mix.Spectrum != nil {
			for _, id := range mix.Spectrum.States {
				ids[id] = true
			}
		}
	}
	bytes := 0
	for _, k := range []*femKind{&s.nodal, &s.elem} {
		components := []string{r.Name}
		if r.Derived != nil {
			components = nil
			for _, of := range r.Derived.Of {
				components = append(components, of)
			}
		}
		for _, name := range components {
			if k.source != nil && k.has(name) {
				bytes += 4 * k.totalRows() * len(ids)
			}
		}
	}
	return bytes > femColumnsCache
}

// sequenceRange takes the range of a sequence alone from the extremes of its steps
func (s *femSet) sequenceRange(b FemCombination, r FemResult, of map[string]*[2]float64) bool {
	for _, q := range s.content.Sequences {
		if b.Factors[q.Name] != 1 {
			continue
		}
		var found *[2]float64
		for _, e := range s.extremes[r.Name][q.First : q.Last+1] {
			if e != nil {
				found = widen(found, e[:])
			}
		}
		if found != nil {
			of[r.Name] = found
		}
		return true
	}
	return false
}

// mixesOf are the mixes of a combination in some of its instants: one, when nothing moves in it
func (s *femSet) mixesOf(b FemCombination) []*FemMix {
	timed, err := s.content.Timed(b.Factors)
	if err != nil {
		return nil
	}
	data := femGivenAxes{&s.content}
	var ats []*FemAt
	switch {
	case len(timed) == 0 && len(s.movedValues(b)) > 0:
		// what moves with the variables, crossed
		var out []*FemMix
		for _, given := range s.movedValues(b) {
			if mix, err := s.content.Mix(b, nil, given, data); err == nil {
				out = append(out, mix.Sides()...)
			}
		}
		return out
	case len(timed) == 0:
		ats = []*FemAt{nil}
	case len(timed) == 1:
		n := timed[0].Frames()
		for i := range min(n, femRangeFrames) {
			ats = append(ats, &FemAt{Frame: math.Round(float64(i) * float64(n-1) / float64(max(1, min(n, femRangeFrames)-1)))})
		}
	default:
		first, last := math.Inf(1), math.Inf(-1)
		for _, t := range timed {
			if values, _ := data.AxisValues(t); len(values) > 0 {
				first, last = math.Min(first, values[0]), math.Max(last, values[len(values)-1])
			}
		}
		for i := range femRangeFrames {
			ats = append(ats, &FemAt{Value: first + (last-first)*float64(i)/(femRangeFrames-1), ByValue: true})
		}
	}
	var out []*FemMix
	for _, at := range ats {
		if mix, err := s.content.Mix(b, at, nil, data); err == nil {
			out = append(out, mix.Sides()...)
		}
	}
	return out
}

// movedValues are values of the variables that the histories of a combination move with: those of the histories,
// crossed, or some of them when they would be more than femRangeFrames.
func (s *femSet) movedValues(b FemCombination) []map[string]float64 {
	parametric, err := s.content.Parametric(b.Factors)
	if err != nil {
		return nil
	}
	values := map[string][]float64{}
	for _, t := range parametric {
		if t.History != nil {
			values[t.History.Parameter] = append(values[t.History.Parameter], t.History.Values...)
		}
	}
	if len(values) == 0 {
		return nil
	}
	most := max(2, int(math.Pow(femRangeFrames, 1/float64(len(values)))+1e-9))
	out := []map[string]float64{{}}
	for _, p := range s.content.Parameters {
		of := values[p.Name]
		if of == nil {
			continue
		}
		sort.Float64s(of)
		of = slices.Compact(of)
		var next []map[string]float64
		n := min(len(of), most)
		for _, given := range out {
			for i := range n {
				with := maps.Clone(given)
				with[p.Name] = of[i*(len(of)-1)/max(1, n-1)]
				next = append(next, with)
			}
		}
		if len(next) > 2*femRangeFrames { // (many variables: the others by default)
			break
		}
		out = next
	}
	return out
}

// femGivenAxes are the axes and the histories as the JSON gives them (FemAxisData)
type femGivenAxes struct{ content *FemContent }

func (a femGivenAxes) Points(s *FemSequence) ([][]float64, error) {
	out := make([][]float64, len(s.Points))
	for i, p := range s.Points {
		out[i] = a.content.point(nil, p)
	}
	return out, nil
}

func (femGivenAxes) AxisValues(t FemTimed) ([]float64, error) {
	if t.History != nil {
		return t.History.Values, nil
	}
	return t.Sequence.Values, nil
}

func (femGivenAxes) HistoryFrame(h *FemHistory, frame int) (map[int]float64, error) {
	coefs := map[int]float64{}
	for i, id := range h.States {
		coefs[id] = h.Coefficients[frame][i]
	}
	return coefs, nil
}

// describeFields adds to each result of the manifest where it is, whether its values add up, and the states that have a
// column of it, when not all do.
func (s *femSet) describeFields(fields []map[string]any) {
	for _, field := range fields {
		name, _ := field["resultName"].(string)
		for _, r := range s.results {
			if r.Name != name {
				continue
			}
			s.places(r, func(v femMeshValues) {
				field["location"] = map[string]string{"nodal": "nodes", "elem": "elements"}[v.kind.name]
				if has := v.kind.stateColumns[name]; has != nil && len(has) < len(s.content.States) {
					states := make([]int, 0, len(has))
					for id := range has {
						states = append(states, id)
					}
					sort.Ints(states)
					field["states"] = states
				}
			})
			if r.Nonlinear {
				field["linear"] = false
			}
		}
	}
}

// readFemContent finds what each "<result>__<k>" of a JSON is: as its metadata say or, when they do not, from its
// animation. stepEntry is the k−1 of each step. What is said and cannot be used is left out whole, with a warning.
func readFemContent(metadata map[string]json.RawMessage, entries int, defaults []float64) (content FemContent, stepEntry []int, warning string) {
	given := false
	for _, key := range []string{"states", "histories", "sequences", "spectra", "combinations"} {
		given = given || metadata[key] != nil && string(metadata[key]) != "null"
	}
	if given {
		c, steps, err := declaredContent(metadata, entries)
		if err == nil {
			var missing []string
			if missing, err = c.checkPoints(); err == nil {
				c.setDefault(defaults, steps)
				return *c, steps, strings.Join(missing, "; ")
			}
		}
		warning = "the states, sequences and combinations of the file are not used: " + err.Error()
	}
	c, steps := inferredContent(metadata["animation"], entries)
	c.setDefault(defaults, steps)
	if len(c.States) > FemMaxStates {
		warning = strings.TrimPrefix(fmt.Sprintf("%s; only the first %d states of %d are used", warning, FemMaxStates, len(c.States)), "; ")
		c.States = c.States[:FemMaxStates]
		c.Histories, c.Combinations, c.DefaultCombination = nil, nil, c.States[0].Name
	}
	return *c, steps, warning
}

func declaredContent(metadata map[string]json.RawMessage, entries int) (*FemContent, []int, error) {
	c := &FemContent{}
	for key, into := range map[string]any{"parameters": &c.Parameters, "states": &c.States, "histories": &c.Histories, "sequences": &c.Sequences,
		"spectra": &c.Spectra, "combinations": &c.Combinations, "defaultCombination": &c.DefaultCombination} {
		if raw := metadata[key]; raw != nil {
			if err := json.Unmarshal(raw, into); err != nil {
				return nil, nil, fmt.Errorf("%s: %w", key, err)
			}
		}
	}
	used := make([]bool, entries)
	use := func(what string, k int) error {
		if k < 1 || k > entries {
			return fmt.Errorf("%s: the results have no __%d", what, k)
		}
		if used[k-1] {
			return fmt.Errorf("%s: __%d is used twice", what, k)
		}
		used[k-1] = true
		return nil
	}
	sort.SliceStable(c.States, func(i, j int) bool { return c.States[i].ID < c.States[j].ID })
	for _, s := range c.States {
		if err := use("state "+s.Name, s.ID); err != nil {
			return nil, nil, err
		}
	}
	var stepEntry []int
	for i := range c.Sequences {
		s := &c.Sequences[i]
		if len(s.Entries) != 2 || s.Entries[1] < s.Entries[0] {
			return nil, nil, fmt.Errorf("sequence %s: entries must be its first and last k", s.Name)
		}
		s.First = len(stepEntry)
		for k := s.Entries[0]; k <= s.Entries[1]; k++ {
			if err := use("sequence "+s.Name, k); err != nil {
				return nil, nil, err
			}
			stepEntry = append(stepEntry, k-1)
		}
		s.Last = len(stepEntry) - 1
		n := s.Last - s.First + 1
		if s.Axis == "envelope" && n == 2 && len(s.Labels) == 0 {
			s.Labels = []string{"min", "max"}
		}
		if s.Axis == "parameters" {
			if len(s.Points) != n {
				return nil, nil, fmt.Errorf("sequence %s: it has %d steps and %d points: one for each step", s.Name, n, len(s.Points))
			}
		} else if isCase := s.Axis == "case" || s.Axis == "envelope"; isCase && len(s.Labels) != n || !isCase && len(s.Values) != n {
			return nil, nil, fmt.Errorf("sequence %s: it has %d steps, and not as many values (or labels, for an axis \"case\")", s.Name, n)
		}
	}
	for k, is := range used {
		if !is {
			return nil, nil, fmt.Errorf("nothing says what __%d is: a state or a step of a sequence", k+1)
		}
	}
	row := 0
	for i := range c.Histories {
		h := &c.Histories[i]
		h.Frames, h.FirstRow = len(h.Values), row
		row += h.Frames
		if h.Parameter != "" {
			if h.Axis == "" {
				h.Axis = "parameter"
			}
			if err := h.checkAxis(); err != nil {
				return nil, nil, err
			}
			if len(h.Coefficients) == 0 && len(h.States) == h.Frames { // a state for each value, alone in it
				for i := range h.States {
					q := make([]float64, len(h.States))
					q[i] = 1
					h.Coefficients = append(h.Coefficients, q)
				}
			}
		}
		if len(h.Coefficients) != h.Frames {
			return nil, nil, fmt.Errorf("history %s: it has %d values and %d rows of coefficients", h.Name, h.Frames, len(h.Coefficients))
		}
		for _, q := range h.Coefficients {
			if len(q) != len(h.States) {
				return nil, nil, fmt.Errorf("history %s: each row of coefficients must have those of its %d states", h.Name, len(h.States))
			}
		}
	}
	if err := c.Check(); err != nil {
		return nil, nil, err
	}
	for i := range c.Sequences {
		if s := &c.Sequences[i]; s.Axis == "parameters" {
			for _, p := range s.Points {
				if err := c.checkGiven(p); err != nil {
					return nil, nil, fmt.Errorf("sequence %s: %w", s.Name, err)
				}
			}
		}
	}
	return c, stepEntry, nil
}

// checkAxis: the values of a variable go forwards
func (h *FemHistory) checkAxis() error {
	for i, v := range h.Values {
		if math.IsNaN(v) || i > 0 && !(v > h.Values[i-1]) {
			return fmt.Errorf("history %s: the values of %s must go from the least to the greatest", h.Name, h.Parameter)
		}
	}
	return nil
}

// checkPoints compares the points of the steps with the families: some may be missing, those that did not converge
func (c *FemContent) checkPoints() (warnings []string, err error) {
	for i := range c.Sequences {
		s := &c.Sequences[i]
		if s.Axis != "parameters" {
			continue
		}
		points, _ := femGivenAxes{c}.Points(s)
		missing, err := c.CheckPoints(s, points)
		if err != nil {
			return nil, err
		}
		if n := len(missing); n > 0 {
			if n > 5 {
				missing = append(missing[:5], fmt.Sprintf("and %d more", n-5))
			}
			warnings = append(warnings, fmt.Sprintf("the sequence %s has no results of some points of its families: %s", s.Name, strings.Join(missing, "; ")))
		}
	}
	return warnings, nil
}

// inferredContent is the content of a file that does not say it: a sequence, when each frame of its animation is one of
// its entries (a direct transient, a path); else states, and the animation a history of them (a mode that vibrates, a
// modal transient).
func inferredContent(animation json.RawMessage, entries int) (*FemContent, []int) {
	var a struct {
		Kind      string      `json:"kind"`
		Times     []float64   `json:"times"`
		Frames    [][]float64 `json:"frames"`
		Loads     []float64   `json:"loads"`
		Duration  float64     `json:"duration"`
		Loop      *bool       `json:"loop"`
		Mode      int         `json:"mode"`
		Frequency float64     `json:"frequency"`
		Factor    float64     `json:"factor"`
	}
	valid := json.Unmarshal(animation, &a) == nil && len(a.Frames) > 1 && len(a.Frames) == len(a.Times)
	each := valid && len(a.Frames) == entries && a.Kind != "mode"
	for i, frame := range a.Frames {
		valid = valid && len(frame) == entries
		for k, q := range frame {
			each = each && (q == 1 && k == i || q == 0 && k != i)
		}
	}
	loop := a.Loop == nil || *a.Loop
	c := &FemContent{}
	if valid && each {
		s := FemSequence{Name: "animation", Axis: "time", Units: "s", Last: entries - 1, Values: a.Times, Duration: a.Duration, Loop: loop}
		if len(a.Loads) == entries {
			s.Axis, s.Units, s.Values = "loadFactor", "", a.Loads
		}
		c.Sequences = []FemSequence{s}
		stepEntry := make([]int, entries)
		for k := range stepEntry {
			stepEntry[k] = k
		}
		return c, stepEntry
	}
	for k := 1; k <= entries; k++ {
		s := FemState{ID: k, Name: fmt.Sprintf("state_%d", k)}
		if valid && a.Kind == "mode" {
			s.Name, s.Kind = fmt.Sprintf("mode_%d", k), "vibration"
			if a.Factor != 0 {
				s.Kind = "buckling"
			}
			if k == a.Mode {
				s.Frequency, s.Factor = a.Frequency, a.Factor
			}
		}
		c.States = append(c.States, s)
	}
	if valid {
		h := FemHistory{Name: "animation", Axis: "time", Units: "s", Frames: len(a.Times), Duration: a.Duration, Loop: loop, Values: a.Times}
		h.Coefficients = make([][]float64, len(a.Frames))
		for k := range entries { // only the states that move
			moves := false
			for _, frame := range a.Frames {
				moves = moves || frame[k] != 0
			}
			if moves {
				h.States = append(h.States, k+1)
				for i, frame := range a.Frames {
					h.Coefficients[i] = append(h.Coefficients[i], frame[k])
				}
			}
		}
		if len(h.States) > 0 {
			c.Histories = []FemHistory{h}
		}
	}
	return c, nil
}

// setDefault chooses the combination that is shown at first, when the file does not: its first one or, when it has
// none, "default", of its defaultModalValues.
func (c *FemContent) setDefault(defaults []float64, stepEntry []int) {
	if c.DefaultCombination != "" {
		return
	}
	if len(c.Combinations) > 0 {
		c.DefaultCombination = c.Combinations[0].Name
		return
	}
	b := FemCombination{Name: "default", Factors: map[string]float64{}}
	for _, s := range c.States {
		if s.ID <= len(defaults) && defaults[s.ID-1] != 0 {
			b.Factors[s.Name] = defaults[s.ID-1]
		}
	}
	if len(b.Factors) == 0 && len(c.States) > 0 && len(c.Sequences) == 0 {
		b.Factors[c.States[0].Name] = 1
	}
	if len(b.Factors) == 0 && len(c.Sequences) > 0 {
		q := c.Sequences[0]
		b.Factors[q.Name] = 1
		for step := q.First; step < q.Last; step++ { // (the last is the one shown when it says nothing)
			if k := stepEntry[step]; k < len(defaults) && defaults[k] == 1 {
				frame := step - q.First
				b.Frame = &frame
				break
			}
		}
	}
	if len(b.Factors) == 0 {
		return
	}
	for _, name := range c.names() {
		if name == b.Name { // a state called so
			b.Name = "default_combination"
		}
	}
	c.Combinations, c.DefaultCombination = []FemCombination{b}, b.Name
}

func (c *FemContent) names() []string {
	var out []string
	for _, s := range c.States {
		out = append(out, s.Name)
	}
	for _, h := range c.Histories {
		out = append(out, h.Name)
	}
	for _, s := range c.Sequences {
		out = append(out, s.Name)
	}
	for _, p := range c.Parameters {
		out = append(out, p.Name)
	}
	for _, s := range c.Spectra {
		out = append(out, s.Name)
	}
	return out
}
