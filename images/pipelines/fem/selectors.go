package fem

import (
	"fmt"
	"math"
	"sort"
)

// selector resolves the node and element selections of a model.
type selector struct {
	m        *Model
	sets     map[string]any
	elemSets map[string]any
	tol      float64
	open     map[string]bool // sets being resolved, to detect cycles
	cache    map[string][]int
}

func newSelector(m *Model, sets, elemSets map[string]any) *selector {
	lo, hi := m.bounds()
	size := math.Sqrt(sq(hi[0]-lo[0]) + sq(hi[1]-lo[1]) + sq(hi[2]-lo[2]))
	return &selector{m: m, sets: sets, elemSets: elemSets, tol: 1e-6 * size, open: map[string]bool{}, cache: map[string][]int{}}
}

func sq(x float64) float64 { return x * x }

// nodes reads the node selector of key. Selecting nothing is an error.
func (s *selector) nodes(o *object, key string) []int {
	return s.nonEmpty(o, key, s.resolve(o.at(key), o.get(key), o.e, true), len(s.m.Nodes), "node")
}

func (s *selector) elements(o *object, key string) []int {
	return s.nonEmpty(o, key, s.resolve(o.at(key), o.get(key), o.e, false), len(s.m.elems), "element")
}

func (s *selector) nonEmpty(o *object, key string, r []int, n int, what string) []int {
	if r != nil && len(r) == 0 {
		hint := fmt.Sprintf("(%d in the model)", n)
		if what == "node" {
			lo, hi := s.m.bounds()
			hint = fmt.Sprintf("(x from %g to %g, y from %g to %g, z from %g to %g)", lo[0], hi[0], lo[1], hi[1], lo[2], hi[2])
		}
		o.fail(key, "selects no %s %s", what, hint)
	}
	return r
}

// resolve returns nil after reporting an error, and an empty list when the
// selection is valid but has nothing.
func (s *selector) resolve(path string, v any, e *errorList, nodes bool) []int {
	count, what := len(s.m.elems), "element"
	if nodes {
		count, what = len(s.m.Nodes), "node"
	}
	check := func(x any) (int, bool) {
		i, ok := toIndex(x)
		if !ok {
			e.add(path, "%v is not a %s index", x, what)
			return 0, false
		}
		if i < 0 || i >= count {
			e.add(path, "%s %d does not exist (%d %ss, from 0)", what, i, count, what)
			return 0, false
		}
		return i, true
	}
	switch x := v.(type) {
	case nil:
		e.add(path, "missing %s selection", what)
		return nil
	case []any:
		out := []int{}
		for _, y := range x {
			i, ok := check(y)
			if !ok {
				return nil
			}
			out = append(out, i)
		}
		return unique(out)
	case string:
		if x == "all" {
			return sequence(0, count-1, 1)
		}
		return s.named(path, x, e, nodes)
	case map[string]any:
		return s.object(path, x, e, nodes, check, count)
	default:
		if i, ok := check(v); ok {
			return []int{i}
		}
		return nil
	}
}

func (s *selector) named(path, name string, e *errorList, nodes bool) []int {
	sets, key := s.elemSets, "e:"+name
	if nodes {
		sets, key = s.sets, "n:"+name
	}
	if r, ok := s.cache[key]; ok {
		return r
	}
	def, ok := sets[name]
	if !ok {
		e.add(path, "there is no set %q", name)
		return nil
	}
	if s.open[key] {
		e.add(path, "the set %q refers to itself", name)
		return nil
	}
	s.open[key] = true
	defer delete(s.open, key)
	r := s.resolve(path, def, e, nodes)
	if r != nil {
		s.cache[key] = r
	}
	return r
}

func (s *selector) object(path string, m map[string]any, e *errorList, nodes bool, check func(any) (int, bool), count int) []int {
	before := len(e.list)
	o := newObject(path, m, e)
	out := []int{}
	tol := s.tol
	if t, ok := o.num("tol"); ok {
		tol = t
	}
	pair := func(key string) ([]int, []int) {
		a := o.array(key)
		if len(a) != 2 {
			o.fail(key, "must be an array of two selections")
			return nil, nil
		}
		return s.resolve(o.at(key)+"[0]", a[0], e, nodes), s.resolve(o.at(key)+"[1]", a[1], e, nodes)
	}
	switch {
	case o.has("from"):
		i, ok1 := check(o.get("from"))
		j, ok2 := count-1, true
		if o.has("to") {
			j, ok2 = check(o.get("to"))
		}
		step := o.integer("step", 1, 1, 1<<30)
		if ok1 && ok2 {
			out = sequence(i, j, step)
		}
	case o.has("union"):
		a, b := pair("union")
		out = unique(append(append([]int{}, a...), b...))
	case o.has("minus"):
		a, b := pair("minus")
		drop := map[int]bool{}
		for _, i := range b {
			drop[i] = true
		}
		for _, i := range a {
			if !drop[i] {
				out = append(out, i)
			}
		}
	case !nodes && o.has("nodes"):
		in := map[int]bool{}
		for _, i := range s.resolve(o.at("nodes"), o.get("nodes"), e, true) {
			in[i] = true
		}
		for k, el := range s.m.elems {
			all := true
			for _, n := range el.nodes {
				all = all && in[n]
			}
			if all {
				out = append(out, k)
			}
		}
	case nodes && o.has("box"):
		b := o.array("box")
		if len(b) != 2 {
			o.fail("box", "must be [[minimum], [maximum]]")
			break
		}
		lo, ok1 := toVector(b[0])
		hi, ok2 := toVector(b[1])
		if !ok1 || !ok2 || len(lo) != s.m.Dim || len(hi) != s.m.Dim {
			o.fail("box", "its corners must have %d coordinates", s.m.Dim)
			break
		}
		for i, p := range s.m.Nodes {
			in := true
			for k := range lo {
				in = in && p[k] >= lo[k]-tol && p[k] <= hi[k]+tol
			}
			if in {
				out = append(out, i)
			}
		}
	case nodes && o.has("near"):
		c := o.vector("near", s.m.Dim)
		best, at := math.Inf(1), -1
		for i, p := range s.m.Nodes {
			d := 0.0
			for k := range c {
				d += sq(p[k] - c[k])
			}
			if d < best {
				best, at = d, i
			}
		}
		if c != nil && at >= 0 {
			out = append(out, at)
		}
	case nodes && (o.has("x") || o.has("y") || o.has("z")):
		var axis []int
		var val []float64
		for k, name := range []string{"x", "y", "z"} {
			if v, ok := o.num(name); ok {
				axis, val = append(axis, k), append(val, v)
			}
		}
		for i, p := range s.m.Nodes {
			in := true
			for k, a := range axis {
				in = in && math.Abs(p[a]-val[k]) <= tol
			}
			if in {
				out = append(out, i)
			}
		}
	default:
		e.add(path, "not a valid selection")
	}
	if len(e.list) == before {
		o.done()
	}
	if len(e.list) != before {
		return nil
	}
	return out
}

func sequence(from, to, step int) []int {
	out := []int{}
	for i := from; i <= to; i += step {
		out = append(out, i)
	}
	return out
}

func unique(a []int) []int {
	sort.Ints(a)
	out := a[:0]
	for i, x := range a {
		if i == 0 || x != a[i-1] {
			out = append(out, x)
		}
	}
	return out
}

// edge is a side of a 2D element: its corners, and the mid-side node if any; or (face) a face of the 3D continuum,
// seen from outside counter-clockwise: its corners, then the middles of its sides.
type edge struct {
	elem  int
	nodes []int
	face  bool
}

// freeEdges are the sides that belong to one element only.
func (m *Model) freeEdges() []edge {
	count := map[[2]int]int{}
	var all []edge
	key := func(n []int) [2]int { return [2]int{min(n[0], n[1]), max(n[0], n[1])} }
	for k, el := range m.elems {
		corners := el.typ.corners
		if corners == 0 {
			continue
		}
		for i := range corners {
			n := []int{el.nodes[i], el.nodes[(i+1)%corners]}
			if el.typ.nodes > corners {
				n = append(n, el.nodes[corners+i])
			}
			all = append(all, edge{elem: k, nodes: n})
			count[key(n)]++
		}
	}
	free := all[:0]
	for _, x := range all {
		if count[key(x.nodes)] == 1 && !m.onAxis(x.nodes) {
			free = append(free, x)
		}
	}
	return free
}

func (s *selector) boundary(o *object, key string) []edge {
	in := map[int]bool{}
	sel := s.nodes(o, key)
	if len(sel) == 0 {
		return nil
	}
	for _, i := range sel {
		in[i] = true
	}
	var out []edge
	for _, x := range append(s.m.freeEdges(), s.m.freeFaces()...) {
		all := true
		for _, n := range x.nodes {
			all = all && in[n]
		}
		if all {
			out = append(out, x)
		}
	}
	if len(out) == 0 {
		o.fail(key, "no free edge of a 2D element (or face of a 3D one) has all its nodes selected")
	}
	return out
}
