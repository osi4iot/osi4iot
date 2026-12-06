package fem

import (
	"errors"
	"fmt"
	"math"
)

// The sizes of the mesh that the user asks for (fem/FORMAT.md §13): by object or part of a shell (meshSizes), and by
// zones of the scene (refine). The shells are meshed with triangles of that size there, growing away from it by a
// fifth of the distance, as from their joints; the solids take the size of their object.

// SceneRefine is a zone of the scene whose shells are meshed finer: a sphere (at, radius: 0 a point) or a box (x, y,
// z: [from, to], each optional: without it, all of that axis), in the coordinates of the scene (m, z up).
type SceneRefine struct {
	At     []float64 `json:"at,omitempty"`
	Radius float64   `json:"radius,omitempty"`
	X      []float64 `json:"x,omitempty"`
	Y      []float64 `json:"y,omitempty"`
	Z      []float64 `json:"z,omitempty"`
	// Objects, if given, are the only ones it refines (by name): the wall of a tank, not its floor.
	Objects []string `json:"objects,omitempty"`
	// Size is the side of the triangles in it (m).
	Size float64 `json:"size"`
}

// sizeZone is where a size is asked: a sphere, a box, or triangles (a part of a shell).
type sizeZone struct {
	h      float64
	sphere bool
	c      vec3
	r      float64
	lo, hi vec3
	tris   [][3]vec3       // a part: its triangles, inside lo..hi
	only   map[string]bool // the objects it refines (nil: all)
}

// dist is the distance from p to the zone (0 inside).
func (z *sizeZone) dist(p vec3) float64 {
	if z.sphere {
		return math.Max(0, p.sub(z.c).norm()-z.r)
	}
	box := 0.0
	for k := 0; k < 3; k++ {
		d := math.Max(z.lo[k]-p[k], math.Max(0, p[k]-z.hi[k]))
		box += d * d
	}
	box = math.Sqrt(box)
	if z.tris == nil {
		return box
	}
	best := math.Inf(1)
	for _, t := range z.tris {
		if d := closestOnTriangle(p, t[0], t[1], t[2]).sub(p).norm(); d < best {
			best = d
		}
	}
	return best
}

// zonesAt is the size at p of the object name: h, or smaller near a zone.
func zonesAt(zs []sizeZone, name string, p vec3, h float64) float64 {
	for i := range zs {
		z := &zs[i]
		if z.h >= h || z.only != nil && !z.only[name] {
			continue
		}
		// (far enough from its box that it cannot be smaller: its triangles are not looked at)
		if z.tris != nil {
			box := 0.0
			for k := 0; k < 3; k++ {
				d := math.Max(z.lo[k]-p[k], math.Max(0, p[k]-z.hi[k]))
				box += d * d
			}
			if z.h+surfaceGrowth*math.Sqrt(box) >= h {
				continue
			}
		}
		h = math.Min(h, z.h+surfaceGrowth*z.dist(p))
	}
	return h
}

func scaledZones(zs []sizeZone, s float64) []sizeZone {
	out := append([]sizeZone(nil), zs...)
	for i := range out {
		out[i].h *= s
	}
	return out
}

// checkSizes checks meshSizes and refine, and keeps the zones of refine.
func (b *sceneBuilder) checkSizes() error {
	for name, h := range b.opts.MeshSizes {
		if !(h > 0) {
			return fmt.Errorf("meshSizes.%s must be a size in m, greater than 0", name)
		}
		if obj, _ := splitShellPart(name); b.byName[obj] == nil {
			b.warn("meshSizes: there is no object %q", name)
		}
	}
	for i, r := range b.opts.Refine {
		where := fmt.Sprintf("refine[%d]", i)
		if !(r.Size > 0) {
			return fmt.Errorf("%s needs size: the side of the triangles in it (m), greater than 0", where)
		}
		z := sizeZone{h: r.Size}
		for _, name := range r.Objects {
			if b.byName[name] == nil {
				b.warn("%s: there is no object %q", where, name)
			}
			if z.only == nil {
				z.only = map[string]bool{}
			}
			z.only[name] = true
		}
		box := r.X != nil || r.Y != nil || r.Z != nil
		switch {
		case r.At != nil && box:
			return fmt.Errorf("%s: either at and radius (a sphere) or x, y, z (a box), not both", where)
		case r.At != nil:
			if len(r.At) != 3 || r.Radius < 0 {
				return fmt.Errorf("%s: at is a point [x, y, z], and radius not negative", where)
			}
			z.sphere, z.c, z.r = true, vec3{r.At[0], r.At[1], r.At[2]}, r.Radius
		case box:
			for k, v := range [][]float64{r.X, r.Y, r.Z} {
				z.lo[k], z.hi[k] = math.Inf(-1), math.Inf(1)
				if v == nil {
					continue
				}
				if len(v) != 2 || v[0] > v[1] {
					return fmt.Errorf("%s: %s is [from, to], from not above to", where, []string{"x", "y", "z"}[k])
				}
				z.lo[k], z.hi[k] = v[0], v[1]
			}
		default:
			return errors.New(where + " needs a zone: at and radius (a sphere), or x, y and/or z: [from, to] (a box)")
		}
		b.zones = append(b.zones, z)
	}
	return nil
}

// meshSize is the size asked for an object or a part of it (0: none).
func (b *sceneBuilder) meshSize(name string) float64 { return b.opts.MeshSizes[name] }

// partZones are the parts of a curved shell with a size of their own: their triangles of its surface, as shellParts
// takes them (top and bottom about horizontal in the upper and lower half of its height, sides the rest).
func (b *sceneBuilder) partZones(o *sobj) []sizeZone {
	var asked bool
	for _, p := range shellPartNames {
		asked = asked || b.meshSize(o.name+"."+p) > 0
	}
	if !asked {
		return nil
	}
	lo, hi := math.Inf(1), math.Inf(-1)
	for _, p := range o.ref {
		lo, hi = math.Min(lo, p[2]), math.Max(hi, p[2])
	}
	zones := map[string]*sizeZone{}
	for _, t := range o.refTris {
		p := [3]vec3{o.ref[t[0]], o.ref[t[1]], o.ref[t[2]]}
		n := unit(triNormal(p[0], p[1], p[2]))
		part := "sides"
		if math.Abs(n[2]) > 0.95 {
			part = "bottom"
			if (p[0][2]+p[1][2]+p[2][2])/3 > (lo+hi)/2 {
				part = "top"
			}
		}
		h := b.meshSize(o.name + "." + part)
		if h <= 0 {
			continue
		}
		z := zones[part]
		if z == nil {
			z = &sizeZone{h: h, lo: vec3{math.Inf(1), math.Inf(1), math.Inf(1)}, hi: vec3{math.Inf(-1), math.Inf(-1), math.Inf(-1)}}
			zones[part] = z
		}
		z.tris = append(z.tris, p)
		for _, q := range p {
			for k := 0; k < 3; k++ {
				z.lo[k], z.hi[k] = math.Min(z.lo[k], q[k]), math.Max(z.hi[k], q[k])
			}
		}
	}
	var out []sizeZone
	for _, p := range shellPartNames {
		if z := zones[p]; z != nil {
			out = append(out, *z)
		} else if b.meshSize(o.name+"."+p) > 0 {
			b.warn("meshSizes: %s has no %s", o.name, p)
		}
	}
	return out
}

// plateZones gives a plate that a zone of refine makes finer than its size a size at each point, so that it is
// meshed graded; false: none reaches it.
func (b *sceneBuilder) plateZones(S *sobj) bool {
	if len(b.zones) == 0 {
		return false
	}
	h := S.h
	at := func(p pvec) float64 { return zonesAt(b.zones, S.name, S.point(p[0], p[1]), h) }
	reached := false
	for _, l := range S.loops {
		for _, p := range l {
			reached = reached || at(p) < 0.95*h
		}
	}
	lo, hi := pvec{math.Inf(1), math.Inf(1)}, pvec{math.Inf(-1), math.Inf(-1)}
	for _, l := range S.loops {
		for _, p := range l {
			lo, hi = pvec{math.Min(lo[0], p[0]), math.Min(lo[1], p[1])}, pvec{math.Max(hi[0], p[0]), math.Max(hi[1], p[1])}
		}
	}
	for u := lo[0]; u <= hi[0] && !reached; u += h / 2 {
		for v := lo[1]; v <= hi[1] && !reached; v += h / 2 {
			reached = at(pvec{u, v}) < 0.95*h
		}
	}
	if reached {
		S.hAt = at
	}
	return reached
}
