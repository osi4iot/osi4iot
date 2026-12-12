package fem

import (
	"math"
)

// An animation of the results in the viewer (options.animation): the frames are coefficients of the states of the
// file (its "modes"), which the viewer plays by itself, between two frames mixing them linearly.
//   - modal analysis: a mode that vibrates, sin(2π t / T) over one period;
//   - transient by modal superposition: the modal coordinates along the response;
//   - direct or thermal transient: the full fields at instants evenly spread, a state each (each frame is one of
//     them alone).
//   - membrane: the fabric as cut, inflated and under every load, a state each (membrane_viewer.go).

// ViewerAnimation is what the viewer plays (metadata.animation).
type ViewerAnimation struct {
	// "mode", "transient" or "path" (a static path)
	Kind string `json:"kind"`
	// the time of each frame, in seconds (of the analysis; in a mode, within its period)
	Times []float64 `json:"times"`
	// of each frame, the coefficients of the states, as defaultModalValues
	Frames [][]float64 `json:"frames"`
	// seconds that a whole playback lasts at speed 1
	Duration float64 `json:"duration"`
	Loop     bool    `json:"loop"`
	// the mode that vibrates (from 1), and its frequency in Hz
	Mode      int     `json:"mode,omitempty"`
	Frequency float64 `json:"frequency,omitempty"`
	// a buckling mode (kind "mode", without a frequency): its critical load factor
	Factor float64 `json:"factor,omitempty"`
	// "path": the load factor of each frame (times are then the frames' order along the path)
	Loads []float64 `json:"loads,omitempty"`
}

type viewerAnimationOptions struct {
	frames   int // 0: the default of the analysis
	duration float64
	mode     int // from 1; 0: the first that is not rigid
	loop     bool
}

// viewerShot is a snapshot of a direct or thermal transient, as the viewer needs it.
type viewerShot struct {
	u     []float64
	loads func()
	temps []float64
	// the results of the instant, when the analysis keeps them whole (the explicit method: its plastic strains and
	// stresses are those of their history, which the state at the end cannot give again)
	result *Result
}

const (
	maxModeFrames      = 400 // of a mode or a modal transient: a few numbers each
	maxStateFrames     = 100 // of a direct or thermal transient: the whole fields each
	defaultStateFrames = 40
	defaultModeFrames  = 48
)

func readAnimation(o *object, p *viewerOptions) {
	if !o.has("animation") {
		return
	}
	switch v := o.get("animation").(type) {
	case bool:
		if v {
			p.animation = &viewerAnimationOptions{loop: true}
		}
		return
	case map[string]any:
	default:
		o.fail("animation", "must be true, false or {frames, duration, mode, loop}")
		return
	}
	a := &viewerAnimationOptions{loop: true}
	c := newObject(o.at("animation"), o.get("animation"), o.e)
	if c.has("frames") {
		a.frames = c.integer("frames", 0, 2, maxModeFrames)
	}
	if c.has("duration") {
		a.duration = positive(c, "duration")
	}
	if c.has("mode") {
		a.mode = c.integer("mode", 0, 1, 10000)
	}
	if c.has("loop") {
		b, ok := c.get("loop").(bool)
		if !ok {
			c.fail("loop", "must be true or false")
		}
		a.loop = b
	}
	c.done()
	p.animation = a
}

// animationTimes prepares a direct or thermal transient to keep the full fields at the instants of the frames.
func animationTimes(m *Model, a *viewerAnimationOptions) ([]float64, error) {
	n := a.frames
	if n == 0 {
		n = defaultStateFrames
	}
	if n > maxStateFrames {
		return nil, &ValidationError{[]FieldError{{"options.animation.frames", "a direct or thermal transient takes at most 100 frames (each is the whole fields)"}}}
	}
	steps := m.dyn.steps
	n = min(n, steps+1)
	times := make([]float64, n)
	for i := range times {
		// on the steps of the analysis, so that two frames are not the same instant
		k := int(math.Round(float64(i) * float64(steps) / float64(n-1)))
		times[i] = float64(k) * m.dyn.dt
	}
	return times, nil
}

// setShotStates makes a state of each snapshot.
func (x *viewerExporter) setShotStates() {
	for _, shot := range x.s.shots {
		copy(x.s.u, shot.u)
		if shot.result != nil {
			x.addState(shot.result)
			continue
		}
		shot.loads()
		x.s.temps = shot.temps
		x.addState(x.s.result())
	}
}

// setPathStates makes a state of some steps of a static path, evenly spread along it, from its start to its end, and
// leaves the system as the analysis left it.
func (x *viewerExporter) setPathStates() {
	steps := x.s.path.steps
	n := x.p.animation.frames
	if n == 0 {
		n = defaultStateFrames
	}
	n = min(n, len(steps))
	last := -1
	for i := range n {
		k := int(math.Round(float64(i) * float64(len(steps)-1) / float64(n-1)))
		if k == last {
			continue
		}
		last = k
		steps[k].apply()
		r := x.s.result()
		if len(x.s.j2) > 0 || len(x.s.j2s) > 0 { // the plastic strain of the continuum and of the shells at the step
			x.s.j2Results(r, &PlasticSummary{})
		}
		x.addState(r)
		x.pathLoads = append(x.pathLoads, round6(steps[k].lam))
	}
	x.s.path.end()
}

// animate writes the frames, after setCoefficients.
func (x *viewerExporter) animate(r *Result, largest []float64) error {
	a := x.p.animation
	if a == nil {
		return nil
	}
	n := len(x.states)
	switch {
	case x.pathLoads != nil:
		anim := &ViewerAnimation{Kind: "path", Loop: a.loop, Duration: a.duration, Loads: x.pathLoads}
		for i := range x.pathLoads {
			f := make([]float64, n)
			f[i] = 1
			anim.Frames = append(anim.Frames, f)
			anim.Times = append(anim.Times, float64(i))
		}
		x.animation = anim
	case x.shots:
		anim := &ViewerAnimation{Kind: "transient", Loop: a.loop, Duration: a.duration}
		for i := range x.s.shots {
			f := make([]float64, n)
			f[i] = 1
			anim.Frames = append(anim.Frames, f)
		}
		for _, s := range r.Snapshots {
			anim.Times = append(anim.Times, s.Time)
		}
		x.animation = anim
	case x.m.Analysis == "transient": // by modal superposition
		if len(r.ModalCoords) < 2 {
			return &SolveError{"the response has no steps to animate"}
		}
		frames := a.frames
		if frames == 0 {
			frames = min(len(r.ModalCoords), 200)
		}
		frames = min(frames, len(r.ModalCoords))
		anim := &ViewerAnimation{Kind: "transient", Loop: a.loop, Duration: a.duration}
		for i := range frames {
			k := int(math.Round(float64(i) * float64(len(r.ModalCoords)-1) / float64(frames-1)))
			q := make([]float64, n)
			for j := range q {
				q[j] = round6(r.ModalCoords[k][j] * x.scales[j])
			}
			anim.Frames = append(anim.Frames, q)
			anim.Times = append(anim.Times, r.Time[k])
		}
		x.animation = anim
	case x.m.Analysis == "modal" || x.m.Analysis == "buckling" || x.m.Analysis == "spectrum":
		k := a.mode - 1
		if a.mode == 0 {
			for i, p := range x.s.pairs {
				if !p.rigid {
					k = i
					break
				}
			}
			k = max(k, 0)
		}
		if k >= len(x.s.pairs) {
			return &ValidationError{[]FieldError{{"options.animation.mode", "the analysis found fewer modes"}}}
		}
		p := x.s.pairs[k]
		if p.rigid || largest[k] == 0 {
			return &ValidationError{[]FieldError{{"options.animation.mode", "a rigid body mode does not vibrate"}}}
		}
		lo, hi := x.m.bounds()
		amplitude := 0.1 * hi.sub(lo).norm() / largest[k] * x.scales[k]
		frames := a.frames
		if frames == 0 {
			frames = defaultModeFrames
		}
		f := p.omega() / (2 * math.Pi)
		if x.m.Analysis == "buckling" {
			f = 0.5 // a buckling shape does not vibrate: it is shown growing and shrinking every two seconds
		}
		anim := &ViewerAnimation{Kind: "mode", Loop: true, Duration: a.duration, Mode: k + 1, Frequency: f}
		if x.m.Analysis == "buckling" {
			anim.Frequency, anim.Factor = 0, round6(p.lambda)
		}
		// a whole period: the last frame is the first again
		for i := 0; i <= frames; i++ {
			phase := 2 * math.Pi * float64(i) / float64(frames)
			q := make([]float64, n)
			q[k] = round6(amplitude * math.Sin(phase))
			anim.Frames = append(anim.Frames, q)
			anim.Times = append(anim.Times, float64(i)/float64(frames)/f)
		}
		if anim.Duration == 0 {
			anim.Duration = 2
		}
		// what is shown before playing: the mode at its largest
		x.coefs = make([]float64, n)
		x.coefs[k] = round6(amplitude)
		x.combos = [][]float64{x.coefs}
		x.animation = anim
	default:
		return &ValidationError{[]FieldError{{"options.animation", "only applies to a modal, buckling, transient or thermalTransient analysis, or to a static one with geometry nonlinear or plasticity (its path)"}}}
	}
	if x.animation.Duration == 0 {
		x.animation.Duration = 8
	}
	return nil
}
