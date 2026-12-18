package main

import "strings"

// The log of an attempt: the lines of the progress of femgo, numbered from 0, which the events of the job carry (Lines,
// from LinesFrom) and admin_api keeps. An event that cannot be told leaves its lines for the next one.
const (
	maxLogLines  = 5000      // of an attempt, told one by one; after them only the last one of each event
	maxLineChars = 500       // of a line
	maxLogEvent  = 200       // the lines of an event
	maxLogBytes  = 100 << 10 // and their size (FEM_JOB_EVENTS takes messages of 256 KB)
)

type jobLog struct {
	from  int      // the number of the first line not told yet
	lines []string // those not told yet
}

func (l *jobLog) add(text string) {
	text = strings.ToValidUTF8(strings.ReplaceAll(text, "\x00", ""), "")
	if r := []rune(text); len(r) > maxLineChars {
		text = string(r[:maxLineChars]) + "…"
	}
	if n := len(l.lines); n > 0 && l.from+n > maxLogLines {
		l.lines[n-1] = text
		return
	}
	l.lines = append(l.lines, text)
}

// next are the lines for an event: the first ones not told yet.
func (l *jobLog) next() (from int, lines []string) {
	size := 0
	for _, line := range l.lines {
		if size += len(line); len(lines) > 0 && (len(lines) == maxLogEvent || size > maxLogBytes) {
			break
		}
		lines = append(lines, line)
	}
	return l.from, lines
}

// told takes out the n first lines.
func (l *jobLog) told(n int) {
	l.from += n
	l.lines = l.lines[n:]
}
