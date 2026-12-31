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
// and its summary and problems, to admin_api, which gives each preparation to one replica (fem_model_claim). One that ends
// this process is tried again, a few times.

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

type femModelResult struct {
	State    string             `json:"state"` // ready, invalid (it is seen, but cannot be calculated), failed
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
	var claim struct{ Folder, Source string }
	if status != http.StatusOK || json.Unmarshal(body, &claim) != nil || claim.Folder == "" || claim.Source == "" {
		return fmt.Errorf("admin_api answered %d: %.300s", status, body)
	}

	start := time.Now()
	result, err := fm.makeFemModel(ctx, claim.Folder, claim.Source, version)
	if err != nil {
		refused, ok := errors.AsType[*femmodel.SourceError](err)
		if !ok {
			// (it is not the fault of the file: it is tried again)
			return err
		}
		result = &femModelResult{State: "failed", Error: refused.Message}
	}
	status, body, err = fm.FemJobRequest(ctx, http.MethodPost, "/fem_model_prepared/"+of, result)
	if err != nil {
		return err
	}
	if status == http.StatusNotFound || status == http.StatusConflict {
		// deleted meanwhile: what was uploaded after that would stay for ever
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

func (fm *FlowsManager) makeFemModel(ctx context.Context, folder, source string, version int) (*femModelResult, error) {
	dir, err := os.MkdirTemp("", "femmodel_")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(dir)
	file := filepath.Join(dir, "source"+path.Ext(source))
	if err := utils.DownloadS3File(ctx, fm.S3Client, fm.S3BucketName, source, file); err != nil {
		return nil, err
	}
	p, err := readFemModel(file, femModelLimits(debug.SetMemoryLimit(-1)))
	if err != nil {
		return nil, err
	}
	hash := femmodel.Hash(p.Mesh)
	ofVersion := fmt.Sprintf("%s/versions/%d/", folder, version)
	for key, data := range map[string][]byte{
		folder + "/mesh/" + hash + "/mesh.json.gz": p.Mesh,
		ofVersion + "data.json.gz":                 p.Data,
		ofVersion + "view.json.gz":                 p.View,
	} {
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

// readFemModel reads and prepares a file. A file that makes it panic is one that cannot be read.
func readFemModel(file string, limits femmodel.Limits) (p *femmodel.Prepared, err error) {
	defer func() {
		if x := recover(); x != nil {
			err = &femmodel.SourceError{Message: fmt.Sprintf("the model could not be read: %v", x)}
		}
	}()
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
