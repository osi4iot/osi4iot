package main

import (
	"fmt"
	"strings"
	"testing"
)

func TestJobLog(t *testing.T) {
	var l jobLog
	for i := range maxLogEvent + 10 {
		l.add(fmt.Sprint(i))
	}
	from, lines := l.next()
	if from != 0 || len(lines) != maxLogEvent {
		t.Fatalf("from %d, %d lines", from, len(lines))
	}
	if from, again := l.next(); from != 0 || len(again) != maxLogEvent { // not told: the same ones
		t.Fatalf("again from %d, %d lines", from, len(again))
	}
	l.told(len(lines))
	if from, lines = l.next(); from != maxLogEvent || len(lines) != 10 || lines[0] != fmt.Sprint(maxLogEvent) {
		t.Fatalf("from %d, %v", from, lines)
	}
	l.told(10)
	if _, lines = l.next(); lines != nil {
		t.Errorf("lines %v", lines)
	}

	// a long log: after maxLogLines only the last line waits
	l = jobLog{}
	for i := range maxLogLines + 50 {
		l.add(fmt.Sprint(i))
	}
	if n := len(l.lines); n != maxLogLines+1 || l.lines[n-1] != fmt.Sprint(maxLogLines+49) {
		t.Errorf("%d lines", n)
	}
	l.told(len(l.lines))
	l.add("a")
	l.add("b")
	if from, lines = l.next(); from != maxLogLines+1 || strings.Join(lines, " ") != "b" {
		t.Errorf("from %d, %v", from, lines)
	}

	// a long line, and an event that is not too large
	l = jobLog{}
	for range maxLogEvent {
		l.add(strings.Repeat("é", 2000))
	}
	size := 0
	_, lines = l.next()
	for _, s := range lines {
		size += len(s)
	}
	if len([]rune(lines[0])) != maxLineChars+1 || size > maxLogBytes || len(lines) < 50 {
		t.Errorf("%d lines, %d bytes", len(lines), size)
	}
}

// The events of a job carry its whole log, in order.
func TestJobLogTold(t *testing.T) {
	b := newTestBed(t)
	b.runner("")
	id := b.submit("femjobs.shared.org_1", `{"fake": "slow", "seconds": 1}`, nil)
	b.ends(id, stateDone)
	b.mu.Lock()
	defer b.mu.Unlock()
	next, events := 0, 0
	for _, e := range b.events {
		if e.JobId != id || len(e.Lines) == 0 {
			continue
		}
		events++
		if e.LinesFrom != next {
			t.Fatalf("lines from %d, not %d", e.LinesFrom, next)
		}
		for _, line := range e.Lines {
			if line != fmt.Sprintf("step %d", next) {
				t.Fatalf("line %d: %q", next, line)
			}
			next++
		}
	}
	if next < 10 || events < 3 {
		t.Errorf("%d lines in %d events", next, events)
	}
}
