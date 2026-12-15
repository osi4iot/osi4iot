package function_library

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

var femLibDir = sync.OnceValues(func() (string, error) {
	out, err := exec.Command("go", "list", "-m", "-f", "{{.Dir}}", "github.com/osi4iot/fem_go_lib").Output()
	return strings.TrimSpace(string(out)), err
})

// femTestdata reads a file of fem/testdata of fem_go_lib, wherever go keeps it (the local copy of the
// replace in go.mod, or the module cache).
func femTestdata(t *testing.T, name string) []byte {
	t.Helper()
	dir, err := femLibDir()
	if err != nil || dir == "" {
		t.Fatalf("where is fem_go_lib? %v", err)
	}
	data, err := os.ReadFile(filepath.Join(dir, "fem", "testdata", name))
	if err != nil {
		t.Fatal(err)
	}
	return data
}
