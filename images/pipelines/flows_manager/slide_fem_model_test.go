package flows_manager

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"pipelines/common"
)

func TestIncomingFiles(t *testing.T) {
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "set_1"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "set_1", "mesh.parquet"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	files, err := incomingFiles(common.SlideFemFiles{Dir: dir, Set: "set_1"})
	if err != nil || strings.Join(files, " ") != "model.glb results.zip manifest.json set_1/mesh.parquet" {
		t.Errorf("%v %v", files, err)
	}
	if _, err := incomingFiles(common.SlideFemFiles{Dir: dir}); err == nil {
		t.Error("a model without results")
	}
}

// the files of this save go, and those that a replica left long ago; not those of a save that may be going on
func TestKeepIncoming(t *testing.T) {
	now := time.Unix(1_000_000, 0)
	for object, want := range map[string]bool{
		"1000000_a/model.glb": false, "999990_b/set_1/mesh.parquet": true, "900000_c/model.glb": false, "x/model.glb": false,
	} {
		if keepIncoming(object, "1000000_a", now) != want {
			t.Errorf("%s: kept %v", object, !want)
		}
	}
}
