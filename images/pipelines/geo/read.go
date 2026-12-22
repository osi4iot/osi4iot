package geo

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"

	"github.com/apache/arrow/go/v14/arrow/array"
	"github.com/apache/arrow/go/v14/arrow/memory"
	"github.com/apache/arrow/go/v14/parquet/file"
	"github.com/apache/arrow/go/v14/parquet/pqarrow"
)

// ReadManifest reads the manifest.json of a set, as Write gives it, and checks what reading it needs.
func ReadManifest(data []byte) (*Manifest, error) {
	var m Manifest
	if err := json.Unmarshal(data, &m); err != nil {
		return nil, fmt.Errorf("the manifest of the geo set: %w", err)
	}
	if m.Format != Format || m.Version != FormatVersion {
		return nil, fmt.Errorf("the geo set is not %s %d", Format, FormatVersion)
	}
	if err := m.Grid.Validate(); err != nil {
		return nil, err
	}
	if len(m.Times) == 0 || len(m.Files) == 0 {
		return nil, errors.New("the geo set has no times")
	}
	for _, f := range m.Files {
		if !IsSetFile(f.Name) || f.Times[0] < 0 || f.Times[1] < f.Times[0] || f.Times[1] >= len(m.Times) {
			return nil, fmt.Errorf("the geo set names a file that is not one of its own: %s", f.Name)
		}
	}
	return &m, nil
}

// FileOf is the file that has the time t of the set.
func (m *Manifest) FileOf(t int) (File, bool) {
	for _, f := range m.Files {
		if t >= f.Times[0] && t <= f.Times[1] {
			return f, true
		}
	}
	return File{}, false
}

// ReadColumn reads a column of a time from the bytes of the file that has it: the value of each cell, row by row from
// the south (NaN: none).
func (m *Manifest) ReadColumn(ctx context.Context, data []byte, column string, t int) ([]float32, error) {
	f, ok := m.FileOf(t)
	if !ok {
		return nil, fmt.Errorf("the geo set has no time %d", t)
	}
	pf, err := file.NewParquetReader(bytes.NewReader(data))
	if err != nil {
		return nil, fmt.Errorf("%s: %w", f.Name, err)
	}
	defer pf.Close()
	group := t - f.Times[0]
	if group >= pf.NumRowGroups() {
		return nil, fmt.Errorf("%s has no row group for the time %d", f.Name, t)
	}
	reader, err := pqarrow.NewFileReader(pf, pqarrow.ArrowReadProperties{}, memory.DefaultAllocator)
	if err != nil {
		return nil, err
	}
	index := -1
	schema := pf.MetaData().Schema
	for k := 0; k < schema.NumColumns(); k++ {
		if schema.Column(k).Name() == column {
			index = k
		}
	}
	if index < 0 {
		return nil, fmt.Errorf("the geo set has no column %s", column)
	}
	table, err := reader.ReadRowGroups(ctx, []int{index}, []int{group})
	if err != nil {
		return nil, err
	}
	defer table.Release()
	cells := m.Grid.Cells()
	if int(table.NumRows()) != cells {
		return nil, fmt.Errorf("%s has %d rows at the time %d, and the grid %d cells", f.Name, table.NumRows(), t, cells)
	}
	out := make([]float32, 0, cells)
	for _, chunk := range table.Column(0).Data().Chunks() {
		values, ok := chunk.(*array.Float32)
		if !ok {
			return nil, fmt.Errorf("the column %s is not float32", column)
		}
		for i := range values.Len() {
			if values.IsNull(i) {
				out = append(out, float32(math.NaN()))
			} else {
				out = append(out, values.Value(i))
			}
		}
	}
	return out, nil
}
