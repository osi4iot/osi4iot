package flows_manager

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"github.com/osi4iot/fem_go_lib/femmodel"
)

func TestFemModelLimits(t *testing.T) {
	for _, c := range []struct {
		memory   int64
		elements int
	}{{1 << 30, 87381}, {4 << 30, 349525}, {64 << 30, maxFemModelElements}, {1<<63 - 1, 349525}} {
		if l := femModelLimits(c.memory); l.MaxElements != c.elements || l.MaxBytes < 16<<20 || l.MaxBytes > maxFemModelBytes {
			t.Errorf("%d: %+v", c.memory, l)
		}
	}
}

func TestReadFemModel(t *testing.T) {
	file := filepath.Join(t.TempDir(), "x.json")
	for text, ok := range map[string]bool{
		`{"problem":"structural","elemType":"TR03","nodes":[[0,0],[1,0],[0,1]],"elements":[[0,1,2]]}`: true,
		`{"problem":"structural","elemType":"TR03","nodes":[[0,0]],"elements":[[0,1,2]]}`:             false,
		`{"nodes":5,"elements":{}}`: false, `[]`: false, `{`: false, ``: false,
	} {
		if err := os.WriteFile(file, []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
		p, err := readFemModel(t.Context(), &femmodel.Source{File: file, Limits: femModelLimits(1 << 30)})
		if _, refused := errors.AsType[*femmodel.SourceError](err); (err == nil) != ok || !ok && !refused {
			t.Errorf("%s: %v %v", text, p, err)
		}
	}
}

// A draft, data changed over the mesh of a version, is prepared as the model that they make.
func TestReadFemDraft(t *testing.T) {
	dir := t.TempDir()
	write := func(name, text string) string {
		packed, err := gzipped([]byte(text))
		if err != nil {
			t.Fatal(err)
		}
		file := filepath.Join(dir, name)
		if err := os.WriteFile(file, packed, 0o600); err != nil {
			t.Fatal(err)
		}
		return file
	}
	mesh := write("mesh", `{"elemType":"TR03","nodes":[[0,0],[1,0],[0,1]],"elements":[[0,1,2]]}`)
	const data = `{"problem":"structural","materials":{"m":{"E":2e11}},"supports":[{"nodes":{"x":0},"fix":"fixed"}],"loads":[{"nodes":1,"fx":%s}]}`
	good, err := readFemDraft(mesh, write("data", fmt.Sprintf(data, "1000")), nil, "gid", femModelLimits(1<<30))
	if err != nil || !good.Valid || good.Origin != "gid" || good.Summary.Elements != 1 {
		t.Fatalf("%v %+v", err, good)
	}
	wrong, err := readFemDraft(mesh, write("data", fmt.Sprintf(data, `"a lot"`)), nil, "gid", femModelLimits(1<<30))
	if err != nil || wrong.Valid || len(wrong.Problems) == 0 || wrong.Problems[0].Path != "loads[0].fx" {
		t.Fatalf("%v %+v", err, wrong.Problems)
	}
}
