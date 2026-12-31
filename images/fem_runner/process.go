package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

// The process of a job: femgo job <folder> (fem_go_lib, cmd/femgo/job.go), built with MUMPS. It is a process of its own,
// so that a model that exhausts the memory or breaks the solver ends it and not the replica. It tells what happens on
// its standard output, a JSON object a line.

// doneEvent is the last line of a process that ended well.
type doneEvent struct {
	Files    []string `json:"files"`
	Set      string   `json:"set"`
	Warnings []string `json:"warnings"`
}

// progress is what the replica tells while the process calculates.
type progress struct {
	cpuSeconds, wallSeconds float64
	lastLog                 string
	points                  pointCount
	linesFrom               int // the new lines of the log
	lines                   []string
	warnings                []string
	percent                 *int // the share done, when femgo tells it
	memoryMB, peakMemoryMB  int
}

// the most of the standard error kept, for the message of a process that broke
const stderrTail = 4 << 10

// the most warnings kept of those told while it calculates
const maxWarnings = 20

// calculate runs the process of a job in dir. report tells how it goes, and whether it could; the lines of the log that
// were not told are left in the result. up, for a study, uploads its checkpoints and partial sets as they come.
func (r *Runner) calculate(ctx context.Context, dir string, maxMemoryMB int, up *uploader, report func(progress) bool) (res attemptResult) {
	begin := time.Now()
	cmd := exec.CommandContext(ctx, r.cfg.Femgo, "job", "-max-memory", strconv.Itoa(maxMemoryMB), dir)
	cmd.Cancel = func() error { return cmd.Process.Signal(syscall.SIGTERM) }
	cmd.WaitDelay = r.cfg.Timing.StopGrace
	// femgo chooses its threads: Go's and those of the iterative solver are the CPUs of the replica (GOMAXPROCS follows
	// the container's limit), and those of MUMPS the same up to 8, as with more it goes slower. OMP_NUM_THREADS in the
	// environment of the replica fixes these.
	cmd.Dir = dir
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		res.err = err
		return res
	}
	var stderr tail
	cmd.Stderr = &stderr
	if err := cmd.Start(); err != nil {
		res.err = fmt.Errorf("femgo could not be started: %w", err)
		return res
	}

	var mu sync.Mutex
	lines := bufio.NewScanner(stdout)
	lines.Buffer(make([]byte, 64<<10), 16<<20)
	read := make(chan struct{})
	go func() {
		defer close(read)
		for lines.Scan() {
			var e struct {
				Event  string `json:"event"`
				Text   string `json:"text"`
				Error  string `json:"error"`
				Model  bool   `json:"model"`
				File   string `json:"file"`   // point: its checkpoint; case: the file of a case of CFD
				Folder string `json:"folder"` // partial
				Done   int    `json:"done"`
				Total  int    `json:"total"`
				// progress: the share done, in %
				Percent *float64 `json:"percent"`
				doneEvent
			}
			if json.Unmarshal(lines.Bytes(), &e) != nil {
				continue
			}
			mu.Lock()
			switch e.Event {
			case "log":
				res.lastLog = e.Text
				res.log.add(e.Text)
			case "warning": // of a calculation that goes on for hours: told before its end
				if len(res.warnings) < maxWarnings {
					res.warnings = append(res.warnings, e.Text)
				}
			case "progress":
				if e.Percent != nil && *e.Percent >= 0 && *e.Percent <= 100 {
					n := int(*e.Percent)
					res.percent = &n
				}
			case "restored", "point", "case":
				res.points = pointCount{e.Done, e.Total}
			case "done":
				done := e.doneEvent
				res.done = &done
			case "failed":
				res.failure, res.modelError = e.Error, e.Model
			}
			mu.Unlock()
			if up == nil {
				continue
			}
			switch e.Event {
			case "point":
				up.checkpoint(dir, e.File)
			case "partial":
				up.partial(dir, Partial{Folder: e.Folder, Set: e.Set, Done: e.Done, Total: e.Total}, e.Files)
			case "case":
				up.cfdCase(dir, e.File)
			}
		}
	}()

	// the memory of the whole process: the model and its results are not in the limit of the matrices, and a process
	// that exhausts the container is killed without a reason, or takes the replica with it
	stop := make(chan struct{})
	exhausted := make(chan int, 1) // the MB it had when it was stopped
	go r.watchMemory(cmd.Process, stop, exhausted)

	// the progress, with the CPU of the process so far
	sampled := make(chan struct{})
	go func() {
		defer close(sampled)
		tick := time.NewTicker(r.cfg.Timing.Progress)
		defer tick.Stop()
		last, peak := "", 0
		for {
			select {
			case <-stop:
				return
			case <-tick.C:
				cpu, memory := processUse(cmd.Process.Pid)
				peak = max(peak, memory)
				mu.Lock()
				res.treeMemoryMB = peak
				p := progress{cpuSeconds: cpu, wallSeconds: time.Since(begin).Seconds(), lastLog: res.lastLog, points: res.points, warnings: slices.Clone(res.warnings),
					percent: res.percent, memoryMB: memory, peakMemoryMB: peak}
				p.linesFrom, p.lines = res.log.next()
				mu.Unlock()
				if key := fmt.Sprintf("%.0f %s %d %d", p.cpuSeconds, p.lastLog, p.points.done, len(p.warnings)); key != last || len(p.lines) > 0 {
					last = key
					if report(p) && len(p.lines) > 0 {
						mu.Lock()
						res.log.told(len(p.lines))
						mu.Unlock()
					}
				}
			}
		}
	}()

	<-read
	err = cmd.Wait()
	close(stop)
	<-sampled
	res.wallSeconds = time.Since(begin).Seconds()
	if ps := cmd.ProcessState; ps != nil {
		res.cpuSeconds = (ps.UserTime() + ps.SystemTime()).Seconds()
		if ru, ok := ps.SysUsage().(*syscall.Rusage); ok {
			res.peakMemoryMB = int(ru.Maxrss >> 10) // KB on Linux
		}
	}
	mu.Lock()
	defer mu.Unlock()
	if err != nil && ctx.Err() == nil {
		mb := 0
		select {
		case mb = <-exhausted:
		default:
			if limit := r.cfg.MemoryMB; limit > 0 && res.peakMemoryMB > limit*85/100 && strings.Contains(err.Error(), "signal: killed") {
				mb = res.peakMemoryMB // the kernel was faster
			}
		}
		if mb > 0 { // it would be the same again: not tried any more
			res.done, res.modelError = nil, true
			res.failure = fmt.Sprintf("the calculation needs more memory than its replica has: it took %d MB of %d MB, with the model and its "+
				"results: use a coarser mesh or give fem_runner more memory", mb, r.cfg.MemoryMB)
			return res
		}
	}
	switch {
	case err == nil && res.done == nil:
		res.err = fmt.Errorf("femgo ended without results")
	case err != nil:
		res.done = nil
		if res.failure == "" {
			res.err = fmt.Errorf("femgo: %v%s", err, stderr.text())
			if strings.Contains(err.Error(), "signal: killed") {
				res.err = fmt.Errorf("the calculation was killed, probably for lack of memory (it reached %d MB)%s", res.peakMemoryMB, stderr.text())
			}
		}
	}
	return res
}

// watchMemory ends the process when it takes nearly all the memory of the replica, and tells how much it had.
func (r *Runner) watchMemory(p *os.Process, stop <-chan struct{}, exhausted chan<- int) {
	if r.cfg.MemoryMB <= 0 {
		return
	}
	limit := r.cfg.MemoryMB * memoryShare / 100
	tick := time.NewTicker(memoryEvery)
	defer tick.Stop()
	for {
		select {
		case <-stop:
			return
		case <-tick.C:
			if mb := processMemoryMB(p.Pid); mb > limit {
				exhausted <- mb
				p.Kill()
				return
			}
		}
	}
}

const (
	memoryShare = 93 // the most of the replica's memory that the process may take, in %: the rest is the replica's own
	memoryEvery = 250 * time.Millisecond
)

// processMemoryMB is the memory that a process has now (Linux: the resident pages of /proc/<pid>/statm); 0 if unknown.
func processMemoryMB(pid int) int {
	data, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/statm")
	if err != nil {
		return 0
	}
	fields := strings.Fields(string(data))
	if len(fields) < 2 {
		return 0
	}
	pages, err := strconv.ParseInt(fields[1], 10, 64)
	if err != nil {
		return 0
	}
	return int(pages * int64(os.Getpagesize()) >> 20)
}

// processCPU is the CPU that a process and its descendants have taken so far, in seconds (Linux: /proc/<pid>/stat);
// 0 if it is not known. femgo may calculate in processes of its own (OpenFOAM in a job cfd_wind): each process counts
// its time, that of its children that ended (cutime, cstime) and those still running.
func processCPU(pid int) float64 {
	cpu, _ := processUse(pid)
	return cpu
}

// processUse is the CPU of a process and its descendants (processCPU), and the memory that all of them have now, in MB:
// a wind around buildings calculates several directions at a time, each in a process of its own.
func processUse(pid int) (cpuSeconds float64, memoryMB int) {
	stats := procStats()
	if _, ok := stats[pid]; !ok {
		return 0, 0
	}
	children := map[int][]int{}
	for p, st := range stats {
		children[st.ppid] = append(children[st.ppid], p)
	}
	total := 0.0
	seen := map[int]bool{}
	var walk func(p int)
	walk = func(p int) {
		if seen[p] {
			return
		}
		seen[p] = true
		total += stats[p].ticks
		memoryMB += processMemoryMB(p)
		for _, c := range children[p] {
			walk(c)
		}
	}
	walk(pid)
	return total / clockTicks, memoryMB
}

type procStat struct {
	ppid  int
	ticks float64
}

// procStats reads the parent and the CPU ticks (its own and those of its children that ended) of every process
func procStats() map[int]procStat {
	stats := map[int]procStat{}
	entries, err := os.ReadDir("/proc")
	if err != nil {
		return stats
	}
	for _, e := range entries {
		pid, err := strconv.Atoi(e.Name())
		if err != nil {
			continue
		}
		data, err := os.ReadFile("/proc/" + e.Name() + "/stat")
		if err != nil {
			continue
		}
		// the name, in parentheses, may have spaces
		i := bytes.LastIndexByte(data, ')')
		if i < 0 {
			continue
		}
		// after the name: state is the field 3 of stat, ppid the 4th, utime the 14th, stime the 15th, cutime the
		// 16th and cstime the 17th
		fields := strings.Fields(string(data[i+1:]))
		if len(fields) < 15 {
			continue
		}
		ppid, err := strconv.Atoi(fields[1])
		if err != nil {
			continue
		}
		ticks := 0.0
		for _, f := range fields[11:15] {
			if v, err := strconv.ParseFloat(f, 64); err == nil {
				ticks += v
			}
		}
		stats[pid] = procStat{ppid: ppid, ticks: ticks}
	}
	return stats
}

// the clock ticks of /proc (USER_HZ): 100 on Linux
const clockTicks = 100

// tail keeps the end of what is written.
type tail struct {
	mu  sync.Mutex
	buf []byte
}

func (t *tail) Write(p []byte) (int, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.buf = append(t.buf, p...)
	if len(t.buf) > stderrTail {
		t.buf = t.buf[len(t.buf)-stderrTail:]
	}
	return len(p), nil
}

func (t *tail) text() string {
	t.mu.Lock()
	defer t.mu.Unlock()
	s := strings.TrimSpace(string(t.buf))
	if s == "" {
		return ""
	}
	return ": " + s
}
