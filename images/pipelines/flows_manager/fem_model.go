package flows_manager

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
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
// drawing is written, beside them, in draft/<revision>/. The summary and the problems of each one go to admin_api, which
// gives each preparation to one replica (fem_model_claim). One that ends this process is tried again, a few times.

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

// femModelClaim is what there is to prepare: a file (Source), or the mesh and the data of a draft.
type femModelClaim struct {
	Folder        string `json:"folder"`
	VersionFolder string `json:"versionFolder"`
	Source        string `json:"source"`
	Mesh          string `json:"mesh"`
	Data          string `json:"data"`
	Origin        string `json:"origin"`
	Revision      string `json:"revision"`
}

func (c *femModelClaim) valid() bool {
	return c.Folder != "" && c.VersionFolder != "" && (c.Source != "" || c.Mesh != "" && c.Data != "")
}

type femModelResult struct {
	Revision string             `json:"revision,omitempty"` // of a draft
	State    string             `json:"state"`              // ready, invalid (it is seen, but cannot be calculated), failed
	Origin   string             `json:"origin,omitempty"`
	MeshHash string             `json:"meshHash,omitempty"`
	Summary  *femmodel.Summary  `json:"summary,omitempty"`
	Problems []femmodel.Problem `json:"problems,omitempty"`
	Error    string             `json:"error,omitempty"`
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
		refused, ok := errors.AsType[*femmodel.SourceError](err)
		if !ok {
			// (it is not the fault of the file: it is tried again)
			return err
		}
		result = &femModelResult{State: "failed", Error: refused.Message}
	}
	result.Revision = claim.Revision
	status, body, err = fm.FemJobRequest(ctx, http.MethodPost, "/fem_model_prepared/"+of, result)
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

func (fm *FlowsManager) makeFemModel(ctx context.Context, claim *femModelClaim) (*femModelResult, error) {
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
	var p *femmodel.Prepared
	var hash string
	if claim.Source != "" {
		file, err := download(claim.Source, "source"+path.Ext(claim.Source))
		if err != nil {
			return nil, err
		}
		if p, err = readFemModel(file, limits); err != nil {
			return nil, err
		}
		hash = femmodel.Hash(p.Mesh)
		files[claim.Folder+"/mesh/"+hash+"/mesh.json.gz"] = p.Mesh
		files[claim.VersionFolder+"/data.json.gz"] = p.Data
	} else {
		mesh, err := download(claim.Mesh, "mesh")
		if err != nil {
			return nil, err
		}
		data, err := download(claim.Data, "data")
		if err != nil {
			return nil, err
		}
		if p, err = readFemDraft(mesh, data, claim.Origin, limits); err != nil {
			return nil, err
		}
		hash = path.Base(path.Dir(claim.Mesh))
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
	state := "ready"
	if !p.Valid {
		state = "invalid"
	}
	return &femModelResult{State: state, Origin: p.Origin, MeshHash: hash, Summary: &p.Summary, Problems: p.Problems}, nil
}

// caughtInModel makes a panic of the library the error of a model that cannot be read.
func caughtInModel(err *error) {
	if x := recover(); x != nil {
		*err = &femmodel.SourceError{Message: fmt.Sprintf("the model could not be read: %v", x)}
	}
}

// readFemDraft prepares the data that an Editor changed, over the mesh they are of.
func readFemDraft(mesh, data, origin string, limits femmodel.Limits) (p *femmodel.Prepared, err error) {
	defer caughtInModel(&err)
	text, err := femmodel.JoinFiles(mesh, data, 2*maxFemModelBytes)
	if err != nil {
		return nil, err
	}
	var model map[string]any
	if err := json.Unmarshal(text, &model); err != nil {
		return nil, &femmodel.SourceError{Message: fmt.Sprintf("the data are not those of a FEM model: %v", err)}
	}
	return femmodel.Prepare(model, origin, nil, limits)
}

// readFemModel reads and prepares a file.
func readFemModel(file string, limits femmodel.Limits) (p *femmodel.Prepared, err error) {
	defer caughtInModel(&err)
	model, origin, warnings, err := femmodel.Read(file, limits)
	if err != nil {
		return nil, err
	}
	return femmodel.Prepare(model, origin, warnings, limits)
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
