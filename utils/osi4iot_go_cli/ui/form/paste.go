package form

import (
	"fmt"
	"regexp"
	"strings"
	"time"

	tea "github.com/charmbracelet/bubbletea"
)

// The answer of a file can be its text (PEM) instead of its path: pasted
// from an email or from the page of the CA. It is kept as the answer, and
// it is never drawn.

const pemBegin = "-----BEGIN "

var pemBlock = regexp.MustCompile(`(?s)-----BEGIN ([A-Z0-9 ]+)-----(.*?)-----END ([A-Z0-9 ]+)-----`)

func isPasted(answer string) bool { return strings.Contains(answer, pemBegin) }

// pastedPEM is the text pasted with its lines as they were: some consoles
// give spaces instead of the line breaks. Only its blocks are kept.
func pastedPEM(text string) []byte {
	var b strings.Builder
	for _, m := range pemBlock.FindAllStringSubmatch(text, -1) {
		if m[1] != m[3] {
			continue
		}
		body := strings.TrimSpace(strings.ReplaceAll(strings.ReplaceAll(m[2], "\r\n", "\n"), "\r", "\n"))
		if !strings.Contains(body, ":") { // the old encrypted keys have headers
			body = strings.Join(strings.Fields(body), "\n")
		}
		fmt.Fprintf(&b, "-----BEGIN %s-----\n%s\n-----END %s-----\n", m[1], body, m[1])
	}
	return []byte(b.String())
}

func pastedName(text string) string {
	if n := len(pemBlock.FindAllString(text, -1)); n > 1 {
		return fmt.Sprintf("Pasted text (%d blocks)", n)
	}
	return "Pasted text"
}

// answerPath is the path of a file, or "" when its text was pasted.
func (w *wizard) answerPath(key string) string {
	if answer := w.get(key); answer != "" && !isPasted(answer) {
		return expandPath(answer)
	}
	return ""
}

// nobody types this fast: the console gives what is pasted as if it was typed
const pasteGap = 40 * time.Millisecond

// pasteKey handles the keys of a file that are part of a pasted text, or
// that change one. False: it is an ordinary key.
func (w *wizard) pasteKey(f field, msg tea.KeyMsg) bool {
	now := time.Now()
	fast := now.Sub(w.lastKey) < pasteGap
	w.lastKey = now
	text := string(msg.Runes)
	pasted := isPasted(w.get(f.key))

	switch {
	case msg.Type == tea.KeyRunes && isPasted(text):
		if pasted && fast {
			text = w.answers[f.key] + text
		}
		w.answer(f.key, strings.TrimSpace(text))
		w.shownErr[f.key] = true
		return true
	case !pasted:
		return false
	}

	more := ""
	switch msg.Type {
	case tea.KeyRunes, tea.KeySpace:
		more = text
	case tea.KeyEnter, tea.KeyCtrlJ:
		more = "\n"
	case tea.KeyBackspace, tea.KeyDelete, tea.KeyCtrlU:
		w.answer(f.key, "")
		w.input.SetValue("")
		return true
	default:
		return false
	}
	if !fast {
		return msg.Type != tea.KeyEnter // a key on its own changes nothing
	}
	w.answers[f.key] += more
	if strings.HasSuffix(more, "-") || more == "\n" { // not at each letter
		w.refresh()
	}
	return true
}

// inputChanged stores what the input has now.
func (w *wizard) inputChanged(f field, before string) {
	value := w.input.Value()
	if value == before {
		return
	}
	if f.kind != passwordKind {
		value = strings.TrimSpace(value)
	}
	w.answer(f.key, value)
	if f.kind == fileKind && isPasted(value) {
		w.input.SetValue("")
		w.shownErr[f.key] = true
	}
}
