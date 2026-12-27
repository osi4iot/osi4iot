package form

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"

	tea "github.com/charmbracelet/bubbletea"
)

type pickerItem struct {
	name   string
	value  string // the path, or the choice
	dir    bool
	detail string
}

// picker is a list with a filter that is typed: that of a long choice, or
// the files of a folder.
type picker struct {
	key    string // the field it answers
	title  string
	filter string
	cursor int
	items  []pickerItem

	// files
	files    bool
	dir      string // "" is the list of drives of Windows
	exts     []string
	allFiles bool
	err      error
}

func newChoicePicker(f field, current string) *picker {
	p := &picker{key: f.key, title: f.label}
	for i, c := range f.choices {
		p.items = append(p.items, pickerItem{name: c, value: c})
		if c == current {
			p.cursor = i
		}
	}
	return p
}

// newFilePicker opens at the folder of the current answer, at the last one
// used, or at the user's home.
func newFilePicker(f field, current, lastDir string) *picker {
	p := &picker{key: f.key, title: f.label, files: true, exts: f.exts}
	start := "."
	candidates := []string{lastDir, userHome()}
	if current != "" {
		candidates = append([]string{filepath.Dir(expandPath(current))}, candidates...)
	}
	for _, dir := range candidates {
		if info, err := os.Stat(dir); err == nil && info.IsDir() {
			start = dir
			break
		}
	}
	if abs, err := filepath.Abs(start); err == nil {
		start = abs
	}
	p.open(start, filepath.Base(expandPath(current)))
	return p
}

// open reads a folder and leaves the cursor on the entry called selected.
func (p *picker) open(dir, selected string) {
	if dir == "" {
		p.dir, p.items, p.filter, p.cursor, p.err = "", drives(), "", 0, nil
		return
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		p.err = err
		return // the folder shown stays
	}
	p.dir, p.items, p.filter, p.cursor, p.err = dir, nil, "", 0, nil
	for _, e := range entries {
		path := filepath.Join(dir, e.Name())
		info, err := os.Stat(path) // follows the links
		if err != nil {
			continue
		}
		item := pickerItem{name: e.Name(), value: path, dir: info.IsDir()}
		if !item.dir {
			if !info.Mode().IsRegular() {
				continue
			}
			item.detail = fmt.Sprintf("%s  %s", fileSize(info.Size()), info.ModTime().Format("2006-01-02"))
		}
		p.items = append(p.items, item)
	}
	slices.SortStableFunc(p.items, func(a, b pickerItem) int {
		if a.dir != b.dir {
			if a.dir {
				return -1
			}
			return 1
		}
		return strings.Compare(strings.ToLower(a.name), strings.ToLower(b.name))
	})
	for i, item := range p.shown() {
		if item.name == selected {
			p.cursor = i
		}
	}
}

func drives() []pickerItem {
	var items []pickerItem
	for c := 'A'; c <= 'Z'; c++ {
		root := string(c) + `:\`
		if _, err := os.Stat(root); err == nil {
			items = append(items, pickerItem{name: root, value: root, dir: true})
		}
	}
	return items
}

func (p *picker) up() {
	if p.dir == "" {
		return
	}
	parent := filepath.Dir(p.dir)
	if parent != p.dir {
		p.open(parent, filepath.Base(p.dir))
	} else if runtime.GOOS == "windows" {
		p.open("", "")
	}
}

// shown are the items that match the filter. The hidden files are only
// shown when it starts with a dot.
func (p *picker) shown() []pickerItem {
	filter := strings.ToLower(p.filter)
	var items []pickerItem
	for _, item := range p.items {
		name := strings.ToLower(item.name)
		if !strings.Contains(name, filter) {
			continue
		}
		if p.files {
			if strings.HasPrefix(name, ".") && !strings.HasPrefix(filter, ".") {
				continue
			}
			if !item.dir && !p.allFiles && !slices.Contains(p.exts, extension(name)) {
				continue
			}
		}
		items = append(items, item)
	}
	return items
}

// extension of a file in lower case; that of a hidden one such as ".key" is none.
func extension(name string) string {
	return strings.ToLower(filepath.Ext(strings.TrimPrefix(name, ".")))
}

// update handles a key. done closes the picker; value is what was chosen,
// or "" when it was left.
func (p *picker) update(msg tea.KeyMsg, page int) (value string, done bool) {
	shown := p.shown()
	move := func(by int) { p.cursor = max(0, min(len(shown)-1, p.cursor+by)) }
	switch msg.Type {
	case tea.KeyEsc:
		return "", true
	case tea.KeyUp, tea.KeyShiftTab:
		move(-1)
	case tea.KeyDown, tea.KeyTab:
		move(1)
	case tea.KeyPgUp:
		move(-page)
	case tea.KeyPgDown:
		move(page)
	case tea.KeyHome:
		p.cursor = 0
	case tea.KeyEnd:
		move(len(shown))
	case tea.KeyLeft:
		if p.files {
			p.up()
		}
	case tea.KeyRight:
		if p.files && p.cursor < len(shown) && shown[p.cursor].dir {
			p.open(shown[p.cursor].value, "")
		}
	case tea.KeyEnter:
		if p.cursor < len(shown) {
			if item := shown[p.cursor]; item.dir {
				p.open(item.value, "")
			} else {
				return item.value, true
			}
		}
	case tea.KeyCtrlA:
		p.allFiles = !p.allFiles
		p.cursor = 0
	case tea.KeyBackspace:
		if r := []rune(p.filter); len(r) > 0 {
			p.filter, p.cursor = string(r[:len(r)-1]), 0
		} else if p.files {
			p.up()
		}
	case tea.KeyRunes, tea.KeySpace:
		p.filter, p.cursor = p.filter+string(msg.Runes), 0
	}
	return "", false
}

func fileSize(n int64) string {
	switch {
	case n < 1<<10:
		return fmt.Sprintf("%d B", n)
	case n < 1<<20:
		return fmt.Sprintf("%.1f KB", float64(n)/(1<<10))
	case n < 1<<30:
		return fmt.Sprintf("%.1f MB", float64(n)/(1<<20))
	}
	return fmt.Sprintf("%.1f GB", float64(n)/(1<<30))
}
