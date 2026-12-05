package fem

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strings"
)

// A minimal reader of binary glTF for FromScene (scene.go): the objects of the scene with a mesh of triangles, their
// vertices in the world and in the axes of the models (z up), their material and their extras. It reads what
// Blender's exporter writes without compression: nodes with matrix or TRS, indexed or not, float positions.

// sceneMesh is an object of the scene: a node with a mesh.
type sceneMesh struct {
	name      string
	points    []vec3   // in the axes of the models: (x, −z, y) of the glTF, which has y up
	triangles [][3]int // into points
	material  string   // the one of the largest area, "" none
	materials []string // all, by area
	extras    map[string]any
	axes      [3]vec3 // the node's own axes in the world (unit), as a candidate box
}

type gltfDoc struct {
	Asset struct {
		Version string `json:"version"`
	} `json:"asset"`
	Scene  *int `json:"scene"`
	Scenes []struct {
		Nodes []int `json:"nodes"`
	} `json:"scenes"`
	Nodes []struct {
		Name        string         `json:"name"`
		Mesh        *int           `json:"mesh"`
		Children    []int          `json:"children"`
		Matrix      []float64      `json:"matrix"`
		Translation []float64      `json:"translation"`
		Rotation    []float64      `json:"rotation"`
		Scale       []float64      `json:"scale"`
		Extras      map[string]any `json:"extras"`
	} `json:"nodes"`
	Meshes []struct {
		Name       string `json:"name"`
		Primitives []struct {
			Attributes map[string]int `json:"attributes"`
			Indices    *int           `json:"indices"`
			Material   *int           `json:"material"`
			Mode       *int           `json:"mode"`
		} `json:"primitives"`
		Extras map[string]any `json:"extras"`
	} `json:"meshes"`
	Materials []struct {
		Name string `json:"name"`
	} `json:"materials"`
	Accessors []struct {
		BufferView    *int            `json:"bufferView"`
		ByteOffset    int             `json:"byteOffset"`
		ComponentType int             `json:"componentType"`
		Count         int             `json:"count"`
		Type          string          `json:"type"`
		Sparse        json.RawMessage `json:"sparse"`
	} `json:"accessors"`
	BufferViews []struct {
		Buffer     int `json:"buffer"`
		ByteOffset int `json:"byteOffset"`
		ByteLength int `json:"byteLength"`
		ByteStride int `json:"byteStride"`
	} `json:"bufferViews"`
	Buffers []struct {
		ByteLength int    `json:"byteLength"`
		URI        string `json:"uri"`
	} `json:"buffers"`
	ExtensionsRequired []string `json:"extensionsRequired"`
}

// mat4 is a column-major 4×4 matrix, as in glTF.
type mat4 [16]float64

func identity4() mat4 { return mat4{1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1} }

func (a mat4) mul(b mat4) mat4 {
	var c mat4
	for col := 0; col < 4; col++ {
		for row := 0; row < 4; row++ {
			s := 0.0
			for k := 0; k < 4; k++ {
				s += a[k*4+row] * b[col*4+k]
			}
			c[col*4+row] = s
		}
	}
	return c
}

func (a mat4) point(p vec3) vec3 {
	return vec3{
		a[0]*p[0] + a[4]*p[1] + a[8]*p[2] + a[12],
		a[1]*p[0] + a[5]*p[1] + a[9]*p[2] + a[13],
		a[2]*p[0] + a[6]*p[1] + a[10]*p[2] + a[14],
	}
}

// trs is the matrix of a translation, a rotation (unit quaternion x, y, z, w) and a scale.
func trs(t, r, s []float64) mat4 {
	tx, ty, tz := 0.0, 0.0, 0.0
	if len(t) == 3 {
		tx, ty, tz = t[0], t[1], t[2]
	}
	x, y, z, w := 0.0, 0.0, 0.0, 1.0
	if len(r) == 4 {
		x, y, z, w = r[0], r[1], r[2], r[3]
	}
	sx, sy, sz := 1.0, 1.0, 1.0
	if len(s) == 3 {
		sx, sy, sz = s[0], s[1], s[2]
	}
	return mat4{
		(1 - 2*(y*y+z*z)) * sx, (2 * (x*y + z*w)) * sx, (2 * (x*z - y*w)) * sx, 0,
		(2 * (x*y - z*w)) * sy, (1 - 2*(x*x+z*z)) * sy, (2 * (y*z + x*w)) * sy, 0,
		(2 * (x*z + y*w)) * sz, (2 * (y*z - x*w)) * sz, (1 - 2*(x*x+y*y)) * sz, 0,
		tx, ty, tz, 1,
	}
}

// fromGltf takes a point or a direction of the glTF (y up) to the axes of the models (z up).
func fromGltf(p vec3) vec3 { return vec3{p[0], -p[2], p[1]} }

// readGLB reads the objects of a binary glTF.
func readGLB(data []byte) ([]sceneMesh, error) {
	if len(data) < 20 || binary.LittleEndian.Uint32(data) != 0x46546C67 {
		return nil, errors.New("the scene is not a binary glTF (.glb)")
	}
	if v := binary.LittleEndian.Uint32(data[4:]); v != 2 {
		return nil, fmt.Errorf("the scene is glTF %d: only glTF 2 is read", v)
	}
	var doc gltfDoc
	var bin []byte
	for off := 12; off+8 <= len(data); {
		n := int(binary.LittleEndian.Uint32(data[off:]))
		kind := binary.LittleEndian.Uint32(data[off+4:])
		if n < 0 || off+8+n > len(data) {
			return nil, errors.New("the scene's glb is cut")
		}
		chunk := data[off+8 : off+8+n]
		switch kind {
		case 0x4E4F534A: // JSON
			if err := json.Unmarshal(chunk, &doc); err != nil {
				return nil, fmt.Errorf("the scene's glTF: %w", err)
			}
		case 0x004E4942: // BIN
			if bin == nil {
				bin = chunk
			}
		}
		off += 8 + n
	}
	for _, ext := range doc.ExtensionsRequired {
		if strings.Contains(ext, "draco") || strings.Contains(ext, "meshopt") || strings.Contains(ext, "quantization") {
			return nil, fmt.Errorf("the scene's meshes are compressed (%s): export it without compression", ext)
		}
	}
	r := &gltfReader{doc: &doc, bin: bin}
	var roots []int
	switch {
	case len(doc.Scenes) > 0:
		s := 0
		if doc.Scene != nil && *doc.Scene >= 0 && *doc.Scene < len(doc.Scenes) {
			s = *doc.Scene
		}
		roots = doc.Scenes[s].Nodes
	default:
		child := map[int]bool{}
		for _, n := range doc.Nodes {
			for _, c := range n.Children {
				child[c] = true
			}
		}
		for i := range doc.Nodes {
			if !child[i] {
				roots = append(roots, i)
			}
		}
	}
	var out []sceneMesh
	seen := map[int]bool{}
	var walk func(i int, parent mat4) error
	walk = func(i int, parent mat4) error {
		if i < 0 || i >= len(doc.Nodes) || seen[i] {
			return nil
		}
		seen[i] = true
		n := doc.Nodes[i]
		local := trs(n.Translation, n.Rotation, n.Scale)
		if len(n.Matrix) == 16 {
			copy(local[:], n.Matrix)
		}
		world := parent.mul(local)
		if n.Mesh != nil {
			m, err := r.mesh(*n.Mesh, world)
			if err != nil {
				return fmt.Errorf("object %q: %w", n.Name, err)
			}
			if m != nil {
				m.name = n.Name
				if m.name == "" {
					m.name = fmt.Sprintf("node%d", i)
				}
				extras := map[string]any{}
				for k, v := range doc.Meshes[*n.Mesh].Extras {
					extras[k] = v
				}
				for k, v := range n.Extras {
					extras[k] = v
				}
				m.extras = extras
				out = append(out, *m)
			}
		}
		for _, c := range n.Children {
			if err := walk(c, world); err != nil {
				return err
			}
		}
		return nil
	}
	for _, root := range roots {
		if err := walk(root, identity4()); err != nil {
			return nil, err
		}
	}
	return out, nil
}

type gltfReader struct {
	doc *gltfDoc
	bin []byte
}

// mesh reads the triangles of a mesh, placed by world; nil when it has none.
func (r *gltfReader) mesh(k int, world mat4) (*sceneMesh, error) {
	if k < 0 || k >= len(r.doc.Meshes) {
		return nil, fmt.Errorf("mesh %d does not exist", k)
	}
	m := &sceneMesh{}
	area := map[string]float64{}
	for _, p := range r.doc.Meshes[k].Primitives {
		if p.Mode != nil && *p.Mode != 4 {
			continue // points, lines, strips: not solids
		}
		pos, ok := p.Attributes["POSITION"]
		if !ok {
			continue
		}
		pts, err := r.vec3s(pos)
		if err != nil {
			return nil, fmt.Errorf("positions: %w", err)
		}
		var idx []int
		if p.Indices != nil {
			if idx, err = r.indices(*p.Indices); err != nil {
				return nil, fmt.Errorf("indices: %w", err)
			}
		} else {
			idx = make([]int, len(pts))
			for i := range idx {
				idx[i] = i
			}
		}
		base := len(m.points)
		for _, q := range pts {
			m.points = append(m.points, fromGltf(world.point(q)))
		}
		name := ""
		if p.Material != nil && *p.Material >= 0 && *p.Material < len(r.doc.Materials) {
			name = r.doc.Materials[*p.Material].Name
		}
		for t := 0; t+2 < len(idx); t += 3 {
			a, b, c := idx[t], idx[t+1], idx[t+2]
			if a >= len(pts) || b >= len(pts) || c >= len(pts) {
				return nil, errors.New("an index out of the positions")
			}
			tri := [3]int{base + a, base + b, base + c}
			m.triangles = append(m.triangles, tri)
			area[name] += triangleArea(m.points[tri[0]], m.points[tri[1]], m.points[tri[2]])
		}
	}
	if len(m.triangles) == 0 {
		return nil, nil
	}
	for name := range area {
		if name != "" {
			m.materials = append(m.materials, name)
		}
	}
	sortByDesc(m.materials, func(s string) float64 { return area[s] })
	if len(m.materials) > 0 {
		m.material = m.materials[0]
	}
	// the node's axes in the world, in the axes of the models
	o := fromGltf(world.point(vec3{}))
	for i := 0; i < 3; i++ {
		var e vec3
		e[i] = 1
		m.axes[i] = fromGltf(world.point(e)).sub(o)
	}
	m.axes = orthonormal(m.axes)
	return m, nil
}

func (r *gltfReader) view(acc int) (data []byte, stride, count int, comp int, typ string, err error) {
	if acc < 0 || acc >= len(r.doc.Accessors) {
		return nil, 0, 0, 0, "", fmt.Errorf("accessor %d does not exist", acc)
	}
	a := r.doc.Accessors[acc]
	if len(a.Sparse) > 0 {
		return nil, 0, 0, 0, "", errors.New("sparse accessors are not read")
	}
	if a.BufferView == nil {
		return nil, 0, 0, 0, "", errors.New("an accessor without data")
	}
	bv := *a.BufferView
	if bv < 0 || bv >= len(r.doc.BufferViews) {
		return nil, 0, 0, 0, "", fmt.Errorf("buffer view %d does not exist", bv)
	}
	v := r.doc.BufferViews[bv]
	if v.Buffer != 0 || len(r.doc.Buffers) == 0 || r.doc.Buffers[0].URI != "" {
		return nil, 0, 0, 0, "", errors.New("the data are not inside the glb")
	}
	start := v.ByteOffset + a.ByteOffset
	end := v.ByteOffset + v.ByteLength
	if start < 0 || end > len(r.bin) || start > end {
		return nil, 0, 0, 0, "", errors.New("the data are out of the glb")
	}
	return r.bin[start:end], v.ByteStride, a.Count, a.ComponentType, a.Type, nil
}

func (r *gltfReader) vec3s(acc int) ([]vec3, error) {
	data, stride, count, comp, typ, err := r.view(acc)
	if err != nil {
		return nil, err
	}
	if typ != "VEC3" || comp != 5126 {
		return nil, errors.New("the positions are not 3 floats")
	}
	if stride == 0 {
		stride = 12
	}
	if count > 0 && (count-1)*stride+12 > len(data) {
		return nil, errors.New("fewer positions than its count")
	}
	out := make([]vec3, count)
	for i := range out {
		for k := 0; k < 3; k++ {
			out[i][k] = float64(math.Float32frombits(binary.LittleEndian.Uint32(data[i*stride+4*k:])))
		}
	}
	return out, nil
}

func (r *gltfReader) indices(acc int) ([]int, error) {
	data, stride, count, comp, typ, err := r.view(acc)
	if err != nil {
		return nil, err
	}
	if typ != "SCALAR" {
		return nil, errors.New("the indices are not scalars")
	}
	size := map[int]int{5121: 1, 5123: 2, 5125: 4}[comp]
	if size == 0 {
		return nil, fmt.Errorf("indices of type %d", comp)
	}
	if stride == 0 {
		stride = size
	}
	if count > 0 && (count-1)*stride+size > len(data) {
		return nil, errors.New("fewer indices than its count")
	}
	out := make([]int, count)
	for i := range out {
		switch size {
		case 1:
			out[i] = int(data[i*stride])
		case 2:
			out[i] = int(binary.LittleEndian.Uint16(data[i*stride:]))
		default:
			out[i] = int(binary.LittleEndian.Uint32(data[i*stride:]))
		}
	}
	return out, nil
}

func triangleArea(a, b, c vec3) float64 { return b.sub(a).cross(c.sub(a)).norm() / 2 }

// orthonormal makes three directions an orthonormal right-handed basis (Gram–Schmidt); degenerate ones become the
// global axes.
func orthonormal(a [3]vec3) [3]vec3 {
	x := a[0]
	if x.norm() < 1e-12 {
		x = vec3{1, 0, 0}
	}
	x = x.scale(1 / x.norm())
	y := a[1].sub(x.scale(a[1].dot(x)))
	if y.norm() < 1e-9 {
		y = vec3{0, 1, 0}.sub(x.scale(x[1]))
		if y.norm() < 1e-9 {
			y = vec3{0, 0, 1}.sub(x.scale(x[2]))
		}
	}
	y = y.scale(1 / y.norm())
	return [3]vec3{x, y, x.cross(y)}
}

func sortByDesc(list []string, key func(string) float64) {
	for i := 1; i < len(list); i++ {
		for j := i; j > 0 && (key(list[j]) > key(list[j-1]) || key(list[j]) == key(list[j-1]) && list[j] < list[j-1]); j-- {
			list[j], list[j-1] = list[j-1], list[j]
		}
	}
}
