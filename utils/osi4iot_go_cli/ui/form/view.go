package form

import (
	"fmt"
	"os"
	"runtime"
	"slices"
	"strings"

	"github.com/charmbracelet/lipgloss"
	"github.com/charmbracelet/x/ansi"
	"github.com/muesli/termenv"
)

const (
	longChoice   = 6  // more options than these open a list
	sidebarWidth = 18 // the names of the steps
	twoColumns   = 76 // narrower, the steps are not at the side
	maxWidth     = 112
	labelWidth   = 30
	minWidth     = 40
	minHeight    = 12
)

// theme is how the form is drawn: with basic colours, that every console
// has and follow its own light or dark ones, and with plain
// ASCII signs where the others may not be in the font.
type theme struct {
	title, accent, ok, bad, dim, reverse, button lipgloss.Style

	pointer, done, wrong, on, off, sep, more, line, ellipsis string
	mask                                                     rune
	spinner                                                  []string
}

func newTheme(unicode, color bool) theme {
	t := theme{
		title: lipgloss.NewStyle().Bold(true), accent: lipgloss.NewStyle().Bold(true), ok: lipgloss.NewStyle(), bad: lipgloss.NewStyle().Bold(true),
		dim: lipgloss.NewStyle(), reverse: lipgloss.NewStyle().Reverse(true), button: lipgloss.NewStyle().Reverse(true).Bold(true),
		pointer: ">", done: "+", wrong: "!", on: "(*)", off: "( )", sep: "|", more: "...", line: "-", ellipsis: "...", mask: '*',
		spinner: []string{"|", "/", "-", `\`},
	}
	if unicode {
		t.pointer, t.done, t.wrong, t.on, t.off, t.sep, t.more, t.line, t.ellipsis, t.mask = "▸", "✓", "✗", "(•)", "( )", "│", "⋯", "─", "…", '•'
		t.spinner = []string{"⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"}
	}
	if color {
		t.accent = t.accent.Foreground(lipgloss.Color("6"))
		t.ok = t.ok.Foreground(lipgloss.Color("2"))
		t.bad = t.bad.Foreground(lipgloss.Color("1"))
		// a grey that reads well on the background of the console: that of
		// the 16 colours is often too dark
		t.dim = t.dim.Foreground(lipgloss.AdaptiveColor{Light: "241", Dark: "248"})
	}
	return t
}

func detectTheme() theme {
	color := os.Getenv("NO_COLOR") == ""
	if !color && lipgloss.ColorProfile() == termenv.Ascii {
		// no colours, but the cursor and the buttons still need the reverse
		lipgloss.SetColorProfile(termenv.ANSI)
	}
	return newTheme(hasUnicode(runtime.GOOS, os.Getenv), color)
}

// hasUnicode: whether the console draws more than ASCII. The old console
// of Windows and the text consoles of Linux have few signs.
func hasUnicode(goos string, env func(string) string) bool {
	if env("OSI4IOT_ASCII") != "" {
		return false
	}
	if goos == "windows" {
		return env("WT_SESSION") != "" || env("TERM_PROGRAM") != "" || env("ConEmuANSI") == "ON"
	}
	if term := env("TERM"); term == "linux" || term == "dumb" || strings.HasPrefix(term, "vt") {
		return false
	}
	for _, name := range []string{"LC_ALL", "LC_CTYPE", "LANG"} {
		if v := strings.ToLower(env(name)); v != "" {
			return strings.Contains(v, "utf-8") || strings.Contains(v, "utf8")
		}
	}
	return true
}

func (w *wizard) cut(s string, width int) string {
	return ansi.Truncate(s, max(0, width), w.theme.ellipsis)
}

func wrap(s string, width int) []string {
	return strings.Split(ansi.Wrap(s, max(8, width), ""), "\n")
}

func (w *wizard) View() string {
	if w.width < minWidth || w.height < minHeight {
		return w.cut(fmt.Sprintf("Make the window larger (%dx%d)", minWidth, minHeight), w.width)
	}
	t := w.theme
	total := min(w.width-1, maxWidth)
	steps := w.steps()
	at := stepIndex(steps, w.stepID)

	// header
	left := " " + t.accent.Render("OSI4IOT") + "  " + t.title.Render("New platform")
	right := t.dim.Render(fmt.Sprintf("Step %d of %d", at+1, len(steps)))
	header := left + strings.Repeat(" ", max(1, total-lipgloss.Width(left)-lipgloss.Width(right))) + right
	rule := t.dim.Render(strings.Repeat(t.line, total))

	bodyHeight := w.height - 5
	side := w.width >= twoColumns
	width := total - 2
	if side {
		width = total - sidebarWidth - 5
	}

	var content []string
	start, end := 0, 0
	switch {
	case w.picker != nil:
		content = w.pickerLines(width, bodyHeight)
	default:
		content, start, end = w.stepLines(steps[at], width)
	}
	content = w.window(content, start, end, bodyHeight)

	var b strings.Builder
	b.WriteString(w.cut(header, total) + "\n" + rule + "\n")
	for i := range bodyHeight {
		line := ""
		if i < len(content) {
			line = content[i]
		}
		if side {
			name := ""
			if i < len(steps) {
				name = w.sidebarLine(steps[i])
			}
			b.WriteString(" " + name + strings.Repeat(" ", max(0, sidebarWidth-lipgloss.Width(name))) + " " + t.dim.Render(t.sep) + " ")
		} else {
			b.WriteString(" ")
		}
		b.WriteString(w.cut(line, width) + "\n")
	}
	b.WriteString(rule + "\n")
	b.WriteString(" " + w.cut(w.statusLine(), total-1) + "\n")
	b.WriteString(" " + w.cut(t.dim.Render(w.keysLine()), total-1))
	return b.String()
}

func (w *wizard) sidebarLine(s step) string {
	t := w.theme
	mark, style := " ", t.dim
	if w.reached[s.id] && s.id != stepReview {
		mark, style = t.ok.Render(t.done), lipgloss.NewStyle()
		if key, _ := w.problem(s); key != "" {
			mark = " "
			if s.id != w.stepID {
				mark = t.bad.Render(t.wrong)
			}
		}
	}
	if s.id == w.stepID {
		mark, style = t.accent.Render(t.pointer), t.accent
	}
	return mark + " " + style.Render(s.title)
}

// window keeps the lines that fit, with the focused ones (start to end) in sight.
func (w *wizard) window(lines []string, start, end, height int) []string {
	if len(lines) <= height {
		w.scroll = 0
		return lines
	}
	room := height - 2 // the first and last lines say that there is more
	if end-w.scroll > room {
		w.scroll = end - room
	}
	if start < w.scroll {
		w.scroll = start
	}
	w.scroll = max(0, min(w.scroll, len(lines)-room))
	more := func(shown bool) string {
		if shown {
			return w.theme.dim.Render(w.theme.more)
		}
		return ""
	}
	out := []string{more(w.scroll > 0)}
	out = append(out, lines[w.scroll:w.scroll+room]...)
	return append(out, more(w.scroll+room < len(lines)))
}

func (w *wizard) stepLines(s step, width int) (lines []string, start, end int) {
	t := w.theme
	lines = append(lines, t.title.Render(s.title))
	if s.intro != "" {
		for _, l := range wrap(s.intro, width) {
			lines = append(lines, t.dim.Render(l))
		}
	}
	lines = append(lines, "")
	focusLines := func(from int) {
		start, end = from, len(lines)
	}

	if s.id == stepReview {
		for _, other := range w.steps() {
			if other.id == stepReview {
				continue
			}
			from := len(lines)
			lines = append(lines, w.reviewLines(other, width)...)
			if w.focus == focusEdit+other.id {
				focusLines(from)
			}
			lines = append(lines, "")
		}
	}
	column := 0
	for _, f := range s.fields {
		column = max(column, min(labelWidth, lipgloss.Width(f.label)))
	}
	for i, f := range s.fields {
		from := len(lines)
		if f.group != "" {
			if i > 0 {
				lines = append(lines, "")
			}
			lines = append(lines, "  "+t.title.Render(f.group))
		}
		lines = append(lines, w.fieldLines(f, column, width)...)
		if f.key == w.focus {
			focusLines(from)
			if i == 0 && end <= w.height-7 { // with the title, if it fits
				start = 0
			}
		}
	}

	next := "Continue"
	nextFocus := focusNext
	if s.id == stepReview {
		next, nextFocus = "Create the platform", focusCreate
	} else if w.fromReview {
		next = "Back to the review"
	}
	button := func(text, key string) string {
		if w.focus == key {
			return t.pointer + t.button.Render(" "+text+" ")
		}
		return " [" + text + "]"
	}
	if s.id != stepReview {
		lines = append(lines, "")
	}
	buttons := " " + button(next, nextFocus)
	if s.id != stepPlatform && !w.fromReview {
		buttons += "  " + button("Back", focusBack)
	}
	lines = append(lines, buttons)
	if strings.HasPrefix(w.focus, "@") && !strings.HasPrefix(w.focus, focusEdit) {
		focusLines(len(lines) - 1)
	}
	return lines, start, end
}

// display is an answer as it is read.
func (w *wizard) display(f field) string {
	value := w.get(f.key)
	if f.kind == passwordKind && value != "" {
		return strings.Repeat(string(w.theme.mask), 8) // not its length
	}
	if f.kind == fileKind && isPasted(value) {
		return pastedName(value)
	}
	return choiceName(value)
}

func (w *wizard) fieldLines(f field, column, width int) []string {
	t := w.theme
	focused := f.key == w.focus
	stacked := width < column+20
	valueWidth := width - 4 - column
	if stacked {
		column, valueWidth = 2, width-6
	}

	pointer, label := "  ", f.label
	if focused {
		pointer, label = t.accent.Render(t.pointer)+" ", t.accent.Render(f.label)
	}
	value := w.display(f)
	list := f.kind == choiceKind && len(f.choices) > longChoice
	switch {
	case focused && f.kind == fileKind && isPasted(w.get(f.key)):
		value = t.accent.Render(value)
	case focused && f.kind != choiceKind:
		// one place more than the text, for the cursor
		w.input.Width = max(4, valueWidth-1)
		value = w.input.View()
	case value == "" && (f.kind == fileKind && !slices.Contains(f.rules, "required")):
		value = t.dim.Render("none")
	case value == "":
		value = t.dim.Render(t.line)
	}

	var lines []string
	if stacked {
		lines = []string{pointer + label, "    " + value}
	} else {
		lines = []string{pointer + label + strings.Repeat(" ", max(0, column-lipgloss.Width(label))) + "  " + value}
	}
	indent := strings.Repeat(" ", column+4)
	textIndent, textWidth := indent, valueWidth
	if valueWidth < 44 { // the texts, under the label
		textIndent, textWidth = "    ", width-4
	}
	add := func(style lipgloss.Style, prefix, text string) {
		for i, l := range wrap(text, textWidth-lipgloss.Width(prefix)) {
			if i > 0 {
				prefix = strings.Repeat(" ", lipgloss.Width(prefix))
			}
			lines = append(lines, textIndent+style.Render(prefix+l))
		}
	}

	if focused && f.kind == choiceKind && !list {
		lines[len(lines)-1] = pointer + label
		if stacked {
			lines = lines[:1]
		}
		for i, c := range f.choices {
			mark := t.off
			if c == w.get(f.key) {
				mark = t.on
			}
			text := mark + " " + choiceName(c)
			if i == w.option {
				text = t.reverse.Render(text)
			}
			if i == 0 && !stacked {
				lines[0] += strings.Repeat(" ", max(0, column-lipgloss.Width(label))) + "  " + text
				continue
			}
			lines = append(lines, indent+text)
		}
	}
	if focused {
		if f.help != "" {
			add(t.dim, "", f.help)
		}
		switch {
		case list:
			add(t.dim, "", "Enter opens the list")
		case f.kind == fileKind:
			if isPasted(w.get(f.key)) {
				add(t.dim, "", "Backspace removes it")
			} else {
				add(t.dim, "", "Ctrl+O looks for the file. Or paste its text or its path ("+pasteKeys(runtime.GOOS)+")")
			}
		}
	}
	if problem := w.errs[f.key]; problem != "" && (w.shownErr[f.key] || w.remote[f.key] != "") {
		add(t.bad, t.wrong+" ", problem)
	} else if note := w.notes[f.key]; note != "" && w.get(f.key) != "" {
		add(t.ok, t.done+" ", note)
	}
	return lines
}

func (w *wizard) reviewLines(s step, width int) []string {
	t := w.theme
	pointer, title := "  ", t.title.Render(s.title)
	if w.focus == focusEdit+s.id {
		pointer, title = t.accent.Render(t.pointer)+" ", t.button.Render(" "+s.title+" ")+t.dim.Render("  Enter changes it")
	}
	lines := []string{pointer + title}
	if key, problem := w.problem(s); key != "" {
		for _, l := range wrap(t.wrong+" "+problem, width-4) {
			lines = append(lines, "    "+t.bad.Render(l))
		}
	}
	column := min(labelWidth, width/2-2)
	for _, f := range s.fields {
		if f.key == retypedPassword {
			continue
		}
		label := f.label
		if f.group != "" && s.id == stepNodes {
			lines = append(lines, "    "+t.dim.Render(f.group))
		}
		label = w.cut(label, column)
		value := w.display(f)
		if value == "" {
			value = t.line
		}
		lines = append(lines, "    "+t.dim.Render(label)+strings.Repeat(" ", max(1, column+1-lipgloss.Width(label)))+value)
	}
	return lines
}

func (w *wizard) pickerLines(width, height int) []string {
	t, p := w.theme, w.picker
	lines := []string{t.title.Render(p.title)}
	if p.files {
		dir := shortPath(p.dir)
		if p.dir == "" {
			dir = "Drives"
		}
		if r := []rune(dir); len(r) > width-8 { // its end is what matters
			dir = t.ellipsis + string(r[len(r)-(width-8)+lipgloss.Width(t.ellipsis):])
		}
		lines = append(lines, "Folder: "+t.accent.Render(dir))
	}
	lines = append(lines, "Filter: "+p.filter+t.reverse.Render(" "), "")
	if p.err != nil {
		lines = append(lines, t.bad.Render(w.cut(t.wrong+" "+p.err.Error(), width)))
	}

	shown := p.shown()
	room := max(1, height-len(lines)-1)
	first := max(0, min(p.cursor-room/2, len(shown)-room))
	for i := first; i < len(shown) && i < first+room; i++ {
		item := shown[i]
		name := item.name
		if item.dir && !strings.HasSuffix(name, `\`) {
			name += "/"
		}
		nameWidth := width - 3
		if item.detail != "" && width > 50 {
			nameWidth -= 24
		}
		name = w.cut(name, nameWidth)
		line := name
		if item.detail != "" && width > 50 {
			line += strings.Repeat(" ", max(1, nameWidth-lipgloss.Width(name))) + fmt.Sprintf("%22s", item.detail)
		}
		switch {
		case i == p.cursor:
			line = t.accent.Render(t.pointer) + " " + t.reverse.Render(line)
		case item.dir:
			line = "  " + t.accent.Render(line)
		default:
			line = "  " + line
		}
		lines = append(lines, line)
	}
	if len(shown) == 0 {
		text := "Nothing matches"
		if p.files && p.filter == "" {
			text = "No files of this kind here (Ctrl+A shows all)"
		}
		lines = append(lines, "  "+t.dim.Render(text))
	}
	if len(shown) > room {
		lines = append(lines, "  "+t.dim.Render(fmt.Sprintf("%d of %d", p.cursor+1, len(shown))))
	}
	return lines
}

func (w *wizard) statusLine() string {
	t := w.theme
	switch {
	case w.quitting:
		return t.bad.Render("Leave without creating the platform? The answers are lost (y/N)")
	case w.busy != "":
		return t.accent.Render(t.spinner[w.spin%len(t.spinner)]+" "+w.busy) + t.dim.Render("  Esc stops waiting")
	case w.notice != "":
		return t.bad.Render(t.wrong + " " + strings.ReplaceAll(w.notice, "\n", " "))
	}
	return ""
}

func (w *wizard) keysLine() string {
	if w.picker != nil {
		if w.picker.files {
			return "Enter opens/chooses  Left: up a folder  Type to filter  Ctrl+A all the files  Esc"
		}
		return "Enter chooses  Type to filter  Esc"
	}
	f, ok := w.focusedField()
	if w.stepID == stepReview {
		return "Up/Down moves  Enter  PgUp: previous step  Ctrl+Q quits"
	}
	if ok && f.kind == choiceKind {
		return "Up/Down moves  Enter chooses  Tab: next  PgUp/PgDn: steps  Ctrl+Q quits"
	}
	return "Enter/Tab: next  Shift+Tab: back  PgUp/PgDn: steps  Ctrl+Q quits"
}

// pasteKeys are those with which the usual consoles paste.
func pasteKeys(goos string) string {
	switch goos {
	case "darwin":
		return "Cmd+V"
	case "windows":
		return "Ctrl+V or the right button"
	}
	return "Ctrl+Shift+V"
}
