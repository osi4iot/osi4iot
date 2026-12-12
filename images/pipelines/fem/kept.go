package fem

import (
	"crypto/sha256"
	"encoding/json"
	"sync"
	"time"
)

// A model that an AI agent solves is shown in the 3D viewer by a flow of the pipeline, whose Function node exports it
// again (fem.ToViewer, fem.ViewerUpdate, fem.SectionStresses) within the time limit of the scripts, a few seconds: a
// model of 20000 equations takes longer to solve. Solve with Options.KeepForViewer keeps its solution, without its
// matrix, for the exports of the same model in the next minutes (by the fingerprint of its JSON, the same from Go,
// from text or from a script): a script may make several (ViewerUpdate, then ToViewer, SectionStresses). They use it
// one at a time, as an export changes the system (a modal one puts each mode in it), and leaves it as it found it for
// the next one of the same model (the same analysis, so the same changes).

const (
	keptMax    = 2
	keptFor    = 2 * time.Minute
	keptValues = 10_000_000 // of the pieces of a system kept, at most (80 MB)
)

type keptRun struct {
	print [32]byte
	s     *system
	r     *Result
	at    time.Time
	use   *sync.Mutex // one export at a time
}

var kept struct {
	sync.Mutex
	runs []keptRun
}

// fingerprint is that of the JSON of the model as it was given (encoding/json writes the keys of the objects in
// order). ok false: it cannot be written.
func (m *Model) fingerprint() (print [32]byte, ok bool) {
	if m.source == nil {
		return print, false
	}
	data, err := json.Marshal(m.source)
	if err != nil {
		return print, false
	}
	return sha256.Sum256(data), true
}

// keepRun keeps a solution just found; its memory reserved has been given back.
func keepRun(m *Model, s *system, r *Result) {
	values := 0
	for _, p := range s.pieces {
		values += len(p.k) + len(p.f)
	}
	for _, p := range s.mass {
		values += len(p.k)
	}
	for _, p := range s.elementMass {
		values += len(p.k)
	}
	for _, p := range s.pairs {
		values += len(p.phi)
	}
	if s.path != nil && values+len(s.path.steps)*s.path.per > keptValues { // the steps of its path are left out
		s.path = nil
	}
	if s.path != nil {
		values += len(s.path.steps) * s.path.per
	}
	if values > keptValues {
		return
	}
	print, ok := m.fingerprint()
	if !ok {
		return
	}
	if s.k != nil { // the results only need the number of equations
		s.k = &skyline[float64]{n: s.k.n}
	}
	s.release = func() {}
	kept.Lock()
	defer kept.Unlock()
	now := time.Now()
	runs := kept.runs[:0]
	for _, k := range kept.runs {
		if k.print != print && now.Sub(k.at) < keptFor {
			runs = append(runs, k)
		}
	}
	runs = append(runs, keptRun{print, s, r, now, &sync.Mutex{}})
	if len(runs) > keptMax {
		runs = runs[len(runs)-keptMax:]
	}
	kept.runs = runs
}

// takeRun gives the solution kept of this model, if there is one (nil: there is none), for the caller alone until it
// calls done. Its system has its own model, the one that was solved.
func takeRun(m *Model) (s *system, r *Result, done func()) {
	kept.Lock()
	empty := len(kept.runs) == 0
	kept.Unlock()
	if empty {
		return nil, nil, nil
	}
	print, ok := m.fingerprint()
	if !ok {
		return nil, nil, nil
	}
	kept.Lock()
	var found *keptRun
	for i := range kept.runs {
		if k := kept.runs[i]; k.print == print && time.Since(k.at) < keptFor {
			found = &k
		}
	}
	kept.Unlock()
	if found == nil {
		return nil, nil, nil
	}
	found.use.Lock()
	return found.s, found.r, found.use.Unlock
}

// The membrane analysis keeps its last results the same way, always (they are small, and a twin solves the model and
// then exports it): the export to the viewer of the same model in the next minutes takes them.
var keptMembrane struct {
	sync.Mutex
	runs []keptMembraneRun
}

type keptMembraneRun struct {
	print [32]byte
	r     *Result
	at    time.Time
}

func keepMembrane(m *Model, r *Result) {
	print, ok := m.fingerprint()
	if !ok {
		return
	}
	keptMembrane.Lock()
	defer keptMembrane.Unlock()
	now := time.Now()
	runs := keptMembrane.runs[:0]
	for _, k := range keptMembrane.runs {
		if k.print != print && now.Sub(k.at) < keptFor {
			runs = append(runs, k)
		}
	}
	runs = append(runs, keptMembraneRun{print, r, now})
	if len(runs) > keptMax {
		runs = runs[len(runs)-keptMax:]
	}
	keptMembrane.runs = runs
}

func takeMembrane(m *Model) *Result {
	print, ok := m.fingerprint()
	if !ok {
		return nil
	}
	keptMembrane.Lock()
	defer keptMembrane.Unlock()
	for _, k := range keptMembrane.runs {
		if k.print == print && time.Since(k.at) < keptFor {
			return k.r
		}
	}
	return nil
}
