package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"runtime"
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
}

// the most of the standard error kept, for the message of a process that broke
const stderrTail = 4 << 10

// calculate runs the process of a job in dir. report tells how it goes, and whether it could; the lines of the log that
// were not told are left in the result. up, for a study, uploads its checkpoints and partial sets as they come.
func (r *Runner) calculate(ctx context.Context, dir string, maxMemoryMB int, up *uploader, report func(progress) bool) (res attemptResult) {
	begin := time.Now()
	cmd := exec.CommandContext(ctx, r.cfg.Femgo, "job", "-max-memory", strconv.Itoa(maxMemoryMB), dir)
	cmd.Cancel = func() error { return cmd.Process.Signal(syscall.SIGTERM) }
	cmd.WaitDelay = r.cfg.Timing.StopGrace
	// all the CPUs of the replica: Go's (GOMAXPROCS follows the container's limit) and those of the BLAS under MUMPS
	threads := strconv.Itoa(runtime.GOMAXPROCS(0))
	cmd.Env = append(os.Environ(), "OPENBLAS_NUM_THREADS="+threads, "OMP_NUM_THREADS="+threads)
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
				File   string `json:"file"`   // point: its checkpoint
				Folder string `json:"folder"` // partial
				Done   int    `json:"done"`
				Total  int    `json:"total"`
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
			case "restored", "point":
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
			}
		}
	}()

	// the progress, with the CPU of the process so far
	stop := make(chan struct{})
	sampled := make(chan struct{})
	go func() {
		defer close(sampled)
		tick := time.NewTicker(r.cfg.Timing.Progress)
		defer tick.Stop()
		last := ""
		for {
			select {
			case <-stop:
				return
			case <-tick.C:
				mu.Lock()
				p := progress{cpuSeconds: processCPU(cmd.Process.Pid), wallSeconds: time.Since(begin).Seconds(), lastLog: res.lastLog, points: res.points}
				p.linesFrom, p.lines = res.log.next()
				mu.Unlock()
				if key := fmt.Sprintf("%.0f %s %d", p.cpuSeconds, p.lastLog, p.points.done); key != last || len(p.lines) > 0 {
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

// processCPU is the CPU that a process has taken so far, in seconds (Linux: /proc/<pid>/stat); 0 if it is not known.
func processCPU(pid int) float64 {
	data, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/stat")
	if err != nil {
		return 0
	}
	// the name, in parentheses, may have spaces
	i := bytes.LastIndexByte(data, ')')
	if i < 0 {
		return 0
	}
	fields := strings.Fields(string(data[i+1:]))
	// after the name: state is the field 3 of stat, utime the 14th and stime the 15th
	if len(fields) < 13 {
		return 0
	}
	utime, err1 := strconv.ParseFloat(fields[11], 64)
	stime, err2 := strconv.ParseFloat(fields[12], 64)
	if err1 != nil || err2 != nil {
		return 0
	}
	return (utime + stime) / clockTicks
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
