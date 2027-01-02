package nodes

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strconv"

	"pipelines/function_library"
	"pipelines/utils"

	"github.com/Ingenimax/agent-sdk-go/pkg/interfaces"
)

// The FEM jobs of an AI agent (docs/fem_runner.md, 9.2): a model too large for the time of fem_solver__solve goes to
// fem_runner, through admin_api, with fem_solver__submit; fem_solver__job tells how it goes. The results of a job of
// kind viewer go to the slide the user sees, as those of fem_solver__solve.

// femJobAccess is what the tools need from the agent's node (nil: the tools are not offered).
type femJobAccess interface {
	submitFemJob(ctx context.Context, model map[string]any, kind string, maxSeconds int) (map[string]any, error)
	femJob(ctx context.Context, jobId string) (map[string]any, error)
	// the last one that the user confirmed; "" none
	lastFemJob(ctx context.Context) (string, error)
}

var femJobIdPattern = regexp.MustCompile(`^fj_[A-Za-z0-9]{8,60}$`)

func (f *femTools) jobTools() []interfaces.Tool {
	object, kind := "object", ""
	if f.asText {
		object, kind = "string", ", as JSON text"
	}
	return []interfaces.Tool{
		&femTool{name: "submit", run: f.submit, params: map[string]interfaces.ParameterSpec{
			"model":       {Type: object, Description: "The model" + kind + ", whole."},
			"model_id":    {Type: "string", Description: "Instead of model: an earlier model_id, \"last\", \"shown\" or \"attached:…\"."},
			"changes":     {Type: object, Description: "With model_id: JSON merge patch" + kind + " with only what changes."},
			"kind":        {Type: "string", Enum: []any{"viewer", "solve"}, Description: "viewer (default): its results go to the slide the user sees; solve: only the numbers, read with fem_solver__job."},
			"max_seconds": {Type: "integer", Description: "The longest it may take; omitted: the limit of the server (1 h)."},
		}, description: "Sends a model to the FEM calculation server, for a model too large or too slow for fem_solver__solve " +
			"(it said so, or it timed out). Check the model first with fem_solver__solve on a coarse mesh, then send the fine one. " +
			"It is not sent until the user presses the button of the card that the chat shows with your answer. Then it goes on in the server " +
			"(minutes or hours), and its results appear in the slide by themselves. Only for an Editor of the group."},
		&femTool{name: "job", run: f.job, params: map[string]interfaces.ParameterSpec{
			"job_id": {Type: "string", Description: "The job; omitted: the last one that the user sent from the chat."},
		}, description: "How a FEM job sent with fem_solver__submit goes: queued, running, done, failed, cancelled or timeout, its CPU time and, " +
			"for a job of kind solve that is done, the summary of its result."},
	}
}

func (f *femTools) submit(ctx context.Context, args map[string]any) (any, error) {
	if f.jobs == nil {
		return nil, errors.New("the FEM calculation server is not available to this agent")
	}
	kind, _ := args["kind"].(string)
	if kind == "" {
		kind = "viewer"
	}
	if kind != "viewer" && kind != "solve" {
		return nil, errors.New("kind must be viewer or solve")
	}
	maxSeconds := 0
	if v, ok := args["max_seconds"]; ok {
		n, ok := toNumber(v)
		if !ok || n < 1 || n != float64(int(n)) {
			return nil, errors.New("max_seconds must be a whole number of seconds")
		}
		maxSeconds = int(n)
	}
	_, id, err := f.model(ctx, args)
	if err != nil {
		return nil, err
	}
	model := f.modelOf(id)
	if model == nil {
		return nil, errors.New("the model is not there any more: send it whole")
	}
	out, err := f.jobs.submitFemJob(ctx, model, kind, maxSeconds)
	if err != nil {
		return nil, err
	}
	out["model_id"] = id
	return out, nil
}

func (f *femTools) job(ctx context.Context, args map[string]any) (any, error) {
	if f.jobs == nil {
		return nil, errors.New("the FEM calculation server is not available to this agent")
	}
	jobId, _ := args["job_id"].(string)
	if jobId == "" {
		last, err := f.jobs.lastFemJob(ctx)
		if err != nil {
			return nil, err
		}
		if last == "" {
			return nil, errors.New("the user has sent no calculation from this chat: if there is a card waiting, its button was not pressed")
		}
		jobId = last
	}
	if !femJobIdPattern.MatchString(jobId) {
		return nil, errors.New("job_id is that of a job (fj_…), or none: the last one")
	}
	out, err := f.jobs.femJob(ctx, jobId)
	if err != nil {
		return nil, err
	}
	return rounded(out)
}

// submitFemJob proposes to send a model of the agent to fem_runner, for the user who asked (an Editor of the group), who
// confirms it in the chat (aiAgentConfirm.go).
func (n *AiAgentNode) submitFemJob(ctx context.Context, model map[string]any, kind string, maxSeconds int) (map[string]any, error) {
	body := map[string]any{"kind": kind, "model": model}
	if maxSeconds > 0 {
		body["maxSeconds"] = maxSeconds
	}
	slide := ""
	if kind == "viewer" {
		if slide = femShowSlide(n.femModelSlideOf(), n.femSlideOf()); slide != "" {
			fem, err := function_library.AgentTarget(ctx, n, n.Fm, slide)
			if err != nil {
				return nil, err
			}
			body["slide"], body["fem"] = slide, fem
		}
	}
	card := proposalCard{Title: "Calculate a finite element model", Description: "The model made in this conversation, on the calculation server.", Slide: slide}
	problem, _ := model["problem"].(string)
	card.Values = []proposalValue{{Name: "problem", Value: cmp.Or(cardText(problem), "structural")}}
	if maxSeconds > 0 {
		card.Values = append(card.Values, proposalValue{Name: "at most", Value: strconv.Itoa(maxSeconds), Unit: "s"})
	}
	if kind == "solve" {
		card.Description += " It gives only its numbers, for this chat."
	}
	if err := n.proposeJob(ctx, card, body); err != nil {
		return nil, err
	}
	out := waiting("The calculation")
	out["kind"] = kind
	if slide != "" {
		out["slide"] = slide
	}
	return out, nil
}

// proposeJob proposes a FEM job (the body of POST /fem_job) to the user who asks.
func (n *AiAgentNode) proposeJob(ctx context.Context, card proposalCard, body map[string]any) error {
	sender, err := n.promptPerson()
	if err != nil {
		return err
	}
	if role, err := n.roleOf(ctx, sender.User); err != nil || !role.EditsFemModels() {
		return errors.New("only an Editor of the group, if its role does not take it away, can send calculations to the server: tell the user")
	}
	body["digitalTwinId"], body["source"], body["nodeUid"], body["nodeName"] = n.GetDigitalTwinId(), "agent", n.NodeUid, n.Name
	body["userName"], body["byEditor"] = sender.User, true
	card.Kind, card.Effects = proposalJob, []string{"costly"}
	return n.propose(ctx, &agentProposal{Card: card}, body)
}

// femJob is a job of the group as admin_api keeps it, with the summary of the result of a job solve that is done.
func (n *AiAgentNode) femJob(ctx context.Context, jobId string) (map[string]any, error) {
	status, answer, err := n.Fm.FemJobRequest(ctx, http.MethodGet, fmt.Sprintf("/fem_job/%s/%s", n.GetGroupId(), jobId), nil)
	if err != nil {
		return nil, err
	}
	if status == http.StatusNotFound {
		return nil, fmt.Errorf("there is no FEM job %s in this group", jobId)
	}
	if status != http.StatusOK {
		return nil, fmt.Errorf("the server answered %d", status)
	}
	var a femJobAnswer
	if err := json.Unmarshal(answer, &a); err != nil {
		return nil, err
	}
	out := map[string]any{"job_id": jobId, "kind": a.Kind, "state": a.State, "attempts": a.Attempt,
		"cpu_seconds": a.CpuSeconds, "wall_seconds": a.WallSeconds}
	if a.Error != "" {
		out["error"] = a.Error
	}
	if a.Slide != "" {
		out["slide"], out["fem"] = a.Slide, a.Fem
	}
	if a.PointsTotal > 0 {
		out["done"], out["total"] = a.PointsDone, a.PointsTotal
	}
	if len(a.Warnings) > 0 {
		out["warnings"] = a.Warnings
	}
	if a.Kind == "solve" && a.State == "done" {
		if summary := n.femJobSummary(ctx, jobId); summary != nil {
			out["summary"] = summary
		}
	}
	return out, nil
}

// femJobSummary is the summary of result.json of a job solve (nil if it cannot be read)
func (n *AiAgentNode) femJobSummary(ctx context.Context, jobId string) any {
	client, bucket := n.Fm.GetS3Client(), n.Fm.GetS3BucketName()
	if client == nil || bucket == "" {
		return nil
	}
	data, found, err := utils.GetS3Object(ctx, client, bucket, femJobFolder(n.GetOrgId(), n.GetGroupId(), jobId)+"/out/result.json")
	if err != nil || !found {
		return nil
	}
	var result struct {
		Summary any `json:"summary"`
	}
	if json.Unmarshal(data, &result) != nil {
		return nil
	}
	return result.Summary
}
