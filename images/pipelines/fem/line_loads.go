package fem

import (
	"encoding/json"
	"math"
	"sort"
)

// segment is a stretch of a straight line that has a distributed load.
type segment [2]vec3

const (
	maxLineLoads   = 20
	maxJoinedLines = 500 // with more, the rest are not joined: nobody describes them one by one
)

// on gives the part of s that t covers, as fractions of s; false if they are not in line
// or do not overlap.
func (s segment) on(t segment, tol float64) (a, b float64, ok bool) {
	d := s[1].sub(s[0])
	L := d.norm()
	if L == 0 {
		return 0, 0, false
	}
	var at [2]float64
	for i, p := range t {
		v := p.sub(s[0])
		at[i] = v.dot(d) / (L * L)
		if v.sub(d.scale(at[i])).norm() > tol {
			return 0, 0, false
		}
	}
	a, b = math.Max(0, math.Min(at[0], at[1])), math.Min(1, math.Max(at[0], at[1]))
	return a, b, b > a
}

// covered tells whether the stretches of list, together, have all of s.
func (s segment) covered(list []segment, tol float64) bool {
	var parts [][2]float64
	for _, t := range list {
		if a, b, ok := s.on(t, tol); ok {
			parts = append(parts, [2]float64{a, b})
		}
	}
	sort.Slice(parts, func(i, j int) bool { return parts[i][0] < parts[j][0] })
	end, gap := 0.0, tol/s[1].sub(s[0]).norm()
	for _, p := range parts {
		if p[0] > end+gap {
			return false
		}
		end = math.Max(end, p[1])
	}
	return end >= 1-gap
}

// lineTolerance is how far apart two places may be and still be the same.
func (m *Model) lineTolerance() float64 {
	lo, hi := m.bounds()
	return 0.01 * hi.sub(lo).norm()
}

// loadedLines are the stretches with distributed loads, with those that follow one
// another in a line as one: the bars of a beam are one for who describes it.
func (m *Model) loadedLines() []segment {
	lo, hi := m.bounds()
	tol := 1e-7 * hi.sub(lo).norm()
	type line struct {
		dir, at vec3 // direction, and the point of the line nearest to the corner lo
		spans   [][2]float64
	}
	var lines []*line
	for _, s := range m.lineLoads {
		d := s[1].sub(s[0])
		if d.norm() == 0 {
			continue
		}
		d = d.scale(1 / d.norm())
		for i := range d {
			if math.Abs(d[i]) > 1e-6 {
				if d[i] < 0 {
					d = d.scale(-1)
				}
				break
			}
		}
		p, q := s[0].sub(lo), s[1].sub(lo)
		at := p.sub(d.scale(p.dot(d)))
		var l *line
		for _, x := range lines[:min(len(lines), maxJoinedLines)] {
			if x.at.sub(at).norm() <= tol && x.dir.sub(d).norm() <= 1e-6 {
				l = x
				break
			}
		}
		if l == nil {
			l = &line{dir: d, at: at}
			lines = append(lines, l)
		}
		a, b := p.dot(d), q.dot(d)
		l.spans = append(l.spans, [2]float64{math.Min(a, b), math.Max(a, b)})
	}
	var out []segment
	for _, l := range lines {
		list := l.spans
		sort.Slice(list, func(a, b int) bool { return list[a][0] < list[b][0] })
		at := func(x float64) vec3 { return lo.add(l.at).add(l.dir.scale(x)) }
		from, to := list[0][0], list[0][1]
		for _, s := range list[1:] {
			if s[0] > to+tol {
				out = append(out, segment{at(from), at(to)})
				from, to = s[0], s[1]
			}
			to = math.Max(to, s[1])
		}
		out = append(out, segment{at(from), at(to)})
	}
	return out
}

// LineLoads counts the stretches with distributed loads.
func (m *Model) LineLoads() int { return len(m.loadedLines()) }

func readStretch(v any) (out [2][]float64, ok bool) {
	ends, is := v.([]any)
	if !is || len(ends) != 2 {
		return out, false
	}
	for i, x := range ends {
		p, is := toVector(x)
		if !is || len(p) < 1 || len(p) > 3 {
			return out, false
		}
		out[i] = p
	}
	return out, true
}

// checkLines compares where the distributed loads are with where they should be.
func (m *Model) checkLines(want [][2][]float64, add func(path, format string, args ...any)) {
	lo, _ := m.bounds()
	tol := m.lineTolerance()
	show := func(s segment) string {
		var ends []any
		for _, p := range s {
			for k := range p {
				p[k] = round6(p[k])
			}
			ends = append(ends, coords(p, m.Dim))
		}
		data, _ := json.Marshal(ends)
		return string(data)
	}
	var there, described []segment
	for _, s := range m.loadedLines() {
		there = append(there, segment{s[0].sub(lo), s[1].sub(lo)})
	}
	for _, w := range want {
		var s segment
		copy(s[0][:], w[0])
		copy(s[1][:], w[1])
		if s[1].sub(s[0]).norm() <= tol {
			add("lines", "the stretch %s has no length", show(s))
			continue
		}
		described = append(described, s)
	}
	for _, s := range there[:min(len(there), maxLineLoads)] {
		if !s.covered(described, tol) {
			add("lines", "there is a distributed load along %s, where the description has none (or only in a part)", show(s))
		}
	}
	for _, s := range described {
		if !s.covered(there, tol) {
			add("lines", "there is no distributed load along all of %s (from the lower left corner), where the description has one: check its elements and its span", show(s))
		}
	}
}
