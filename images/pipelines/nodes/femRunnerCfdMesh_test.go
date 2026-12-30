package nodes

import (
	"encoding/binary"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/osi4iot/fem_go_lib/cfd"
)

// payload.cfd.mesh sends a job that only makes the mesh of the direction of its wind, without the slide of the results
func TestCfdMeshJob(t *testing.T) {
	settings := map[string]any{"kind": "cfd_wind", "slide": "map", "cfdSource": "geojson", "cfdGeojson": cfdTestGeojson, "cfdRadius": 100.0, "cfdResolution": 4.0, "cfdModelSlide": "model"}
	c, err := parseCfdConfig(settings)
	if err != nil {
		t.Fatal(err)
	}
	ask := func(cfd map[string]any) (*cfdRequest, error) {
		return readCfdRequest(c, map[string]any{"lon": -0.39, "lat": 39.47, "cfd": cfd}, time.Now())
	}
	r, err := ask(map[string]any{"mesh": true, "times": []any{map[string]any{"time": "2026-12-30T12:00:00Z", "speed": 9.0, "direction": 262.0}}})
	if err != nil {
		t.Fatal(err)
	}
	model, geoSet, _, err := r.cfdJob()
	if err != nil {
		t.Fatal(err)
	}
	payload := r.meshPayload(model, geoSet)
	job := payload["cfdMesh"].(*cfdMeshJob)
	if job.Slide != "model" || len(job.From) != 2 || len(job.Heights) != 2 || len(job.Analysed) != 1 {
		t.Fatalf("%+v", job)
	}
	cfg := &femRunnerConfig{Kind: "cfd_wind", Slide: "map"}
	body, err := cfg.femJobBody(payload, "7", "node")
	if err != nil {
		t.Fatal(err)
	}
	data, _ := json.Marshal(body)
	if body["slide"] != nil || body["cfdMesh"] != nil || !strings.Contains(string(data), `"mesh":{"direction":262}`) || !strings.Contains(string(data), `"geo":{"name":"cfd_wind"}`) {
		t.Fatalf("%s", data)
	}
	// the cases are those of the calculation
	calc, err := cfg.femJobBody(map[string]any{"cfd": model, "geo": geoSet}, "7", "node")
	if err != nil || calc["slide"] != "map" {
		t.Fatalf("%v %v", err, calc["slide"])
	}
	a, _ := json.Marshal(body["cfd"].(map[string]any)["cases"])
	b, _ := json.Marshal(calc["cfd"].(map[string]any)["cases"])
	if string(a) != string(b) {
		t.Fatal("the cases of the mesh are not those of the calculation")
	}
	for _, bad := range []map[string]any{{"mesh": 1}, {"mesh": true, "draw": true}} {
		if _, err := ask(bad); err == nil {
			t.Errorf("%v: not refused", bad)
		}
	}
	c.ModelSlide = ""
	if _, err := ask(map[string]any{"mesh": true}); err == nil {
		t.Error("a mesh without a slide: not refused")
	}
}

// The faces of the mesh drawn are its polygons: the viewer finds them again in the triangles
func TestCfdMeshGlb(t *testing.T) {
	// a pentagon and two squares; the second starts at the corner of the first, and its first edge is where that one ends
	part := cfd.MeshPart{Kind: cfd.MeshBuilding, Name: "Nave", Points: [][3]float32{{0, 0, 0}, {1, 0, 0}, {1, 1, 0}, {0.5, 1.5, 0}, {0, 1, 0}, {-1, 1, 0}, {-1, 0, 0}},
		Counts: []uint32{5, 4, 4}, Corners: []uint32{0, 1, 2, 3, 4, 0, 4, 5, 6, 1, 2, 3, 4}}
	wall := part
	wall.Kind, wall.Name = cfd.MeshInlet, ""
	section := wall
	section.Kind = cfd.MeshSection
	glb, err := cfdMeshGlb(&cfd.Mesh{MeshInfo: cfd.MeshInfo{Direction: 270}, Parts: []cfd.MeshPart{wall, section, part}},
		&cfdMeshJob{Slide: "model", From: []string{heightTag}, Heights: []float64{12.1}, Analysed: []string{"Nave"}})
	if err != nil {
		t.Fatal(err)
	}
	size := binary.LittleEndian.Uint32(glb[12:])
	var doc struct {
		Nodes []struct {
			Name   string
			Extras map[string]any
		}
		Meshes []struct {
			Primitives []struct {
				Attributes map[string]int
				Indices    int
			}
		}
		Accessors   []struct{ BufferView, Count, ComponentType int }
		BufferViews []struct{ ByteOffset, ByteLength int }
	}
	if err := json.Unmarshal(glb[20:20+size], &doc); err != nil {
		t.Fatal(err)
	}
	if n := doc.Nodes[0]; n.Name != "ANALYSED Nave (12,1 m)" || n.Extras["collectionName"] != "Analysed" || n.Extras["polygons"] != "true" || n.Extras["backdrop"] != nil || n.Extras["faces"] != 3.0 {
		t.Fatalf("%+v", n)
	}
	if len(doc.Nodes) != 2 { // the section is not drawn
		t.Fatalf("%+v", doc.Nodes)
	}
	if n := doc.Nodes[1]; n.Extras["collectionName"] != cfdDomainGroup || n.Extras["backdrop"] != "true" {
		t.Fatalf("%+v", n)
	}
	p := doc.Meshes[0].Primitives[0]
	a := doc.Accessors[p.Indices]
	if len(p.Attributes) != 1 || a.Count != 3*(3+2+2) || a.ComponentType != 5125 {
		t.Fatalf("%+v %+v", p, a)
	}
	bin := glb[20+size+8:][doc.BufferViews[a.BufferView].ByteOffset:]
	index := make([]uint32, a.Count)
	for k := range index {
		index[k] = binary.LittleEndian.Uint32(bin[4*k:])
	}
	// as meshLines.ts reads them
	var faces [][]uint32
	for i := 0; i < len(index); {
		face := []uint32{index[i], index[i+1], index[i+2]}
		for i += 3; i < len(index) && index[i] == face[0] && index[i+1] == face[len(face)-1]; i += 3 {
			face = append(face, index[i+2])
		}
		faces = append(faces, face)
	}
	if fmt.Sprint(faces) != "[[0 1 2 3 4] [4 5 6 0] [1 2 3 4]]" {
		t.Fatalf("%v", faces)
	}
}
