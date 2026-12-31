package flows_manager

import (
	"errors"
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
		p, err := readFemModel(file, femModelLimits(1<<30))
		if _, refused := errors.AsType[*femmodel.SourceError](err); (err == nil) != ok || !ok && !refused {
			t.Errorf("%s: %v %v", text, p, err)
		}
	}
}
