// Package form is the wizard of `osi4iot create`: it asks for what a new
// platform needs, step by step, and defines the platform with it.
package form

import (
	"fmt"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"time"
	_ "time/tzdata" // the time zones, which Windows does not have

	"github.com/charmbracelet/bubbles/textinput"
	tea "github.com/charmbracelet/bubbletea"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/data"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/types"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/utils"
	"github.com/osi4iot/osi4iot/utils/osi4iot/ui/validation"
)

// CreatePlatform asks for the platform's data and writes its state file.
// The platform's state is Initiating if it was confirmed.
func CreatePlatform() error {
	w := newWizard(data.GetData())
	w.theme = detectTheme()
	for {
		if _, err := tea.NewProgram(w, tea.WithAltScreen()).Run(); err != nil {
			return fmt.Errorf("the form could not be shown (does it run in a terminal?): %w", err)
		}
		if !w.confirmed {
			fmt.Println("The platform was not created.")
			return nil
		}
		err := createPlatform(w)
		if err == nil {
			data.SetPlatformState(data.Initiating)
			fmt.Println("Platform defined in osi4iot_state.json. Starting it...")
			return nil
		}
		// back to the form, with everything that was answered
		w.confirmed, w.notice = false, "Error "+err.Error()
	}
}

// where the focus is, when it is not on a field
const (
	focusBack   = "@back"
	focusNext   = "@next"
	focusCreate = "@create"
	focusEdit   = "@edit:" // of a step, in the review
)

type wizard struct {
	pd      *types.PlatformData
	answers map[string]string // those given; the others have their default

	stepID     string
	focus      string
	option     int // highlighted in the focused choice
	input      textinput.Model
	picker     *picker
	lastDir    string
	fromReview bool
	quitting   bool
	confirmed  bool
	notice     string

	reached  map[string]bool   // steps already visited
	shownErr map[string]bool   // fields whose error is told
	remote   map[string]string // errors of the last connection, by field
	verified map[string]string // answers with which a step's connection went well

	// what the checks say of the answers, kept until a key changes them
	errs  map[string]string
	notes map[string]string

	lastKey time.Time // on a file: see pasteKey

	busy    string
	busySeq int
	spin    int

	width, height int
	scroll        int
	theme         theme
}

func newWizard(pd *types.PlatformData) *wizard {
	w := &wizard{
		pd: pd, answers: storedAnswers(pd), stepID: stepPlatform,
		reached: map[string]bool{}, shownErr: map[string]bool{}, remote: map[string]string{}, verified: map[string]string{},
		theme: newTheme(true, true), width: 80, height: 24,
	}
	w.goTo(stepPlatform)
	return w
}

func (w *wizard) get(key string) string {
	if v, ok := w.answers[key]; ok {
		return v
	}
	return w.defaultAnswer(key)
}

func (w *wizard) step() step {
	steps := w.steps()
	if i := stepIndex(steps, w.stepID); i >= 0 {
		return steps[i]
	}
	return steps[0]
}

func stepIndex(steps []step, id string) int {
	return slices.IndexFunc(steps, func(s step) bool { return s.id == id })
}

func (w *wizard) focusedField() (field, bool) {
	for _, f := range w.step().fields {
		if f.key == w.focus {
			return f, true
		}
	}
	return field{}, false
}

// ── checks ──

func (w *wizard) checkField(f field) (note, problem string) {
	value := w.get(f.key)
	if ok, msg := validation.Run(value, f.label, f.rules, nil); !ok {
		return "", strings.TrimPrefix(strings.TrimPrefix(msg, "Error: "), "'"+f.label+"' ")
	}
	if f.kind == choiceKind && !slices.Contains(f.choices, value) {
		return "", "choose one of the options"
	}
	if f.check != nil {
		note, err := f.check(w, value)
		if err != nil {
			return "", err.Error()
		}
		return note, w.remote[f.key]
	}
	return "", w.remote[f.key]
}

// refresh checks every answer again. Only after a key, not at each blink.
func (w *wizard) refresh() {
	w.errs, w.notes = map[string]string{}, map[string]string{}
	for _, s := range w.steps() {
		for _, f := range s.fields {
			note, problem := w.checkField(f)
			if problem != "" {
				w.errs[f.key] = problem
			} else if note != "" {
				w.notes[f.key] = note
			}
		}
	}
}

// problem is the first field of a step with an error, or what it lacks.
func (w *wizard) problem(s step) (key, text string) {
	for _, f := range s.fields {
		if e := w.errs[f.key]; e != "" {
			return f.key, f.label + ": " + e
		}
	}
	if w.connects(s) && w.verified[s.id] != w.fingerprint(s) {
		return focusNext, "to be checked: open it and continue"
	}
	return "", ""
}

// connects says whether going on from a step needs the network.
func (w *wizard) connects(s step) bool {
	switch s.id {
	case stepNodes:
		return w.get("DEPLOYMENT_LOCATION") == onPremise
	case stepStorage:
		return w.get("S3_BUCKET_TYPE") == utils.S3BucketTypeAWS
	}
	return false
}

func (w *wizard) fingerprint(s step) string {
	var b strings.Builder
	for _, f := range s.fields {
		fmt.Fprintf(&b, "%q=%q ", f.key, w.get(f.key))
	}
	return b.String()
}

// ── moving ──

func (w *wizard) focusOrder(s step) []string {
	var order []string
	if s.id == stepReview {
		for _, other := range w.steps() {
			if other.id != stepReview {
				order = append(order, focusEdit+other.id)
			}
		}
		return append(order, focusCreate, focusBack)
	}
	for _, f := range s.fields {
		order = append(order, f.key)
	}
	// going on comes first: it is where Enter leads from the last field
	order = append(order, focusNext)
	if s.id != stepPlatform && !w.fromReview {
		order = append(order, focusBack)
	}
	return order
}

func (w *wizard) goTo(id string) tea.Cmd {
	w.stepID, w.scroll = id, 0
	w.reached[id] = true
	w.refresh()
	s := w.step()
	first := w.focusOrder(s)[0]
	switch id {
	case stepAdvanced:
		first = focusNext
	case stepReview:
		first = focusCreate
	}
	return w.setFocus(first)
}

func (w *wizard) setFocus(key string) tea.Cmd {
	w.focus = key
	f, ok := w.focusedField()
	if !ok {
		return nil
	}
	if f.kind == choiceKind {
		w.option = max(0, slices.Index(f.choices, w.get(key)))
		return nil
	}
	w.input = textinput.New()
	w.input.Prompt = ""
	w.input.Cursor.Style = w.theme.reverse
	if f.kind == passwordKind {
		w.input.EchoMode = textinput.EchoPassword
		w.input.EchoCharacter = w.theme.mask
	}
	if !isPasted(w.get(key)) {
		w.input.SetValue(w.get(key))
	}
	w.input.CursorEnd()
	return w.input.Focus()
}

func (w *wizard) move(by int) tea.Cmd {
	if _, ok := w.focusedField(); ok && w.get(w.focus) != "" {
		w.shownErr[w.focus] = true
	}
	order := w.focusOrder(w.step())
	i := slices.Index(order, w.focus) + by
	return w.setFocus(order[max(0, min(len(order)-1, i))])
}

func (w *wizard) next() tea.Cmd {
	s := w.step()
	for _, f := range s.fields {
		delete(w.remote, f.key)
		w.shownErr[f.key] = true
	}
	w.refresh()
	for _, f := range s.fields {
		if w.errs[f.key] != "" {
			return w.setFocus(f.key)
		}
	}
	if w.connects(s) && w.verified[s.id] != w.fingerprint(s) {
		return w.connect(s)
	}
	return w.advance()
}

func (w *wizard) advance() tea.Cmd {
	if w.fromReview {
		w.fromReview = false
		return w.goTo(stepReview)
	}
	steps := w.steps()
	return w.goTo(steps[min(len(steps)-1, stepIndex(steps, w.stepID)+1)].id)
}

func (w *wizard) back() tea.Cmd {
	if w.fromReview {
		w.fromReview = false
		return w.goTo(stepReview)
	}
	steps := w.steps()
	return w.goTo(steps[max(0, stepIndex(steps, w.stepID)-1)].id)
}

func (w *wizard) create() tea.Cmd {
	for _, s := range w.steps() {
		if key, text := w.problem(s); key != "" {
			w.notice = s.title + ": " + text
			return w.setFocus(focusEdit + s.id)
		}
	}
	w.confirmed = true
	return tea.Quit
}

// ── what needs the network ──

type connectedMsg struct {
	seq         int
	stepID      string
	fingerprint string
	errs        map[string]string
}

type spinMsg struct{ seq int }

func (w *wizard) spinTick() tea.Cmd {
	seq := w.busySeq
	return tea.Tick(120*time.Millisecond, func(time.Time) tea.Msg { return spinMsg{seq} })
}

func (w *wizard) connect(s step) tea.Cmd {
	w.busySeq++
	msg := connectedMsg{seq: w.busySeq, stepID: s.id, fingerprint: w.fingerprint(s)}
	var work func() map[string]string
	switch s.id {
	case stepNodes:
		w.busy = "Installing the platform's SSH key on the nodes"
		nodes := make([]types.NodeData, w.numNodes())
		for i := range nodes {
			w.setNode(i+1, &nodes[i])
		}
		pd := w.pd
		work = func() map[string]string { return copyKeyInNodes(pd, nodes) }
	case stepStorage:
		w.busy = "Checking the bucket name in AWS"
		bucket := w.get("S3_BUCKET_NAME")
		work = func() map[string]string {
			ok, problem := validation.Run(bucket, "Bucket name", []string{"s3BucketName"}, map[string]string{"s3BucketType": utils.S3BucketTypeAWS})
			if ok {
				return nil
			}
			return map[string]string{"S3_BUCKET_NAME": problem}
		}
	}
	return tea.Batch(w.spinTick(), func() tea.Msg {
		msg.errs = work()
		return msg
	})
}

// one at a time: leaving a connection does not stop it
var keyPairMutex sync.Mutex

func copyKeyInNodes(pd *types.PlatformData, nodes []types.NodeData) map[string]string {
	keyPairMutex.Lock()
	defer keyPairMutex.Unlock()
	if err := utils.CreateKeyPair(pd); err != nil {
		return map[string]string{nodeKey(1, "Password"): "the platform's SSH key could not be made: " + err.Error()}
	}
	results := make([]error, len(nodes))
	var wg sync.WaitGroup
	for i, node := range nodes {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if local, err := utils.IsHostIP(node.NodeIP); err != nil || local {
				results[i] = err
				return
			}
			results[i] = utils.CopyKeyInNode(node, pd.PlatformInfo.SshPubKey, pd.PlatformInfo.SshPrivKey)
		}()
	}
	wg.Wait()
	errs := map[string]string{}
	for i, err := range results {
		if err != nil {
			errs[nodeKey(i+1, "Password")] = "the key could not be installed: " + err.Error()
		}
	}
	return errs
}

// ── bubbletea ──

func (w *wizard) Init() tea.Cmd { return textinput.Blink }

func (w *wizard) Update(msg tea.Msg) (tea.Model, tea.Cmd) {
	switch msg := msg.(type) {
	case tea.WindowSizeMsg:
		w.width, w.height = msg.Width, msg.Height
		return w, nil
	case spinMsg:
		if w.busy == "" || msg.seq != w.busySeq {
			return w, nil
		}
		w.spin++
		return w, w.spinTick()
	case connectedMsg:
		if w.busy == "" || msg.seq != w.busySeq {
			return w, nil // it was left
		}
		w.busy = ""
		if len(msg.errs) == 0 {
			w.verified[msg.stepID] = msg.fingerprint
			return w, w.advance()
		}
		w.remote = msg.errs
		w.refresh()
		for _, f := range w.step().fields {
			if w.errs[f.key] != "" {
				return w, w.setFocus(f.key)
			}
		}
		return w, nil
	case tea.KeyMsg:
		return w, w.key(fixKey(msg, runtime.GOOS))
	}
	// the blinking of the cursor, and what Ctrl+V reads from the clipboard
	f, isField := w.focusedField()
	before := w.input.Value()
	var cmd tea.Cmd
	w.input, cmd = w.input.Update(msg)
	if isField && f.kind != choiceKind {
		w.inputChanged(f, before)
	}
	return w, cmd
}

// fixKey undoes what some consoles do to a key: on Windows the characters
// typed with AltGr (@, #, [, {...) arrive with Alt pressed. What is pasted
// comes without the line break it often ends with.
func fixKey(msg tea.KeyMsg, goos string) tea.KeyMsg {
	if goos == "windows" && msg.Alt {
		if msg.Type == tea.KeyCtrlAt {
			return tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{'@'}}
		}
		if msg.Type == tea.KeyRunes {
			msg.Alt = false
			if len(msg.Runes) == 1 && msg.Runes[0] == 0 {
				msg.Runes = nil
			}
		}
	}
	if msg.Paste {
		msg.Runes = []rune(strings.TrimSpace(string(msg.Runes)))
		msg.Paste = false
	}
	return msg
}

func (w *wizard) key(msg tea.KeyMsg) tea.Cmd {
	if w.quitting {
		switch {
		case msg.Type == tea.KeyCtrlC, msg.Type == tea.KeyCtrlQ, strings.EqualFold(msg.String(), "y"):
			return tea.Quit
		}
		w.quitting = false
		return nil
	}
	switch msg.Type {
	case tea.KeyCtrlC, tea.KeyCtrlQ, tea.KeyCtrlD:
		w.quitting = true
		return nil
	}
	if w.busy != "" {
		if msg.Type == tea.KeyEsc {
			w.busy = ""
		}
		return nil
	}
	w.notice = ""

	if w.picker != nil {
		value, done := w.picker.update(msg, max(1, w.height-8))
		if !done {
			return nil
		}
		p := w.picker
		w.picker = nil
		if value == "" {
			return nil
		}
		if p.files {
			w.lastDir = filepath.Dir(value)
			value = shortPath(value)
		}
		w.answer(p.key, value)
		w.shownErr[p.key] = true
		if w.errs[p.key] != "" {
			return w.setFocus(p.key)
		}
		return w.move(1)
	}

	f, isField := w.focusedField()
	switch msg.Type {
	case tea.KeyTab:
		return w.move(1)
	case tea.KeyShiftTab:
		return w.move(-1)
	case tea.KeyPgDown:
		if w.stepID == stepReview {
			return nil
		}
		return w.next()
	case tea.KeyPgUp:
		return w.back()
	}
	if !isField {
		return w.buttonKey(msg)
	}

	if f.kind == choiceKind && len(f.choices) <= longChoice {
		switch msg.Type {
		case tea.KeyUp:
			if w.option > 0 {
				w.option--
				return nil
			}
			return w.move(-1)
		case tea.KeyDown:
			if w.option < len(f.choices)-1 {
				w.option++
				return nil
			}
			return w.move(1)
		case tea.KeySpace:
			w.answer(f.key, f.choices[w.option])
		case tea.KeyEnter:
			w.answer(f.key, f.choices[w.option])
			w.shownErr[f.key] = true
			return w.move(1)
		}
		return nil
	}

	if f.kind == fileKind && w.pasteKey(f, msg) {
		return nil
	}
	switch msg.Type {
	case tea.KeyUp:
		return w.move(-1)
	case tea.KeyDown:
		return w.move(1)
	}
	if f.kind == choiceKind {
		if msg.Type == tea.KeyEnter || msg.Type == tea.KeySpace {
			w.picker = newChoicePicker(f, w.get(f.key))
		}
		return nil
	}
	if f.kind == fileKind && (msg.Type == tea.KeyCtrlO || msg.Type == tea.KeyEnter && w.errs[f.key] != "") {
		w.picker = newFilePicker(f, w.answerPath(f.key), w.lastDir)
		return nil
	}
	if msg.Type == tea.KeyEnter {
		w.shownErr[f.key] = true
		if w.errs[f.key] != "" {
			return nil
		}
		return w.move(1)
	}
	var cmd tea.Cmd
	before := w.input.Value()
	w.input, cmd = w.input.Update(msg)
	w.inputChanged(f, before)
	return cmd
}

// answer stores an answer. Those of the network are about the one before.
func (w *wizard) answer(key, value string) {
	w.answers[key] = value
	delete(w.remote, key)
	w.refresh()
}

func (w *wizard) buttonKey(msg tea.KeyMsg) tea.Cmd {
	switch msg.Type {
	case tea.KeyUp, tea.KeyLeft:
		return w.move(-1)
	case tea.KeyDown, tea.KeyRight:
		return w.move(1)
	case tea.KeyEnter, tea.KeySpace:
		switch {
		case w.focus == focusBack:
			return w.back()
		case w.focus == focusNext:
			return w.next()
		case w.focus == focusCreate:
			return w.create()
		case strings.HasPrefix(w.focus, focusEdit):
			w.fromReview = true
			cmd := w.goTo(strings.TrimPrefix(w.focus, focusEdit))
			for _, f := range w.step().fields {
				w.shownErr[f.key] = true
			}
			if key, _ := w.problem(w.step()); key != "" {
				return w.setFocus(key)
			}
			return cmd
		}
	}
	return nil
}
