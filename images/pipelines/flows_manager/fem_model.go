package flows_manager

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"runtime/debug"
	"sync"
	"time"

	"github.com/osi4iot/fem_go_lib/femmodel"

	"pipelines/common"
	"pipelines/utils"
)

// FEM models
//
// The FEM models of a digital twin (its tab FEM Models, docs/modelos_fem.md) arrive as the file of the program they come
// from. When admin_api announces one (femModel "create") it is read here once, and what the tab shows goes to the bucket,
// gzip of JSON, in the folder of the model (admin_api femModelStore.ts):
//
//	mesh/<hash>/mesh.json.gz       its nodes, elements and groups
//	versions/<n>/data.json.gz      the other keys of the model
//	versions/<n>/view.json.gz      its drawing
//
// A draft (version 0: what an Editor changed and has not saved) has its data already, over the mesh of a version: only its
// drawing is written, beside them, in draft/<revision>/. That of a scene meshed again, or of another file, takes the data
// that the model had. The summary and the problems of each one go to admin_api, which gives each preparation to one replica
// (fem_model_claim). One that ends this process is tried again, a few times. The CAD files, which Gmsh meshes, and the
// models that need more memory than there is here are for fem_runner (admin_api femModelPrepare.ts).

const (
	// admin_api takes one as lost a little later (femModelDAL.ts)
	prepareFemModelTimeout = 8 * time.Minute
	// what a model takes while it is prepared, measured with solids of up to 750 000 elements: 5.2 kB per element and 30
	// times its text
	femModelBytesPerElement = 6 << 10
	femModelBytesPerByte    = 32
	maxFemModelBytes        = 256 << 20
	maxFemModelElements     = 1_000_000
)

// of the data of a model that an AI agent reads (admin_api takes drafts of 8 MB)
const maxFemDataBytes = 16 << 20

// one at a time in each replica, for its memory
var femModelTurn sync.Mutex

// femModelLimits are those of a model that may use up to half the memory of this process (GOMEMLIMIT, set by the CLI).
func femModelLimits(memoryLimit int64) femmodel.Limits {
	const assumed = 4 << 30 // no limit is set
	if memoryLimit <= 0 || memoryLimit > 1<<50 {
		memoryLimit = assumed
	}
	budget := memoryLimit / 2
	return femmodel.Limits{
		MaxBytes:    min(maxFemModelBytes, budget/femModelBytesPerByte),
		MaxElements: int(min(maxFemModelElements, budget/femModelBytesPerElement)),
	}
}

// PrepareFemModel prepares a version of a FEM model. Called on admin_api's femModel "create" message.
func (fm *FlowsManager) PrepareFemModel(ctx context.Context, femModelId, groupId string, version int) {
	common.Go(fm.log, "FEM model", func() {
		femModelTurn.Lock()
		defer femModelTurn.Unlock()
		ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), prepareFemModelTimeout)
		defer cancel()
		if err := fm.prepareFemModel(ctx, femModelId, groupId, version); err != nil {
			fm.log.Errorf("FEM model %s, version %d: %v", femModelId, version, err)
		}
	})
}

// femModelClaim is what there is to prepare: a file (Source), with the model whose data it keeps, if any (Mesh and Data), or
// the mesh and the data of a draft.
type femModelClaim struct {
	Folder        string          `json:"folder"`
	VersionFolder string          `json:"versionFolder"`
	Source        string          `json:"source"`
	Meshing       json.RawMessage `json:"meshing"`  // how a geometry is meshed, with the groups that people named
	KeepFile      bool            `json:"keepFile"` // the data of the file, and not those of the model
	Geometry      bool            `json:"geometry"` // of a scene: it is only drawn, without a mesh yet
	Mesh          string          `json:"mesh"`
	Data          string          `json:"data"`
	Origin        string          `json:"origin"`
	Revision      string          `json:"revision"`
}

func (c *femModelClaim) valid() bool {
	return c.Folder != "" && c.VersionFolder != "" && (c.Source != "" || c.Mesh != "" && c.Data != "")
}

// femModelResult is what admin_api is told: readPrepared of its femModelRequests.ts
type femModelResult struct {
	*femmodel.Result
	Revision string `json:"revision,omitempty"` // of a draft
}

func (fm *FlowsManager) prepareFemModel(ctx context.Context, femModelId, groupId string, version int) error {
	if fm.S3Client == nil || fm.S3BucketName == "" {
		return errors.New("no S3 client")
	}
	of := fmt.Sprintf("%s/%s/%d", groupId, femModelId, version)
	status, body, err := fm.FemJobRequest(ctx, http.MethodPost, "/fem_model_claim/"+of, struct{}{})
	if err != nil {
		return err
	}
	if status == http.StatusConflict || status == http.StatusNotFound {
		return nil // another replica has it, or it was deleted
	}
	var claim femModelClaim
	if status != http.StatusOK || json.Unmarshal(body, &claim) != nil || !claim.valid() {
		return fmt.Errorf("admin_api answered %d: %.300s", status, body)
	}

	start := time.Now()
	result, err := fm.makeFemModel(ctx, &claim)
	if err != nil {
		refused, ok := femmodel.Refused(err)
		if !ok {
			// (it is not the fault of the file: it is tried again)
			return err
		}
		result = refused
	}
	status, body, err = fm.FemJobRequest(ctx, http.MethodPost, "/fem_model_prepared/"+of, femModelResult{result, claim.Revision})
	if err != nil {
		return err
	}
	if status == http.StatusNotFound || status == http.StatusConflict {
		// deleted, or (a draft) changed or saved meanwhile: what was uploaded after that would stay for ever
		if claim.Revision != "" {
			return utils.DeleteS3Prefix(ctx, fm.S3Client, fm.S3BucketName, claim.VersionFolder+"/")
		}
		if status, _, err := fm.FemJobRequest(ctx, http.MethodGet, "/fem_model/"+groupId+"/"+femModelId, nil); err == nil && status == http.StatusNotFound {
			return utils.DeleteS3Prefix(ctx, fm.S3Client, fm.S3BucketName, claim.Folder+"/")
		}
		return nil
	}
	if status != http.StatusOK {
		return fmt.Errorf("admin_api answered %d: %.300s", status, body)
	}
	fm.log.Infof("FEM model %s, version %d: %s (took %v)", femModelId, version, result.State, time.Since(start).Round(time.Millisecond))
	return nil
}

func (fm *FlowsManager) makeFemModel(ctx context.Context, claim *femModelClaim) (*femmodel.Result, error) {
	dir, err := os.MkdirTemp("", "femmodel_")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(dir)
	download := func(key, name string) (string, error) {
		file := filepath.Join(dir, name)
		return file, utils.DownloadS3File(ctx, fm.S3Client, fm.S3BucketName, key, file)
	}
	limits := femModelLimits(debug.SetMemoryLimit(-1))
	files := map[string][]byte{}
	var mesh, data string
	if claim.Mesh != "" {
		if mesh, err = download(claim.Mesh, "mesh"); err != nil {
			return nil, err
		}
		if data, err = download(claim.Data, "data"); err != nil {
			return nil, err
		}
	}
	var p *femmodel.Prepared
	var result *femmodel.Result
	if claim.Source != "" {
		meshing, err := femmodel.ReadMeshing(claim.Meshing)
		if err != nil {
			return nil, err
		}
		file, err := download(claim.Source, "source"+path.Ext(claim.Source))
		if err != nil {
			return nil, err
		}
		if p, err = readFemModel(ctx, &femmodel.Source{File: file, Meshing: meshing, Mesh: mesh, Data: data, KeepFile: claim.KeepFile, Geometry: claim.Geometry, Dir: dir, Limits: limits}); err != nil {
			return nil, err
		}
		result = p.Result()
		files[claim.Folder+"/mesh/"+result.MeshHash+"/mesh.json.gz"] = p.Mesh
		files[claim.VersionFolder+"/data.json.gz"] = p.Data
	} else {
		// (of a geometry, the groups that were named since: the mesh is the same, with others)
		var meshing *femmodel.Meshing
		if len(claim.Meshing) > 0 {
			if meshing, err = femmodel.ReadMeshing(claim.Meshing); err != nil {
				return nil, err
			}
		}
		if p, err = readFemDraft(mesh, data, meshing, claim.Origin, limits); err != nil {
			return nil, err
		}
		result = p.Result()
		if p.MeshChanged {
			files[claim.Folder+"/mesh/"+result.MeshHash+"/mesh.json.gz"] = p.Mesh
		} else {
			result.MeshHash = path.Base(path.Dir(claim.Mesh))
		}
	}
	files[claim.VersionFolder+"/view.json.gz"] = p.View
	for key, data := range files {
		packed, err := gzipped(data)
		if err != nil {
			return nil, err
		}
		out := filepath.Join(dir, "out")
		if err := os.WriteFile(out, packed, 0o600); err != nil {
			return nil, err
		}
		// (a version does not change: the browsers keep its files)
		if err := utils.UploadFileToS3WithContext(ctx, fm.S3Client, fm.S3BucketName, out, key, femSetCacheControl); err != nil {
			return nil, err
		}
	}
	return result, nil
}

// caughtInModel makes a panic of the library the error of a model that cannot be read.
func caughtInModel(err *error) {
	if x := recover(); x != nil {
		*err = &femmodel.SourceError{Message: fmt.Sprintf("the model could not be read: %v", x)}
	}
}

// readFemDraft prepares the data that an Editor changed, over the mesh they are of.
func readFemDraft(mesh, data string, meshing *femmodel.Meshing, origin string, limits femmodel.Limits) (p *femmodel.Prepared, err error) {
	defer caughtInModel(&err)
	return femmodel.PrepareData(mesh, data, meshing, origin, 2*maxFemModelBytes, limits)
}

// readFemModel reads or meshes a file and prepares it.
func readFemModel(ctx context.Context, s *femmodel.Source) (p *femmodel.Prepared, err error) {
	defer caughtInModel(&err)
	return femmodel.PrepareSource(ctx, s)
}

func gzipped(data []byte) ([]byte, error) {
	var b bytes.Buffer
	w := gzip.NewWriter(&b)
	if _, err := w.Write(data); err != nil {
		return nil, err
	}
	if err := w.Close(); err != nil {
		return nil, err
	}
	return b.Bytes(), nil
}

// FemModelData reads the data of a FEM model: what an AI agent shows of it, and starts a proposal from.
func (fm *FlowsManager) FemModelData(ctx context.Context, key string) (map[string]any, error) {
	if fm.S3Client == nil || fm.S3BucketName == "" {
		return nil, errors.New("no S3 client")
	}
	packed, found, err := utils.GetS3Object(ctx, fm.S3Client, fm.S3BucketName, key)
	if err != nil {
		return nil, err
	}
	if !found {
		return nil, errors.New("the data of the model are not there")
	}
	z, err := gzip.NewReader(bytes.NewReader(packed))
	if err != nil {
		return nil, err
	}
	text, err := io.ReadAll(io.LimitReader(z, maxFemDataBytes+1))
	if err != nil {
		return nil, err
	}
	if len(text) > maxFemDataBytes {
		return nil, fmt.Errorf("the data of the model have more than %d MB", maxFemDataBytes>>20)
	}
	var data map[string]any
	return data, json.Unmarshal(text, &data)
}

// CheckFemModel prepares some data over the mesh of a model, as if they were its draft, and keeps nothing.
func (fm *FlowsManager) CheckFemModel(ctx context.Context, meshKey string, data map[string]any, origin string) (*femmodel.Result, error) {
	if fm.S3Client == nil || fm.S3BucketName == "" {
		return nil, errors.New("no S3 client")
	}
	if !femModelTurn.TryLock() {
		return nil, errors.New("another FEM model is being prepared now: try again in a minute")
	}
	defer femModelTurn.Unlock()
	dir, err := os.MkdirTemp("", "femmodel_")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(dir)
	mesh, changed := filepath.Join(dir, "mesh"), filepath.Join(dir, "data")
	if err := utils.DownloadS3File(ctx, fm.S3Client, fm.S3BucketName, meshKey, mesh); err != nil {
		return nil, err
	}
	text, err := json.Marshal(data)
	if err != nil {
		return nil, err
	}
	packed, err := gzipped(text)
	if err != nil {
		return nil, err
	}
	if err := os.WriteFile(changed, packed, 0o600); err != nil {
		return nil, err
	}
	p, err := readFemDraft(mesh, changed, nil, origin, femModelLimits(debug.SetMemoryLimit(-1)))
	if refused, ok := femmodel.Refused(err); ok {
		return refused, nil
	}
	if err != nil {
		return nil, err
	}
	return p.Result(), nil
}
