package fem

import (
	"fmt"
	"math"
	"os"
	"strconv"
	"strings"
	"sync"
)

// Budget is the memory that the calls of a process share: a quarter of what is
// free, under the limit of its container.
type Budget struct {
	mu   sync.Mutex
	used float64
	free func() float64
}

// NewBudget returns the budget of this process.
func NewBudget() *Budget { return &Budget{free: freeMemory} }

// take reserves bytes until release is called.
func (b *Budget) take(bytes float64) (release func(), err error) {
	if b == nil {
		return func() {}, nil
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if limit := b.free() / 4; bytes+b.used > limit {
		return nil, &SolveError{fmt.Sprintf("there is not enough free memory: the model needs about %.0f MB, and %.0f of %.0f MB are in use by other calculations",
			bytes/(1<<20), b.used/(1<<20), limit/(1<<20))}
	}
	b.used += bytes
	return func() {
		b.mu.Lock()
		b.used -= bytes
		b.mu.Unlock()
	}, nil
}

// freeMemory is that of the container (cgroup v2, then v1) or of the machine,
// whichever is smaller. The page cache that can be dropped counts as free.
func freeMemory() float64 {
	free := math.Inf(1)
	for _, c := range [][3]string{
		{"/sys/fs/cgroup/memory.max", "/sys/fs/cgroup/memory.current", "/sys/fs/cgroup/memory.stat"},
		{"/sys/fs/cgroup/memory/memory.limit_in_bytes", "/sys/fs/cgroup/memory/memory.usage_in_bytes", "/sys/fs/cgroup/memory/memory.stat"},
	} {
		limit, ok1 := readNumber(c[0])
		used, ok2 := readNumber(c[1])
		if ok1 && ok2 {
			free = limit - used + readField(c[2], "inactive_file", " ")
			break
		}
	}
	if kb := readField("/proc/meminfo", "MemAvailable:", " "); kb > 0 {
		free = math.Min(free, kb*1024)
	}
	return math.Max(0, free)
}

func readNumber(path string) (float64, bool) {
	data, err := os.ReadFile(path)
	if err != nil {
		return 0, false
	}
	v, err := strconv.ParseFloat(strings.TrimSpace(string(data)), 64)
	return v, err == nil // "max" is no limit
}

func readField(path, name, sep string) float64 {
	data, err := os.ReadFile(path)
	if err != nil {
		return 0
	}
	for line := range strings.SplitSeq(string(data), "\n") {
		if rest, ok := strings.CutPrefix(line, name+sep); ok {
			fields := strings.Fields(rest)
			if len(fields) > 0 {
				v, _ := strconv.ParseFloat(fields[0], 64)
				return v
			}
		}
	}
	return 0
}
