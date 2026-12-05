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
// matrix, for the next export of the same model (by the fingerprint of its JSON, the same from Go, from text or from
// a script), which takes it: each solution is used once, as the export changes the system.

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
	runs = append(runs, keptRun{print, s, r, now})
	if len(runs) > keptMax {
		runs = runs[len(runs)-keptMax:]
	}
	kept.runs = runs
}

// takeRun gives the solution kept of this model, if there is one, and forgets it; nil: there is none. Its system
// has its own model, the one that was solved.
func takeRun(m *Model) (*system, *Result) {
	kept.Lock()
	empty := len(kept.runs) == 0
	kept.Unlock()
	if empty {
		return nil, nil
	}
	print, ok := m.fingerprint()
	if !ok {
		return nil, nil
	}
	kept.Lock()
	defer kept.Unlock()
	for i, k := range kept.runs {
		if k.print == print {
			kept.runs = append(kept.runs[:i], kept.runs[i+1:]...)
			if time.Since(k.at) >= keptFor {
				return nil, nil
			}
			return k.s, k.r
		}
	}
	return nil, nil
}
