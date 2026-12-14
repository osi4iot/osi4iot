package fem

import (
	"math"
	"math/cmplx"
)

// An animation of the results in the viewer (options.animation): the frames are coefficients of the states of the
// file (its "modes"), which the viewer plays by itself, between two frames mixing them linearly.
//   - modal analysis: a mode that vibrates, sin(2π t / T) over one period;
//   - harmonic analysis, with options.frequency: the response at that frequency, a period of it;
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
	// without options.animation (autoAnimate): the frames, and the vertices of all of them together
	autoStateFrames = defaultStateFrames
	autoVertices    = 400_000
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
		p.still = !v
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

// autoAnimate animates the results that have steps (instants, or the steps of a path), when the options do not tell:
// the viewer plays them. Those of a single state are animated by the viewer itself, from 0 to the result. The frames
// are the whole fields each: fewer of them in a large model, none in one that leaves room for less than 3.
func (m *Model) autoAnimate(p *viewerOptions) {
	if p.animation != nil || p.still || p.hasTime {
		return
	}
	frames := min(autoStateFrames, autoVertices/max(1, m.viewerVertices(p)))
	switch {
	case m.Analysis == "transient" && m.dyn.method == "modal": // only coefficients
		frames = 0
	case m.Analysis == "thermalTransient" || m.Analysis == "transient":
		if m.dyn.steps < 1 || frames < 3 {
			return
		}
	case m.Analysis == "static" && (m.geo.on || m.plastic) && len(m.combos) == 0:
		if frames < 3 {
			return
		}
	default:
		return
	}
	p.animation = &viewerAnimationOptions{loop: true, frames: frames}
	p.auto = true
}

// viewerVertices is about how many vertices the meshes of the model have (checkSize counts them).
func (m *Model) viewerVertices(p *viewerOptions) int {
	n := 0
	for _, el := range m.elems {
		switch {
		case el.hidden():
		case el.typ.kind == kindSolid:
			n += 60
		case el.typ.kind == kindShell:
			n += 3
		case el.typ.kind == kindFrame:
			n += m.Stations * (72 + 8*len(p.diagrams))
		default:
			n += 90
		}
	}
	return n
}

// fewer keeps about half of the states of an animation by default, the last one among them, to fit in a message;
// with less than 3 left, only the result, without animation.
func (x *viewerExporter) fewer() *viewerExporter {
	n := len(x.states)
	half := (n + 1) / 2
	out := &viewerExporter{m: x.m, s: x.s, p: x.p, shots: true}
	if half < 3 {
		p := *x.p
		p.animation, p.auto = nil, false
		out.p, out.shots, out.plain, out.states = &p, false, true, x.states[n-1:]
		return out
	}
	for i := range half {
		k := int(math.Round(float64(i) * float64(n-1) / float64(half-1)))
		out.states = append(out.states, x.states[k])
		if x.pathLoads != nil {
			out.pathLoads = append(out.pathLoads, x.pathLoads[k])
		}
		if x.shotTimes != nil {
			out.shotTimes = append(out.shotTimes, x.shotTimes[k])
		}
	}
	return out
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
func (x *viewerExporter) setShotStates(r *Result) {
	for i, shot := range x.s.shots {
		x.shotTimes = append(x.shotTimes, r.Snapshots[i].Time)
		copy(x.s.u, shot.u)
		if shot.result != nil {
			shot.loads()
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
	if x.p.frequency > 0 {
		return x.vibrate()
	}
	if a == nil || x.p.auto && x.plain { // (one state: the viewer animates it)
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
		for i, t := range x.shotTimes {
			f := make([]float64, n)
			f[i] = 1
			anim.Frames = append(anim.Frames, f)
			anim.Times = append(anim.Times, t)
		}
		x.animation = anim
	case x.m.Analysis == "transient": // by modal superposition
		if len(r.ModalCoords) < 2 && x.p.auto {
			return nil
		}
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
		return &ValidationError{[]FieldError{{"options.animation", "only applies to a modal, buckling, transient or thermalTransient analysis, to a harmonic one with options.frequency, or to a static one with geometry nonlinear or plasticity (its path)"}}}
	}
	if x.animation.Duration == 0 {
		x.animation.Duration = 8
	}
	return nil
}

// vibrate shows the response of a harmonic analysis at options.frequency: Re(qₖ·e^(iωt)) of each mode, a whole period.
// The instant that moves most is at a quarter of it, as in a mode that vibrates: what is shown before playing.
func (x *viewerExporter) vibrate() error {
	hz := x.p.frequency
	q, err := x.s.forced(2 * math.Pi * hz)
	if err != nil {
		return err
	}
	n := len(x.states)
	at := func(phase float64) []float64 {
		turn := cmplx.Rect(1, phase)
		out := make([]float64, n)
		for k := range out {
			out[k] = real(q[k]*turn) * x.scales[k]
		}
		return out
	}
	moved := func(c []float64) float64 {
		sum := 0.0
		for d := range x.states[0].u {
			if x.s.per != 6 || d%6 >= 3 {
				continue
			}
			v := 0.0
			for k, st := range x.states {
				v += c[k] / x.scales[k] * st.u[d]
			}
			sum += v * v
		}
		return sum
	}
	// the sum of the squares of the movements goes as A + B·cos(2φ) + C·sin(2φ)
	zero, quarter, eighth := moved(at(0)), moved(at(math.Pi/2)), moved(at(math.Pi/4))
	mean := (zero + quarter) / 2
	largest := math.Atan2(eighth-mean, zero-mean) / 2
	x.coefs = at(largest)
	x.combos = [][]float64{x.coefs, at(largest + math.Pi/2)}
	a := x.p.animation
	if x.p.still {
		return nil
	}
	if a == nil {
		a = &viewerAnimationOptions{}
	}
	frames := a.frames
	if frames == 0 {
		frames = defaultModeFrames
	}
	anim := &ViewerAnimation{Kind: "mode", Loop: true, Duration: a.duration, Frequency: hz}
	for i := 0; i <= frames; i++ {
		part := float64(i) / float64(frames)
		c := at(largest + 2*math.Pi*(part-0.25))
		for k := range c {
			c[k] = round6(c[k])
		}
		anim.Frames = append(anim.Frames, c)
		anim.Times = append(anim.Times, part/hz)
	}
	if anim.Duration == 0 {
		anim.Duration = 2
	}
	x.animation = anim
	return nil
}
