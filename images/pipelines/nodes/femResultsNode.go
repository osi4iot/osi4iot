package nodes

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"sync"
	"time"

	"pipelines/common"
	"pipelines/logger"
	"pipelines/utils"

	"github.com/osi4iot/fem_go_lib/fem"
)

const femResultsTimeout = time.Minute

// FemResultsNode gives the results of a calculation of fem_runner (femResultsLogic.go): that of the message, the end of a
// FEM Runner, or the last one of a FEM model of the digital twin. Output 0: the values; output 1: the same message when
// one of its checks is not met. It only reads, so it may be in a View tab.
type FemResultsNode struct {
	BaseNode
	cfg *femResultsConfig
	// the report read last: a simulator asks for that of the same calculation many times
	mu     sync.Mutex
	lastId string
	last   *fem.Report
}

func CreateFemResultsNode(node common.NodeData, fm common.Manager, p common.Pipeline) (*FemResultsNode, error) {
	cfg, err := parseFemResultsConfig(node.Settings)
	if err != nil {
		fm.Log().Errorf("FemResultsNode %s: %v", node.NodeUid, err)
		return nil, fmt.Errorf("fem results node: %w", err)
	}
	return &FemResultsNode{BaseNode: newSignalBase(node, fm, p, "FemResults"), cfg: cfg}, nil
}

func (n *FemResultsNode) Start(ctx context.Context, log *logger.Logger, needReinitialization bool) {
	n.startSignalNode(ctx, log, n.processMessage)
}

func (n *FemResultsNode) processMessage(msg common.Message, log *logger.Logger) error {
	ctx, cancel := context.WithTimeout(n.Ctx, femResultsTimeout)
	defer cancel()
	payload := msg.GetPayload()
	var jobId string
	run, _ := payload["run"].(map[string]any)
	if n.cfg.Source == femResultsOfModel {
		job, err := n.lastOfModel(ctx)
		if err != nil {
			return err
		}
		jobId, run = job.Id, job.run(n.cfg.Model)
	} else {
		id, skip, err := femJobOfMessage(payload)
		if err != nil {
			return err
		}
		if skip != "" {
			n.HandleInfo(skip)
			return nil
		}
		jobId = id
	}
	report, err := n.report(ctx, jobId)
	if err != nil {
		return err
	}
	out, ok, err := n.cfg.payload(report)
	if err != nil {
		return err
	}
	out["jobId"] = jobId
	if run != nil {
		out["run"] = run
	}
	n.sendToOutput(emitMessage(msg, msg.GetTopic(), out), femResultsOutput, log)
	if !ok {
		copied, err := plainOf(out)
		if err != nil {
			return err
		}
		n.sendToOutput(emitMessage(msg, msg.GetTopic(), copied), femResultsOutputFails, log)
	}
	return nil
}

// lastOfModel is the last calculation of the model that has its results.
func (n *FemResultsNode) lastOfModel(ctx context.Context) (femJobAnswer, error) {
	var a femJobAnswer
	path := fmt.Sprintf("/fem_model_last_run/%s/%s?model=%s&version=%d", n.GetGroupId(), n.GetDigitalTwinId(), url.QueryEscape(n.cfg.Model), n.cfg.Version)
	status, answer, err := n.Fm.FemJobRequest(ctx, http.MethodGet, path, nil)
	if err != nil {
		return a, fmt.Errorf("the last calculation of the FEM model %s: %w", n.cfg.Model, err)
	}
	if err := json.Unmarshal(answer, &a); status != http.StatusOK || err != nil || !femJobIdFormat.MatchString(a.Id) {
		if a.Message == "" {
			a.Message = fmt.Sprintf("admin_api answered %d", status)
		}
		return a, fmt.Errorf("the last calculation of the FEM model %s: %s", n.cfg.Model, a.Message)
	}
	return a, nil
}

// report reads the report of a calculation from the bucket.
func (n *FemResultsNode) report(ctx context.Context, jobId string) (*fem.Report, error) {
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.lastId == jobId {
		return n.last, nil
	}
	client, bucket := n.Fm.GetS3Client(), n.Fm.GetS3BucketName()
	if client == nil || bucket == "" {
		return nil, fmt.Errorf("the bucket is not available")
	}
	key := femJobFolder(n.GetOrgId(), n.GetGroupId(), jobId) + "/out/" + femReportFile
	data, found, err := utils.GetS3Object(ctx, client, bucket, key)
	switch {
	case err != nil:
		return nil, fmt.Errorf("the results of the calculation %s: %w", jobId, err)
	case !found:
		return nil, fmt.Errorf("the calculation %s has no report of its results: they have been removed, or it is not of a FEM model (viewer, solve or a parametric study)", jobId)
	case len(data) > femResultsMaxSize:
		return nil, fmt.Errorf("the report of the calculation %s has %d MB", jobId, len(data)>>20)
	}
	var r fem.Report
	if err := json.Unmarshal(data, &r); err != nil {
		return nil, fmt.Errorf("the report of the calculation %s: %w", jobId, err)
	}
	n.lastId, n.last = jobId, &r
	return &r, nil
}
