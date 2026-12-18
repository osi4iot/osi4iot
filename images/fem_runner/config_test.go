package main

import (
	"os"
	"path/filepath"
	"testing"
)

// The limit of a job is 80 % of the memory the replica has: its container's limit or the machine's, the smaller.
func TestDefaultMaxMemory(t *testing.T) {
	dir := t.TempDir()
	write := func(name, text string) string {
		path := filepath.Join(dir, name)
		if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
		return path
	}
	v2Limit := write("v2", "8589934592\n")                       // 8 GB
	v2None := write("v2none", "max\n")                           // no limit
	v1None := write("v1none", "9223372036854771712\n")           // no limit in cgroup v1
	machine := write("meminfo", "MemTotal:       16384000 kB\n") // 15.6 GB
	small := write("small", "MemTotal:        4096000 kB\n")     // 3.9 GB
	for _, c := range []struct {
		name    string
		limits  []string
		meminfo string
		want    int
	}{
		{"container limit", []string{v2Limit}, machine, 6553},
		{"no limit: the machine", []string{v2None, v1None}, machine, 12800},
		{"a limit larger than the machine", []string{v2Limit}, small, 3200},
		{"nothing readable", []string{filepath.Join(dir, "none")}, filepath.Join(dir, "none"), 4096},
	} {
		if got := defaultMaxMemoryMB(memoryFrom(c.limits, c.meminfo)); got != c.want {
			t.Errorf("%s: %d MB, not %d", c.name, got, c.want)
		}
	}
}
