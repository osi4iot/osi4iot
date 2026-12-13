package utils

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"

	"github.com/apache/arrow/go/v14/arrow"
	"github.com/apache/arrow/go/v14/arrow/array"
	"github.com/apache/arrow/go/v14/arrow/memory"
	"github.com/apache/arrow/go/v14/parquet"
	"github.com/apache/arrow/go/v14/parquet/compress"
	"github.com/apache/arrow/go/v14/parquet/file"
	"github.com/apache/arrow/go/v14/parquet/pqarrow"
)

// The FEM results in Parquet
//
// A set of results is a folder of its own (metadata.json's "path", inside femResParquet), so that a new one does not
// touch the files that somebody is reading:
//
//	metadata.json                        the index of the set: outside the folder, written last
//	<path>/mesh.parquet                  mesh, elem, node_1, node_2, node_3
//	<path>/nodal_results_0000-0011.parquet   step, mesh, node, and a column for each result
//	<path>/elem_results_0000-0011.parquet    step, mesh, elem, point, and a column for each result
//
// step (from 0) is the instant of an animation, the load case or the mode: the k-th of the JSON's modalValues is the
// step k−1. mesh (from 0) is the mesh of the JSON; node, elem and point (the vertex of the triangle) begin at 1, as the
// connectivities. The rows are in the order of step, mesh, node (or elem, point), and every step has the same ones: a
// reader may take the values by their position. A result that a mesh has not, or not in that step, is null.
//
// Both kinds of files have the same ranges of steps. Two sizes are chosen apart:
//   - the file: what is uploaded at once (femFileBytes);
//   - the row group: some consecutive steps, whose values of a result are contiguous in the file. It is what a reader
//     downloads of each result to show one of its steps, and so how far ahead the animation is loaded (femChunkBytes).

const (
	// FemResultsFormat is the version of the files above. The sets of another one are converted again.
	FemResultsFormat = 2

	femFileBytes  = 32 << 20
	femChunkBytes = 3 << 19 // 1.5 MB

	gaussPointsPerElement = 3
)

type ModalValue struct {
	ItemSize int       `json:"itemSize"`
	Array    []float64 `json:"array"`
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

type MeshResult struct {
	Name               string                 `json:"name"`
	ElemConnectivities ElemConnectivities     `json:"elemConnectivities"`
	ResultFields       map[string]ResultField `json:"resultFields"`
	// "loads" or "supports": symbols, which have no results but their displacements
	Symbols string `json:"symbols"`
}

// simulationData is the JSON of the results. Its metadata go whole to metadata.json, also what is not known here.
type simulationData struct {
	Metadata    map[string]json.RawMessage `json:"metadata"`
	MeshResults []MeshResult               `json:"meshResults"`
}

// FemMeshInfo is a mesh in metadata.json, with the results that it has in each kind of file.
type FemMeshInfo struct {
	Name        string   `json:"name"`
	Symbols     string   `json:"symbols,omitempty"`
	NumNodes    int      `json:"numNodes"`
	NumElems    int      `json:"numElems"`
	NodalFields []string `json:"nodalFields"`
	ElemFields  []string `json:"elemFields"`
}

// FemStepRange is a range of steps, both ends included.
type FemStepRange struct {
	First int `json:"first"`
	Last  int `json:"last"`
}

// FemFile is a file of results, by its name in the folder of the set.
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

type FemResultsProcessor struct {
	parquetDir           string
	jsonFileName         string
	jsonFileLastModified string
	fileBytes            int64
	chunkBytes           int64
}

func NewFemResultsProcessor(femResultsDir string, jsonFileName string, jsonFileLastModified string) *FemResultsProcessor {
	return &FemResultsProcessor{
		parquetDir:           femResultsDir,
		jsonFileName:         jsonFileName,
		jsonFileLastModified: jsonFileLastModified,
		fileBytes:            femFileBytes,
		chunkBytes:           femChunkBytes,
	}
}

// FemResultsMetadataMatches reports whether a metadata.json written by
// ProcessJSONFile belongs to this FEM results file (same name and same
// modification date) and has the present format: then its Parquet files
// are up to date.
func FemResultsMetadataMatches(metadataJSON []byte, fileName string, lastModified string) bool {
	var metadata struct {
		Format       int    `json:"format"`
		FileName     string `json:"fileName"`
		LastModified string `json:"date"`
	}
	if err := json.Unmarshal(metadataJSON, &metadata); err != nil {
		return false
	}
	return metadata.Format == FemResultsFormat && metadata.FileName == fileName && metadata.LastModified == lastModified
}

// FemResultsPath is the folder of the set that a metadata.json describes ("" none: an older format).
func FemResultsPath(metadataJSON []byte) string {
	var metadata struct {
		Path string `json:"path"`
	}
	if json.Unmarshal(metadataJSON, &metadata) != nil || strings.ContainsAny(metadata.Path, "/.") {
		return ""
	}
	return metadata.Path
}

// path is the folder of the set: the same for the same JSON
func (fr *FemResultsProcessor) path() string {
	sum := sha256.Sum256([]byte(fmt.Sprintf("%d|%s|%s", FemResultsFormat, fr.jsonFileName, fr.jsonFileLastModified)))
	return "set_" + hex.EncodeToString(sum[:6])
}

// ProcessJSONFile writes the Parquet files of a JSON of results, and their metadata.json.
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
	set := newFemSet(data.MeshResults, fields, deformation)
	if err := writeMeshes(filepath.Join(dir, "mesh.parquet"), data.MeshResults); err != nil {
		return fmt.Errorf("error writing the meshes: %w", err)
	}
	ranges, err := set.write(dir, fr.fileBytes, fr.chunkBytes)
	if err != nil {
		return fmt.Errorf("error writing the results: %w", err)
	}

	set.describeFields(fields)
	if data.Metadata == nil {
		data.Metadata = map[string]json.RawMessage{}
	}
	for key, value := range map[string]any{
		"format":        FemResultsFormat,
		"path":          fr.path(),
		"fileName":      fr.jsonFileName,
		"date":          fr.jsonFileLastModified,
		"resultFields":  fields,
		"numberOfSteps": set.steps,
		"stepAccess":    stepAccess(data.Metadata["animation"], set.steps),
		"meshes":        set.info,
		"ranges":        ranges,
	} {
		raw, err := json.Marshal(value)
		if err != nil {
			return fmt.Errorf("failed to marshal metadata: %w", err)
		}
		data.Metadata[key] = raw
	}
	metadata, err := json.Marshal(data.Metadata)
	if err != nil {
		return fmt.Errorf("failed to marshal metadata: %w", err)
	}
	return os.WriteFile(filepath.Join(fr.parquetDir, "metadata.json"), metadata, 0o644)
}

// stepAccess says how an animation reads the steps: "range" when each frame is a step or lies between two that follow
// one another, and they can be loaded as it goes on; "all" when a frame adds up more of them (the modes of a transient),
// or there is no animation (load cases).
func stepAccess(animation json.RawMessage, steps int) string {
	var a struct {
		Frames [][]float64 `json:"frames"`
	}
	if steps < 2 || json.Unmarshal(animation, &a) != nil || len(a.Frames) == 0 {
		return "all"
	}
	for _, frame := range a.Frames {
		first := -1
		for k, c := range frame {
			if c == 0 {
				continue
			}
			if first < 0 {
				first = k
			}
			if k-first > 1 {
				return "all"
			}
		}
	}
	return "range"
}

// femSet is the results of the JSON, ready to be taken by steps.
type femSet struct {
	meshes []MeshResult
	info   []FemMeshInfo
	steps  int
	nodal  femKind
	elem   femKind
}

// femKind is what goes to one kind of file.
type femKind struct {
	name    string // "nodal" or "elem"
	columns []string
	// of each column and mesh, the values of each step (nil none)
	values map[string][][][]float64
	rows   []int // of each mesh, in a step
	schema *arrow.Schema
	props  *parquet.WriterProperties
}

func newFemSet(meshes []MeshResult, fields []map[string]any, deformation []string) *femSet {
	s := &femSet{meshes: meshes}
	isDeformation := map[string]bool{}
	for _, name := range deformation {
		isDeformation[name] = true
	}
	nodal, elem := map[string][][][]float64{}, map[string][][][]float64{}
	put := func(kind map[string][][][]float64, name string, mesh int, steps [][]float64) {
		if kind[name] == nil {
			kind[name] = make([][][]float64, len(meshes))
		}
		kind[name][mesh] = steps
	}
	for m, mesh := range meshes {
		info := FemMeshInfo{Name: mesh.Name, Symbols: mesh.Symbols, NodalFields: []string{}, ElemFields: []string{},
			NumElems: len(mesh.ElemConnectivities.Array) / 3}
		for _, node := range mesh.ElemConnectivities.Array {
			info.NumNodes = max(info.NumNodes, node)
		}
		for name, field := range mesh.ResultFields {
			if mesh.Symbols != "" && !isDeformation[name] {
				continue
			}
			steps := stepsOf(name, field)
			if len(steps) == 0 {
				continue
			}
			switch field.ResultLocation {
			case "OnNodes":
				put(nodal, name, m, steps)
				info.NodalFields = append(info.NodalFields, name)
				for _, values := range steps {
					info.NumNodes = max(info.NumNodes, len(values))
				}
			case "OnGaussPoints":
				put(elem, name, m, steps)
				info.ElemFields = append(info.ElemFields, name)
			default:
				continue
			}
			s.steps = max(s.steps, len(steps))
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
	s.nodal = newFemKind("nodal", []string{"node"}, nodal, less)
	s.elem = newFemKind("elem", []string{"elem", "point"}, elem, less)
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
	return s
}

// stepsOf are the values of each step of a field, from its modalValues "<name>__1", "<name>__2"…
func stepsOf(name string, field ResultField) [][]float64 {
	var steps [][]float64
	for key, value := range field.ModalValues {
		mode, ok := strings.CutPrefix(key, name+"__")
		k, err := strconv.Atoi(mode)
		// (more than these is no set of results, but a key gone wrong)
		if !ok || err != nil || k < 1 || k > 1_000_000 {
			continue
		}
		for len(steps) < k {
			steps = append(steps, nil)
		}
		steps[k-1] = value.Array
	}
	return steps
}

func newFemKind(name string, ids []string, values map[string][][][]float64, less func(a, b string) bool) femKind {
	k := femKind{name: name, values: values}
	for column := range values {
		k.columns = append(k.columns, column)
	}
	sort.Slice(k.columns, func(i, j int) bool { return less(k.columns[i], k.columns[j]) })

	fields := []arrow.Field{{Name: "step", Type: arrow.PrimitiveTypes.Int32}, {Name: "mesh", Type: arrow.PrimitiveTypes.Int32}}
	options := append(writerOptions(), parquet.WithDictionaryFor("step", true), parquet.WithDictionaryFor("mesh", true))
	for _, id := range ids {
		fields = append(fields, arrow.Field{Name: id, Type: arrow.PrimitiveTypes.Int32})
		if id == "point" {
			options = append(options, parquet.WithDictionaryFor(id, true))
		} else {
			options = append(options, parquet.WithEncodingFor(id, parquet.Encodings.DeltaBinaryPacked)) // 1, 2, 3…
		}
	}
	for _, column := range k.columns {
		fields = append(fields, arrow.Field{Name: column, Type: arrow.PrimitiveTypes.Float32, Nullable: true})
	}
	k.schema = arrow.NewSchema(fields, nil)
	k.props = parquet.NewWriterProperties(options...)
	return k
}

func writerOptions() []parquet.WriterProperty {
	return []parquet.WriterProperty{
		parquet.WithCompression(compress.Codecs.Zstd),
		parquet.WithDictionaryDefault(false),
		parquet.WithDataPageSize(1 << 20),
		parquet.WithMaxRowGroupLength(math.MaxInt64),
	}
}

// record gives the rows of some steps
func (k *femKind) record(steps FemStepRange) arrow.Record {
	b := array.NewRecordBuilder(memory.NewGoAllocator(), k.schema)
	defer b.Release()
	n := 0
	for _, rows := range k.rows {
		n += rows
	}
	b.Reserve(n * (steps.Last - steps.First + 1))
	ids := len(k.schema.Fields()) - len(k.columns)
	for step := steps.First; step <= steps.Last; step++ {
		for mesh, rows := range k.rows {
			for row := 0; row < rows; row++ {
				b.Field(0).(*array.Int32Builder).UnsafeAppend(int32(step))
				b.Field(1).(*array.Int32Builder).UnsafeAppend(int32(mesh))
				if ids == 3 {
					b.Field(2).(*array.Int32Builder).UnsafeAppend(int32(row + 1))
				} else {
					b.Field(2).(*array.Int32Builder).UnsafeAppend(int32(row/gaussPointsPerElement + 1))
					b.Field(3).(*array.Int32Builder).UnsafeAppend(int32(row%gaussPointsPerElement + 1))
				}
			}
			for c, column := range k.columns {
				builder := b.Field(ids + c).(*array.Float32Builder)
				var values []float64
				if of := k.values[column][mesh]; step < len(of) {
					values = of[step]
				}
				for row := 0; row < rows; row++ {
					if row < len(values) {
						builder.UnsafeAppend(float32(values[row]))
					} else {
						builder.UnsafeAppendBoolToBitmap(false)
					}
				}
			}
		}
	}
	return b.NewRecord()
}

func (k *femKind) empty() bool { return len(k.columns) == 0 }

// largestChunk is how much the largest column of a step takes in the file
func (k *femKind) largestChunk(step int) (int64, error) {
	if k.empty() {
		return 0, nil
	}
	var buf bytes.Buffer
	w, err := pqarrow.NewFileWriter(k.schema, &buf, k.props, pqarrow.DefaultWriterProps())
	if err != nil {
		return 0, err
	}
	rec := k.record(FemStepRange{step, step})
	defer rec.Release()
	if err := w.Write(rec); err != nil {
		return 0, err
	}
	if err := w.Close(); err != nil {
		return 0, err
	}
	r, err := file.NewParquetReader(bytes.NewReader(buf.Bytes()))
	if err != nil {
		return 0, err
	}
	defer r.Close()
	largest := int64(0)
	group := r.MetaData().RowGroup(0)
	for c := 0; c < group.NumColumns(); c++ {
		chunk, err := group.ColumnChunk(c)
		if err != nil {
			return 0, err
		}
		largest = max(largest, chunk.TotalCompressedSize())
	}
	return largest, nil
}

// stepsPerGroup is how many steps make the largest column take about chunkBytes in a row group
func (s *femSet) stepsPerGroup(chunkBytes int64) (int, error) {
	largest := int64(1)
	// not the first: there is often nothing yet
	for _, step := range []int{s.steps / 2, s.steps - 1} {
		for _, k := range []*femKind{&s.nodal, &s.elem} {
			chunk, err := k.largestChunk(step)
			if err != nil {
				return 0, err
			}
			largest = max(largest, chunk)
		}
	}
	return int(min(max(chunkBytes/largest, 1), int64(s.steps))), nil
}

// write makes the files of results. Each is closed when another row group would make the larger of the two kinds pass
// fileBytes.
func (s *femSet) write(dir string, fileBytes, chunkBytes int64) ([]FemFileRange, error) {
	ranges := []FemFileRange{}
	if s.steps == 0 {
		return ranges, nil
	}
	perGroup, err := s.stepsPerGroup(chunkBytes)
	if err != nil {
		return nil, err
	}
	nodal, elem := &femFileWriter{kind: &s.nodal, dir: dir}, &femFileWriter{kind: &s.elem, dir: dir}
	defer nodal.abort()
	defer elem.abort()
	var groups []FemStepRange
	finish := func() error {
		steps := FemStepRange{groups[0].First, groups[len(groups)-1].Last}
		r := FemFileRange{FemStepRange: steps, Groups: groups}
		var err error
		if r.Nodal, err = nodal.finish(steps); err != nil {
			return err
		}
		if r.Elem, err = elem.finish(steps); err != nil {
			return err
		}
		ranges, groups = append(ranges, r), nil
		return nil
	}
	for first := 0; first < s.steps; first += perGroup {
		steps := FemStepRange{first, min(first+perGroup, s.steps) - 1}
		if len(groups) > 0 && max(nodal.bytes+nodal.last, elem.bytes+elem.last) > fileBytes {
			if err := finish(); err != nil {
				return nil, err
			}
		}
		for _, w := range []*femFileWriter{nodal, elem} {
			if err := w.write(steps); err != nil {
				return nil, err
			}
		}
		groups = append(groups, steps)
	}
	if err := finish(); err != nil {
		return nil, err
	}
	return ranges, nil
}

// femFileWriter writes the files of a kind, one after another. They take their names, which have their range of steps,
// when they are finished.
type femFileWriter struct {
	kind *femKind
	dir  string
	file *os.File
	w    *pqarrow.FileWriter
	// of the open file, and of its last row group
	bytes, last int64
}

func (f *femFileWriter) tmp() string { return filepath.Join(f.dir, f.kind.name+".tmp") }

func (f *femFileWriter) Write(p []byte) (int, error) {
	n, err := f.file.Write(p)
	f.bytes += int64(n)
	return n, err
}

func (f *femFileWriter) write(steps FemStepRange) error {
	if f.kind.empty() {
		return nil
	}
	if f.w == nil {
		var err error
		if f.file, err = os.Create(f.tmp()); err != nil {
			return err
		}
		f.bytes = 0
		// (only its Write is offered: the file is closed here)
		if f.w, err = pqarrow.NewFileWriter(f.kind.schema, struct{ io.Writer }{f}, f.kind.props, pqarrow.DefaultWriterProps()); err != nil {
			return err
		}
	}
	before := f.bytes
	rec := f.kind.record(steps)
	defer rec.Release()
	if err := f.w.Write(rec); err != nil {
		return err
	}
	f.last = f.bytes - before
	return nil
}

func (f *femFileWriter) finish(steps FemStepRange) (*FemFile, error) {
	if f.w == nil {
		return nil, nil
	}
	if err := f.w.Close(); err != nil {
		return nil, err
	}
	if err := f.file.Close(); err != nil {
		return nil, err
	}
	out := &FemFile{Name: fmt.Sprintf("%s_results_%04d-%04d.parquet", f.kind.name, steps.First, steps.Last), Bytes: f.bytes}
	f.w, f.bytes, f.last = nil, 0, 0
	return out, os.Rename(f.tmp(), filepath.Join(f.dir, out.Name))
}

// abort leaves nothing open when the writing failed
func (f *femFileWriter) abort() {
	if f.file != nil {
		_ = f.file.Close()
		_ = os.Remove(f.tmp())
	}
}

// describeFields adds to each result of the metadata what is needed without reading the files: its smallest and largest
// value in each step (of the meshes that are no symbols), for the colour scale, and the factors that the model was
// computed with, which the fem_results server uses when it is asked without params.
func (s *femSet) describeFields(fields []map[string]any) {
	for _, field := range fields {
		name, _ := field["resultName"].(string)
		low, high := make([]float64, s.steps), make([]float64, s.steps)
		found := false
		for m, mesh := range s.meshes {
			result, ok := mesh.ResultFields[name]
			if !ok || mesh.Symbols != "" {
				continue
			}
			if _, ok := field["defaultModalValues"]; !ok && result.DefaultModalValues != nil {
				field["defaultModalValues"] = result.DefaultModalValues
			}
			for _, kind := range []*femKind{&s.nodal, &s.elem} {
				if kind.values[name] == nil {
					continue
				}
				for step, values := range kind.values[name][m] {
					for i, v := range values {
						if i == 0 && !found {
							low[step], high[step] = v, v
						}
						low[step], high[step] = math.Min(low[step], v), math.Max(high[step], v)
					}
				}
				found = found || len(kind.values[name][m]) > 0
			}
		}
		if found {
			field["stepMin"], field["stepMax"] = low, high
		}
	}
}

// writeMeshes writes the triangles of all the meshes
func writeMeshes(path string, meshes []MeshResult) error {
	schema := arrow.NewSchema([]arrow.Field{
		{Name: "mesh", Type: arrow.PrimitiveTypes.Int32},
		{Name: "elem", Type: arrow.PrimitiveTypes.Int32},
		{Name: "node_1", Type: arrow.PrimitiveTypes.Int32},
		{Name: "node_2", Type: arrow.PrimitiveTypes.Int32},
		{Name: "node_3", Type: arrow.PrimitiveTypes.Int32},
	}, nil)
	b := array.NewRecordBuilder(memory.NewGoAllocator(), schema)
	defer b.Release()
	for m, mesh := range meshes {
		if size := mesh.ElemConnectivities.ItemSize; size != 3 {
			return fmt.Errorf("mesh %d: only triangular elements (itemSize=3) are supported, got %d", m, size)
		}
		nodes := mesh.ElemConnectivities.Array
		for e := 0; e+2 < len(nodes); e += 3 {
			for c, v := range []int{m, e/3 + 1, nodes[e], nodes[e+1], nodes[e+2]} {
				b.Field(c).(*array.Int32Builder).Append(int32(v))
			}
		}
	}
	rec := b.NewRecord()
	defer rec.Release()
	f, err := os.Create(path)
	if err != nil {
		return err
	}
	defer f.Close()
	w, err := pqarrow.NewFileWriter(schema, struct{ io.Writer }{f}, parquet.NewWriterProperties(writerOptions()...), pqarrow.DefaultWriterProps())
	if err != nil {
		return err
	}
	if err := w.Write(rec); err != nil {
		return err
	}
	if err := w.Close(); err != nil {
		return err
	}
	return f.Close()
}
