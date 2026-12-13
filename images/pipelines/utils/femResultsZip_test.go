package utils

import (
	"archive/zip"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func processTestZip(t *testing.T, files map[string]string, maxBytes int64) (string, error) {
	t.Helper()
	dir, work := t.TempDir(), t.TempDir()
	zipPath := filepath.Join(work, "project.zip")
	f, err := os.Create(zipPath)
	if err != nil {
		t.Fatal(err)
	}
	w := zip.NewWriter(f)
	for name, text := range files {
		entry, err := w.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := entry.Write([]byte(text)); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	return dir, NewFemResultsProcessor(dir, "project.zip", "today").processZip(zipPath, work, maxBytes)
}

func TestFemResultsZip(t *testing.T) {
	// (the names say where they go: only their last part is used)
	dir, err := processTestZip(t, map[string]string{"../../Project.POST.msh": testGidMesh, "a/Project.post.res": testGidResults, "notes.txt": "x"}, 1<<20)
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{FemManifest, GidModel} {
		if _, err := os.Stat(filepath.Join(dir, name)); err != nil {
			t.Error(err)
		}
	}
	raw, err := os.ReadFile(filepath.Join(dir, FemManifest))
	if err != nil || !FemResultsManifestMatches(raw, "project.zip", "today") {
		t.Error("the set is not of the .zip", err)
	}

	for want, files := range map[string]map[string]string{
		"has no results":   {"a.post.msh": testGidMesh},
		"several projects": {"a.post.msh": testGidMesh, "b.post.msh": testGidMesh},
		"binary file":      {"a.post.bin": "x"},
		"cannot be loaded": {"manifest.json": "{}"},
		"a.post.res":       {"a.post.msh": testGidMesh, "a.post.res": "GiD Post Results File 1.0\n"},
	} {
		if _, err := processTestZip(t, files, 1<<20); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%v, want %q", err, want)
		}
	}
	if _, err := processTestZip(t, map[string]string{"a.post.msh": testGidMesh, "a.post.res": testGidResults}, 40); err == nil || !strings.Contains(err.Error(), "too big") {
		t.Error(err)
	}
}
