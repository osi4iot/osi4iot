package nodes

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"math"
	"time"

	"github.com/osi4iot/fem_go_lib/cfd"

	"pipelines/utils"
)

// The mesh of a wind around buildings, to see it (docs/cfd_viento.md §21). payload.cfd.mesh sends a job cfd_wind that only
// makes the mesh of a direction, with the case and the tools of its calculation (cfd.MakeMesh): the same cells. Its file
// has the faces of those cells on each building, the ground and the box, and those between the two sides of an upright
// section along the wind. When the job ends the node draws them, polygon by polygon, as the 3D model of the slide of the
// calculation model, with the collections and colours of the geometry (femRunnerCfdModel.go).

const (
	cfdMeshFile = "mesh.bin" // of femgo (cmd/femgo/job_cfd.go)
	// a slide admits a model of 50 MB (admin_api SLIDE_SCENE_MAX_BYTES)
	cfdMeshMaxBytes = 50 << 20
)

// cfdMeshJob is what the node keeps of a job of a mesh, to draw it when it ends
type cfdMeshJob struct {
	Slide    string    `json:"slide"`
	From     []string  `json:"from"`    // where the height of each building comes from
	Heights  []float64 `json:"heights"` // of each building
	Analysed []string  `json:"analysed,omitempty"`
}

// meshPayload is the payload of a job of the mesh, instead of that of its winds. Of its geo set it has only the name, which
// admin_api asks for: a femgo that does not know the mesh yet refuses it for its grid, instead of calculating for hours.
func (r *cfdRequest) meshPayload(model, geoSet map[string]any) map[string]any {
	job := &cfdMeshJob{Slide: r.c.ModelSlide, From: r.from, Analysed: r.analysed}
	cases, _ := model["cases"].(map[string]any)
	buildings, _ := cases["buildings"].([]map[string]any)
	for _, b := range buildings {
		h, _ := b["height"].(float64)
		job.Heights = append(job.Heights, h)
	}
	return map[string]any{"fem_runner_type": "cfd_wind", "cfdMesh": job, "geo": map[string]any{"name": geoSet["name"]},
		"cfd": map[string]any{"cases": model["cases"], "times": []any{}, "mesh": map[string]any{"direction": r.strongestFrom()}}}
}

// finishMesh draws the mesh of a job that is done in its slide, and adds to the end message where
func (n *FemRunnerNode) finishMesh(job *femRunnerJob, end map[string]any) error {
	ctx, cancel := context.WithTimeout(n.Ctx, 3*time.Minute)
	defer cancel()
	client, bucket := n.Fm.GetS3Client(), n.Fm.GetS3BucketName()
	if client == nil || bucket == "" {
		return errors.New("there is no bucket")
	}
	data, found, err := utils.GetS3Object(ctx, client, bucket, femJobFolder(n.GetOrgId(), n.GetGroupId(), job.JobId)+"/out/"+cfdMeshFile)
	if err != nil {
		return err
	}
	if !found {
		return errors.New("the job left no mesh")
	}
	mesh, err := cfd.ReadMesh(bytes.NewReader(data))
	if err != nil {
		return err
	}
	glb, err := cfdMeshGlb(mesh, job.Mesh)
	if err != nil {
		return err
	}
	if err := n.saveCfdModel(ctx, job.Mesh.Slide, glb); err != nil {
		return err
	}
	end["drawn"], end["slide"] = true, job.Mesh.Slide
	return nil
}

// cfdMeshGlb is the mesh of a case as a binary glTF, in the axes of cfdModelGlb
func cfdMeshGlb(m *cfd.Mesh, job *cfdMeshJob) ([]byte, error) {
	w := newGlbWriter()
	wind := fmt.Sprintf("wind from %g°", math.Round(m.Direction))
	for _, p := range m.Parts {
		extras := map[string]any{}
		switch p.Kind {
		case cfd.MeshBuilding:
			height := 0.0
			if p.Index < len(job.Heights) {
				height = job.Heights[p.Index]
			}
			name, from, extras := cfdBuildingObject(p.Name, p.Index, job.From, height)
			name, group := cfdObjectName(name, from, height, job.Analysed)
			w.addPolygons(name, group, p, extras)
		case cfd.MeshSurface:
			name, group := cfdObjectName(p.Name, "scene", 0, job.Analysed)
			w.addPolygons(name, group, p, extras)
		case cfd.MeshGround:
			w.addPolygons("Ground", "ground", p, extras)
		case cfd.MeshAround:
			w.addPolygons("Ground around", "domainGround", p, extras)
		case cfd.MeshInlet:
			w.addPolygons("Inlet, "+wind, "inlet", p, extras)
		case cfd.MeshOutlet:
			w.addPolygons("Outlet, "+wind, "outlet", p, extras)
		case cfd.MeshSides:
			w.addPolygons("Sides, the air slips", "slip", p, extras)
		case cfd.MeshTop:
			w.addPolygons("Top, the air slips", "slip", p, extras)
		case cfd.MeshSection:
			w.addPolygons("Cells along the "+wind, "section", p, extras)
		}
	}
	glb, err := w.bytes()
	if err == nil && len(glb) > cfdMeshMaxBytes {
		return nil, fmt.Errorf("the mesh drawn has %d MB, and a slide admits %d MB: larger cells or a smaller area", len(glb)>>20, cfdMeshMaxBytes>>20)
	}
	return glb, err
}

// addPolygons adds the faces of a part of a mesh. Each is a fan of triangles from one of its corners, and never from that of
// the one before when it would go on with it: so the viewer knows the polygons, and draws their edges (extras.polygons,
// meshLines.ts). They have no normals: the faces are flat (glTF 2.0, 3.7.2.1).
func (w *glbWriter) addPolygons(name, material string, p cfd.MeshPart, extras map[string]any) {
	if len(p.Counts) == 0 {
		return
	}
	extras["polygons"], extras["faces"] = "true", len(p.Counts)
	if cfdModelGroups[w.materials[material]].wall {
		extras["backdrop"] = "true"
	}
	points := make([][3]float32, len(p.Points))
	lo, hi := [3]float32{math.MaxFloat32, math.MaxFloat32, math.MaxFloat32}, [3]float32{-math.MaxFloat32, -math.MaxFloat32, -math.MaxFloat32}
	for k, q := range p.Points {
		points[k] = [3]float32{q[0], q[2], -q[1]}
		for a := range 3 {
			lo[a], hi[a] = min(lo[a], points[k][a]), max(hi[a], points[k][a])
		}
	}
	index := make([]uint32, 0, 3*(len(p.Corners)-2*len(p.Counts)))
	at := 0
	for _, count := range p.Counts {
		n := int(count)
		face := p.Corners[at : at+n]
		at += n
		start := 0
		if l := len(index); l > 0 && index[l-3] == face[0] && index[l-1] == face[1] {
			start = 1
		}
		for k := 1; k+1 < n; k++ {
			index = append(index, face[start], face[(start+k)%n], face[(start+k+1)%n])
		}
	}
	position := w.view(points, 12*len(points), 34962, 5126, len(points), "VEC3")
	w.accessors[position]["min"], w.accessors[position]["max"] = lo, hi
	indices := w.view(index, 4*len(index), 34963, 5125, len(index), "SCALAR")
	w.object(name, material, map[string]any{"attributes": map[string]any{"POSITION": position}, "indices": indices}, extras)
}
