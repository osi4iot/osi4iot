package utils

import (
	"bytes"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/apache/arrow/go/v14/arrow"
	"github.com/apache/arrow/go/v14/arrow/array"
	"github.com/apache/arrow/go/v14/arrow/memory"
	"github.com/apache/arrow/go/v14/parquet"
	"github.com/apache/arrow/go/v14/parquet/compress"
	"github.com/apache/arrow/go/v14/parquet/file"
	"github.com/apache/arrow/go/v14/parquet/pqarrow"
)

// The Parquet files of a set of FEM results (femResults.go says what each one is).

func writerOptions() []parquet.WriterProperty {
	return []parquet.WriterProperty{
		parquet.WithCompression(compress.Codecs.Zstd),
		parquet.WithDictionaryDefault(false),
		parquet.WithDataPageSize(1 << 20),
		parquet.WithMaxRowGroupLength(math.MaxInt64),
	}
}

func int32Column(name string) arrow.Field {
	return arrow.Field{Name: name, Type: arrow.PrimitiveTypes.Int32}
}

func float32Column(name string) arrow.Field {
	return arrow.Field{Name: name, Type: arrow.PrimitiveTypes.Float32, Nullable: true}
}

// writeParquet writes a file of one row group, whose rows fill puts in the builder of each column.
func writeParquet(dir, name string, fields []arrow.Field, options []parquet.WriterProperty, fill func(column func(i int) array.Builder)) (*FemFile, error) {
	schema := arrow.NewSchema(fields, nil)
	b := array.NewRecordBuilder(memory.NewGoAllocator(), schema)
	defer b.Release()
	fill(b.Field)
	rec := b.NewRecord()
	defer rec.Release()
	path := filepath.Join(dir, name)
	f, err := os.Create(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	w, err := pqarrow.NewFileWriter(schema, struct{ io.Writer }{f}, parquet.NewWriterProperties(append(writerOptions(), options...)...), pqarrow.DefaultWriterProps())
	if err != nil {
		return nil, err
	}
	if err := w.Write(rec); err != nil {
		return nil, err
	}
	if err := w.Close(); err != nil {
		return nil, err
	}
	if err := f.Close(); err != nil {
		return nil, err
	}
	info, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	return &FemFile{Name: name, Bytes: info.Size()}, nil
}

// writeMeshes writes the triangles of all the meshes, with the local x of the shells.
func writeMeshes(dir string, meshes []MeshResult) (*FemFile, error) {
	fields := []arrow.Field{int32Column("mesh"), int32Column("elem"), int32Column("node_1"), int32Column("node_2"), int32Column("node_3")}
	axes, edges := false, false
	for m, mesh := range meshes {
		if size := mesh.ElemConnectivities.ItemSize; size != 3 {
			return nil, fmt.Errorf("mesh %d: only triangular elements (itemSize=3) are supported, got %d", m, size)
		}
		axes = axes || len(mesh.LocalX) > 0
		edges = edges || mesh.Edges != ""
		if i := strings.IndexFunc(mesh.Edges, func(c rune) bool { return c < '0' || c > '7' }); i >= 0 {
			return nil, fmt.Errorf("mesh %d: edges must be digits from 0 to 7", m)
		}
	}
	if axes {
		fields = append(fields, float32Column("local_x"), float32Column("local_y"), float32Column("local_z"))
	}
	edgesAt := len(fields)
	if edges {
		fields = append(fields, int32Column("edges"))
	}
	return writeParquet(dir, "mesh.parquet", fields, nil, func(column func(int) array.Builder) {
		for m, mesh := range meshes {
			nodes := mesh.ElemConnectivities.Array
			for e := 0; e+2 < len(nodes); e += 3 {
				for c, v := range []int{m, e/3 + 1, nodes[e], nodes[e+1], nodes[e+2]} {
					column(c).(*array.Int32Builder).Append(int32(v))
				}
				if axes {
					appendVector(column, 5, mesh.LocalX, e)
				}
				if edges {
					v := int32(7)
					if n := len(mesh.Edges); n > 0 {
						v = int32(mesh.Edges[e/3%n] - '0')
					}
					column(edgesAt).(*array.Int32Builder).Append(v)
				}
			}
		}
	})
}

// appendVector puts the three values from i in three columns, or nulls.
func appendVector(column func(int) array.Builder, first int, values []float32, i int) {
	for c := range 3 {
		if b := column(first + c).(*array.Float32Builder); i+2 < len(values) {
			b.Append(values[i+c])
		} else {
			b.AppendNull()
		}
	}
}

// writePoints writes what the viewer needs of some points to draw them; nil when there is nothing.
func writePoints(dir string, meshes []MeshResult, info []FemMeshInfo) (*FemFile, error) {
	var rings, labels, lifts, shifts, offsets bool
	for _, m := range meshes {
		rings, labels, lifts = rings || len(m.Rings) > 0, labels || len(m.LabelOf) > 0, lifts || len(m.Lifts) > 0
		shifts, offsets = shifts || len(m.AxisShift) > 0, offsets || m.Diagram != nil
	}
	if !rings && !labels && !lifts && !shifts && !offsets {
		return nil, nil
	}
	fields := []arrow.Field{int32Column("mesh"), int32Column("node")}
	at := map[string]int{}
	add := func(has bool, name string, vector bool) {
		if !has {
			return
		}
		at[name] = len(fields)
		if !vector {
			fields = append(fields, arrow.Field{Name: name, Type: arrow.PrimitiveTypes.Int32, Nullable: true})
			return
		}
		fields = append(fields, float32Column(name+"_x"), float32Column(name+"_y"), float32Column(name+"_z"))
	}
	add(rings, "ring", false)
	add(labels, "label", false)
	add(lifts, "lift", true)
	add(shifts, "axis_shift", true)
	add(offsets, "offset", true)
	return writeParquet(dir, "points.parquet", fields, nil, func(column func(int) array.Builder) {
		integer := func(name string, values []int, i int) {
			c, ok := at[name]
			if !ok {
				return
			}
			if b := column(c).(*array.Int32Builder); i < len(values) {
				b.Append(int32(values[i]))
			} else {
				b.AppendNull()
			}
		}
		vector := func(name string, values []float32, i int) {
			if c, ok := at[name]; ok {
				appendVector(column, c, values, i)
			}
		}
		for m, mesh := range meshes {
			if len(mesh.Rings) == 0 && len(mesh.LabelOf) == 0 && len(mesh.Lifts) == 0 && len(mesh.AxisShift) == 0 && mesh.Diagram == nil {
				continue
			}
			// those moved, by their point (from 0): point, x, y, z
			moved := map[int][]float32{}
			for i := 0; i+3 < len(mesh.AxisShift); i += 4 {
				moved[int(mesh.AxisShift[i])] = mesh.AxisShift[i+1 : i+4]
			}
			var strip []float32
			if mesh.Diagram != nil {
				strip = mesh.Diagram.Offsets
			}
			for i := range info[m].NumNodes {
				column(0).(*array.Int32Builder).Append(int32(m))
				column(1).(*array.Int32Builder).Append(int32(i + 1))
				integer("ring", mesh.Rings, i)
				integer("label", mesh.LabelOf, i)
				vector("lift", mesh.Lifts, 3*i)
				vector("axis_shift", moved[i], 0)
				vector("offset", strip, 3*i)
			}
		}
	})
}

// writeStates makes the files of the states: a column for each result and state, those of a result together. A file has
// the states whose values take about fileBytes, and at most maxColumns columns.
func (s *femSet) writeStates(dir string, fileBytes int64, maxColumns int) ([]FemStatesFiles, error) {
	var files []FemStatesFiles
	states := s.content.States
	for first := 0; first < len(states); {
		last, size, columns := first, [2]int64{}, [2]int{}
		for ; last < len(states); last++ {
			fits := true
			for i, k := range []*femKind{&s.nodal, &s.elem} {
				n := 0
				for _, name := range k.columns {
					if k.hasState(name, states[last].ID) {
						n++
					}
				}
				columns[i] += n
				size[i] += int64(n) * 4 * int64(k.totalRows())
				fits = fits && size[i] <= fileBytes && columns[i] <= maxColumns
			}
			if !fits && last > first {
				break
			}
		}
		f := FemStatesFiles{FemStepRange: FemStepRange{states[first].ID, states[last-1].ID}}
		var err error
		if f.Nodal, err = s.nodal.writeStates(dir, states[first:last]); err != nil {
			return nil, err
		}
		if f.Elem, err = s.elem.writeStates(dir, states[first:last]); err != nil {
			return nil, err
		}
		files = append(files, f)
		first = last
	}
	return files, nil
}

// hasState says whether a result has a column for a state. Where it is missing, it is 0.
func (k *femKind) hasState(name string, id int) bool { return k.stateColumns[name][id] }

func (k *femKind) totalRows() int {
	n := 0
	for _, rows := range k.rows {
		n += rows
	}
	return n
}

func (k *femKind) writeStates(dir string, states []FemState) (*FemFile, error) {
	if k.empty() {
		return nil, nil
	}
	fields := append([]arrow.Field{int32Column("mesh")}, k.idFields()...)
	ids := len(fields)
	type column struct {
		name string
		id   int
	}
	var columns []column
	for _, name := range k.columns {
		for _, state := range states {
			if k.hasState(name, state.ID) {
				columns = append(columns, column{name, state.ID})
				fields = append(fields, float32Column(fmt.Sprintf("%s__%d", name, state.ID)))
			}
		}
	}
	name := fmt.Sprintf("%s_states_%04d-%04d.parquet", k.name, states[0].ID, states[len(states)-1].ID)
	return writeParquet(dir, name, fields, k.idOptions(), func(builder func(int) array.Builder) {
		for mesh, rows := range k.rows {
			for row := range rows {
				builder(0).(*array.Int32Builder).Append(int32(mesh))
				k.appendIds(builder, 1, row)
			}
			for c, col := range columns {
				b := builder(ids + c).(*array.Float32Builder)
				values := k.state(col.name, mesh, col.id)
				for row := range rows {
					if row < len(values) && values[row] == values[row] { // (NaN: it has none)
						b.Append(values[row])
					} else {
						b.AppendNull()
					}
				}
			}
		}
	})
}

// idFields are the columns that say what each row is, after its mesh
func (k *femKind) idFields() []arrow.Field {
	if k.name == "elem" {
		return []arrow.Field{int32Column("elem"), int32Column("point")}
	}
	return []arrow.Field{int32Column("node")}
}

func (k *femKind) idOptions() []parquet.WriterProperty {
	options := []parquet.WriterProperty{parquet.WithDictionaryFor("mesh", true)}
	if k.name == "elem" {
		return append(options, parquet.WithDictionaryFor("point", true), parquet.WithEncodingFor("elem", parquet.Encodings.DeltaBinaryPacked))
	}
	return append(options, parquet.WithEncodingFor("node", parquet.Encodings.DeltaBinaryPacked)) // 1, 2, 3…
}

func (k *femKind) appendIds(column func(int) array.Builder, first, row int) {
	if k.name == "elem" {
		column(first).(*array.Int32Builder).Append(int32(row/gaussPointsPerElement + 1))
		column(first + 1).(*array.Int32Builder).Append(int32(row%gaussPointsPerElement + 1))
		return
	}
	column(first).(*array.Int32Builder).Append(int32(row + 1))
}

// writeStepIndex writes the value of the axis of each step, or the name of the case, and the smallest and the largest
// value of each result in it (of the meshes that are no symbols).
func (s *femSet) writeStepIndex(dir string) (*FemFile, error) {
	if s.steps == 0 {
		return nil, nil
	}
	fields := []arrow.Field{int32Column("step"), {Name: "value", Type: arrow.PrimitiveTypes.Float64, Nullable: true}, {Name: "label", Type: arrow.BinaryTypes.String, Nullable: true}}
	for _, p := range s.content.Parameters {
		fields = append(fields, arrow.Field{Name: FemParameterColumn + p.Name, Type: arrow.PrimitiveTypes.Float64, Nullable: true})
	}
	results := len(fields)
	for _, r := range s.results {
		for _, end := range []string{"__min", "__max"} {
			fields = append(fields, arrow.Field{Name: r.Name + end, Type: arrow.PrimitiveTypes.Float64, Nullable: true})
		}
	}
	return writeParquet(dir, "steps.parquet", fields, nil, func(column func(int) array.Builder) {
		for _, q := range s.content.Sequences {
			for step := q.First; step <= q.Last; step++ {
				column(0).(*array.Int32Builder).Append(int32(step))
				if k := step - q.First; k < len(q.Values) {
					column(1).(*array.Float64Builder).Append(q.Values[k])
				} else {
					column(1).AppendNull()
				}
				if k := step - q.First; k < len(q.Labels) {
					column(2).(*array.StringBuilder).Append(q.Labels[k])
				} else {
					column(2).AppendNull()
				}
				for i, p := range s.content.Parameters {
					if k := step - q.First; k < len(q.Points) {
						column(3 + i).(*array.Float64Builder).Append(s.content.point(nil, q.Points[k])[s.content.parameter(p.Name)])
					} else {
						column(3 + i).AppendNull()
					}
				}
				for i, r := range s.results {
					low, high := column(results+2*i).(*array.Float64Builder), column(results+1+2*i).(*array.Float64Builder)
					if e := s.extremes[r.Name][step]; e != nil {
						low.Append(e[0])
						high.Append(e[1])
					} else {
						low.AppendNull()
						high.AppendNull()
					}
				}
			}
		}
	})
}

// writeHistories writes the coefficients of the states in each instant of the histories, one after another, in files of
// about fileBytes.
func writeHistories(dir string, histories []FemHistory, fileBytes int64) ([]FemRowsFile, error) {
	rows := 0
	at := map[int]int{} // of each state, its column
	fields := []arrow.Field{int32Column("history"), int32Column("frame"), {Name: "value", Type: arrow.PrimitiveTypes.Float64}}
	for _, h := range histories {
		rows += h.Frames
		for _, id := range h.States {
			at[id] = 0
		}
	}
	for _, id := range sortedIds(at) {
		at[id] = len(fields)
		fields = append(fields, arrow.Field{Name: fmt.Sprintf("c__%d", id), Type: arrow.PrimitiveTypes.Float64, Nullable: true})
	}
	perFile := max(1, int(fileBytes/int64(8*len(fields))))
	var files []FemRowsFile
	for first := 0; first < rows; first += perFile {
		last := min(first+perFile, rows) - 1
		f, err := writeParquet(dir, fmt.Sprintf("histories_%04d-%04d.parquet", first, last), fields, nil, func(column func(int) array.Builder) {
			for i, h := range histories {
				for frame := max(0, first-h.FirstRow); frame < h.Frames && h.FirstRow+frame <= last; frame++ {
					column(0).(*array.Int32Builder).Append(int32(i))
					column(1).(*array.Int32Builder).Append(int32(frame))
					column(2).(*array.Float64Builder).Append(h.Values[frame])
					done := map[int]bool{}
					for j, id := range h.States {
						column(at[id]).(*array.Float64Builder).Append(h.Coefficients[frame][j])
						done[id] = true
					}
					for id, c := range at {
						if !done[id] {
							column(c).AppendNull()
						}
					}
				}
			}
		})
		if err != nil {
			return nil, err
		}
		files = append(files, FemRowsFile{FemStepRange: FemStepRange{first, last}, FemFile: *f})
	}
	return files, nil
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
				values := k.step(column, mesh, step)
				for row := 0; row < rows; row++ {
					if row < len(values) && values[row] == values[row] {
						builder.UnsafeAppend(values[row])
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

// writeSteps makes the files of the sequences. Each is closed when another row group would make the larger of the two kinds pass
// fileBytes.
func (s *femSet) writeSteps(dir string, fileBytes, chunkBytes int64) ([]FemFileRange, error) {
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
	var steps FemStepRange
	for first := 0; first < s.steps; first = steps.Last + 1 {
		steps = FemStepRange{first, min(first+perGroup, s.steps) - 1}
		for _, q := range s.content.Sequences { // a row group has steps of only one
			if q.Last >= first {
				steps.Last = min(steps.Last, q.Last)
				break
			}
		}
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

func sortedIds(m map[int]int) []int {
	ids := make([]int, 0, len(m))
	for id := range m {
		ids = append(ids, id)
	}
	sort.Ints(ids)
	return ids
}
