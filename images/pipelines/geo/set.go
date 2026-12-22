package geo

import (
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"time"

	"github.com/apache/arrow/go/v14/arrow"
	"github.com/apache/arrow/go/v14/arrow/array"
	"github.com/apache/arrow/go/v14/arrow/memory"
	"github.com/apache/arrow/go/v14/parquet"
	"github.com/apache/arrow/go/v14/parquet/compress"
	"github.com/apache/arrow/go/v14/parquet/pqarrow"
)

// The format of a geo set (docs/mapas.md §7.1), as admin_api checks it (geoSetValidation.ts) and the viewer reads it
// (frontend map/geoSets.ts).
const (
	Format        = "osi4iot-geo"
	FormatVersion = 1
	ManifestFile  = "manifest.json"
	// at most, in a set
	MaxTimes     = 2000
	MaxVariables = 16
	MaxValues    = 50_000_000
	// the rows of a file of steps: one row group a time, so that the viewer reads a time alone
	fileValues = 4_000_000
)

const (
	Scalar = "scalar"
	Vector = "vector"
)

var (
	// the name of a set: as that of a FEM model of a slide
	SetName      = regexp.MustCompile(`^[A-Za-z0-9_-]{1,40}$`)
	variableName = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_]{0,63}$`)
	component    = regexp.MustCompile(`^[a-z][a-z0-9]{0,7}$`)
	setFile      = regexp.MustCompile(`^steps_\d{4}-\d{4}\.parquet$`)
)

// Variable is a field of a set: a scalar (a column), or a vector of two components (u, v: towards the east and the
// north), a column each, <name>.<component>.
type Variable struct {
	Name       string   `json:"name"`
	Units      string   `json:"units,omitempty"`
	Kind       string   `json:"kind"`
	Components []string `json:"components,omitempty"`
}

// Columns are those of its values.
func (v Variable) Columns() []string {
	if v.Kind != Vector {
		return []string{v.Name}
	}
	return []string{v.Name + "." + v.Components[0], v.Name + "." + v.Components[1]}
}

// Set is a geo set: its variables on a grid at some times.
type Set struct {
	Name        string
	Source      string
	Issued      time.Time
	Attribution string
	Grid        Grid
	Times       []time.Time
	Variables   []Variable
	// by column: at each time, the value of each cell (row by row from the south); NaN: none
	Values map[string][][]float32
}

// File is a Parquet file of a set: the rows of the times First..Last.
type File struct {
	Times [2]int `json:"times"`
	Name  string `json:"file"`
	Bytes int64  `json:"bytes"`
}

// Manifest describes a set: what admin_api saves in the slide (manifest.json) and the viewer reads.
type Manifest struct {
	Format      string        `json:"format"`
	Version     int           `json:"version"`
	Name        string        `json:"name"`
	Source      string        `json:"source,omitempty"`
	Issued      string        `json:"issued,omitempty"`
	Attribution string        `json:"attribution,omitempty"`
	Grid        Grid          `json:"grid"`
	Bounds      [4]float64    `json:"bounds"`
	Corners     [4][2]float64 `json:"corners"`
	Times       []string      `json:"times"`
	Variables   []Variable    `json:"variables"`
	// the folder of the files, set_<version>, and the files
	Path  string `json:"path"`
	Files []File `json:"files"`
	// the minimum and maximum of each column over all the times (the viewer's colour scale)
	Ranges map[string][2]float64 `json:"ranges"`
}

// Columns are the columns of the values of all the variables, in order.
func (s *Set) Columns() []string {
	var out []string
	for _, v := range s.Variables {
		out = append(out, v.Columns()...)
	}
	return out
}

// Variable is the variable of a name.
func (s *Set) Variable(name string) (Variable, bool) {
	i := slices.IndexFunc(s.Variables, func(v Variable) bool { return v.Name == name })
	if i < 0 {
		return Variable{}, false
	}
	return s.Variables[i], true
}

// Validate says what is wrong in a set.
func (s *Set) Validate() error {
	if !SetName.MatchString(s.Name) {
		return errors.New("the name of a geo set has letters, digits, _ and -, at most 40")
	}
	if err := s.Grid.Validate(); err != nil {
		return err
	}
	if len(s.Times) == 0 || len(s.Times) > MaxTimes {
		return fmt.Errorf("a geo set has from 1 to %d times", MaxTimes)
	}
	for i := 1; i < len(s.Times); i++ {
		if !s.Times[i].After(s.Times[i-1]) {
			return errors.New("the times of a geo set go forward")
		}
	}
	if len(s.Variables) == 0 || len(s.Variables) > MaxVariables {
		return fmt.Errorf("a geo set has from 1 to %d variables", MaxVariables)
	}
	seen := map[string]bool{}
	for _, v := range s.Variables {
		if !variableName.MatchString(v.Name) || seen[v.Name] {
			return fmt.Errorf("the variable %q: names of letters, digits and _, starting with a letter, at most 64, each once", v.Name)
		}
		seen[v.Name] = true
		switch v.Kind {
		case Scalar:
			if len(v.Components) > 0 {
				return fmt.Errorf("the variable %s is a scalar: it has no components", v.Name)
			}
		case Vector:
			if len(v.Components) != 2 || !component.MatchString(v.Components[0]) || !component.MatchString(v.Components[1]) || v.Components[0] == v.Components[1] {
				return fmt.Errorf("the vector %s has two components, of lowercase letters and digits (u and v: east and north)", v.Name)
			}
		default:
			return fmt.Errorf("the variable %s is a scalar or a vector", v.Name)
		}
		if len(v.Units) > 20 {
			return fmt.Errorf("the units of %s have at most 20 characters", v.Name)
		}
	}
	columns := s.Columns()
	if total := len(columns) * len(s.Times) * s.Grid.Cells(); total > MaxValues {
		return fmt.Errorf("the geo set has %d values: at most %d", total, MaxValues)
	}
	for _, c := range columns {
		steps := s.Values[c]
		if len(steps) != len(s.Times) {
			return fmt.Errorf("%s has values of %d times, and the set %d", c, len(steps), len(s.Times))
		}
		for t, cells := range steps {
			if len(cells) != s.Grid.Cells() {
				return fmt.Errorf("%s has %d values at the time %d, and the grid %d cells", c, len(cells), t, s.Grid.Cells())
			}
		}
	}
	if len(s.Values) != len(columns) {
		return errors.New("the values of a geo set are those of its variables")
	}
	return nil
}

func timeText(t time.Time) string { return t.UTC().Format(time.RFC3339) }

// Version is a hash of the whole set: the same set has the same one.
func (s *Set) Version() string {
	h := sha256.New()
	write := func(text string) { _, _ = io.WriteString(h, text); _, _ = h.Write([]byte{0}) }
	write(s.Name)
	write(s.Source)
	write(s.Attribution)
	if !s.Issued.IsZero() {
		write(timeText(s.Issued))
	}
	write(fmt.Sprint(s.Grid))
	for _, t := range s.Times {
		write(timeText(t))
	}
	for _, v := range s.Variables {
		write(fmt.Sprint(v))
	}
	buf := make([]byte, 4)
	for _, c := range s.Columns() {
		for _, cells := range s.Values[c] {
			for _, x := range cells {
				binary.LittleEndian.PutUint32(buf, math.Float32bits(x))
				_, _ = h.Write(buf)
			}
		}
	}
	return hex.EncodeToString(h.Sum(nil))[:16]
}

// Write writes the files of the set in dir/set_<version>/ and gives its manifest (not written).
func (s *Set) Write(dir string) (*Manifest, error) {
	if err := s.Validate(); err != nil {
		return nil, err
	}
	version := s.Version()
	m := &Manifest{
		Format: Format, Version: FormatVersion, Name: s.Name, Source: s.Source, Attribution: s.Attribution,
		Grid: s.Grid, Bounds: s.Grid.Bounds(), Corners: s.Grid.Corners(), Variables: s.Variables,
		Path: "set_" + version, Ranges: map[string][2]float64{},
	}
	if !s.Issued.IsZero() {
		m.Issued = timeText(s.Issued)
	}
	for _, t := range s.Times {
		m.Times = append(m.Times, timeText(t))
	}
	columns := s.Columns()
	for _, c := range columns {
		lo, hi := math.Inf(1), math.Inf(-1)
		for _, cells := range s.Values[c] {
			for _, x := range cells {
				if v := float64(x); !math.IsNaN(v) {
					lo, hi = math.Min(lo, v), math.Max(hi, v)
				}
			}
		}
		if lo <= hi {
			m.Ranges[c] = [2]float64{lo, hi}
		}
	}
	folder := filepath.Join(dir, m.Path)
	if err := os.MkdirAll(folder, 0o700); err != nil {
		return nil, err
	}
	perFile := max(1, fileValues/(s.Grid.Cells()*len(columns)))
	for first := 0; first < len(s.Times); first += perFile {
		last := min(first+perFile, len(s.Times)) - 1
		name := fmt.Sprintf("steps_%04d-%04d.parquet", first, last)
		size, err := s.writeSteps(filepath.Join(folder, name), columns, first, last)
		if err != nil {
			return nil, err
		}
		m.Files = append(m.Files, File{Times: [2]int{first, last}, Name: name, Bytes: size})
	}
	return m, nil
}

// writeSteps writes the times first..last, a row group each.
func (s *Set) writeSteps(path string, columns []string, first, last int) (int64, error) {
	fields := make([]arrow.Field, len(columns))
	for k, c := range columns {
		fields[k] = arrow.Field{Name: c, Type: arrow.PrimitiveTypes.Float32, Nullable: true}
	}
	schema := arrow.NewSchema(fields, nil)
	f, err := os.Create(path)
	if err != nil {
		return 0, err
	}
	defer f.Close()
	props := parquet.NewWriterProperties(
		parquet.WithCompression(compress.Codecs.Zstd),
		parquet.WithDictionaryDefault(false),
		parquet.WithDataPageSize(1<<20),
		parquet.WithMaxRowGroupLength(int64(s.Grid.Cells())),
	)
	w, err := pqarrow.NewFileWriter(schema, struct{ io.Writer }{f}, props, pqarrow.DefaultWriterProps())
	if err != nil {
		return 0, err
	}
	for t := first; t <= last; t++ {
		b := array.NewRecordBuilder(memory.NewGoAllocator(), schema)
		for k, c := range columns {
			col := b.Field(k).(*array.Float32Builder)
			cells := s.Values[c][t]
			col.Reserve(len(cells))
			for _, x := range cells {
				if math.IsNaN(float64(x)) {
					col.AppendNull()
				} else {
					col.Append(x)
				}
			}
		}
		rec := b.NewRecord()
		err := w.Write(rec)
		rec.Release()
		b.Release()
		if err != nil {
			return 0, err
		}
	}
	if err := w.Close(); err != nil {
		return 0, err
	}
	if err := f.Close(); err != nil {
		return 0, err
	}
	info, err := os.Stat(path)
	if err != nil {
		return 0, err
	}
	return info.Size(), nil
}

// IsSetFile says whether a name is that of a file of a set.
func IsSetFile(name string) bool { return setFile.MatchString(name) }

// TimeIndex is the time of a set nearest to t.
func (s *Set) TimeIndex(t time.Time) int {
	best := 0
	for i, x := range s.Times {
		if x.Sub(t).Abs() < s.Times[best].Sub(t).Abs() {
			best = i
		}
	}
	return best
}

// Sample gives the value of each column at a point and a time (bilinear between the centres of the cells); inside
// says whether the point is within the grid (outside there are no values).
func (s *Set) Sample(lon, lat float64, t int) (map[string]float64, bool) {
	fi, fj, inside := s.Grid.Index(lon, lat)
	if !inside || t < 0 || t >= len(s.Times) {
		return nil, false
	}
	out := map[string]float64{}
	for _, c := range s.Columns() {
		out[c] = s.Grid.Bilinear(s.Values[c][t], fi, fj)
	}
	return out, true
}
