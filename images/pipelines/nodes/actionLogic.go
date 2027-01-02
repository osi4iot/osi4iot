package nodes

// Action node logic (pure): the operations of a digital twin that someone can launch (docs/pestanas_pipeline.md §6), with
// their name, parameters, who may launch them and what happens when they are already running.
//
// An execution is one entry in the digital twin's KV, so that all the replicas of pipelines know it. It lasts while something
// holds it: a replica with messages of it in its wires (a hold that it renews) or a job of fem_runner (a hold until its end).

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"slices"
	"sort"
	"strings"
	"time"

	"pipelines/common"
)

const (
	actionTopicRef = "action"
	// the field of the messages of an action that says which one, who launched it and how; it cannot be a parameter
	actionField = "action"

	actionViaButton   = "button"
	actionViaPipeline = "pipeline"
	actionViaApi      = "api"
	actionViaAgent    = "agent"      // the agent of the chat, for who asked it (aiAgentConfirm.go)
	actionViaHeader   = "Action-Via" // (admin_api: only how it is told in the history)

	actionHoldTTL      = 45 * time.Second // of a replica that does not renew it
	actionHoldRenew    = 15 * time.Second
	actionJobHoldTTL   = 8 * 24 * time.Hour // of a job of fem_runner: its end always comes, or its node was deleted
	actionMaxErrorText = 1000
)

var (
	actionEffects  = []string{"costly", "changes", "sends"}
	actionRoles    = []string{"Viewer", "Editor", "Admin"}
	actionConfirms = []string{"never", "agent", "always"}
)

type actionConfig struct {
	Name          string
	Description   string
	Parameters    []AiToolParameter
	Effects       []string
	EstimatedTime string
	MinRole       string
	Confirm       string // never, agent (only when the agent of the chat asks for it) or always
	Queue         bool   // if it is running, one request waits; else it is skipped
}

func parseActionConfig(settings map[string]any) (*actionConfig, error) {
	cfg := &actionConfig{
		Name:          settingString(settings, "actionName", ""),
		Description:   settingString(settings, "description", ""),
		Effects:       settingStrings(settings, "effects"),
		EstimatedTime: settingString(settings, "estimatedTime", ""),
		MinRole:       settingString(settings, "minRole", "Editor"),
		Confirm:       settingString(settings, "confirm", "agent"),
	}
	if !aiToolNamePattern.MatchString(cfg.Name) || len(cfg.Name) > aiToolMaxNameLength {
		return nil, fmt.Errorf("invalid name %q: letters, digits and _, starting with a letter, at most %d characters", cfg.Name, aiToolMaxNameLength)
	}
	if len([]rune(cfg.Description)) > aiToolMaxDescription {
		return nil, fmt.Errorf("the description has more than %d characters", aiToolMaxDescription)
	}
	for _, e := range cfg.Effects {
		if !slices.Contains(actionEffects, e) {
			return nil, fmt.Errorf("unknown effect %q (%s)", e, strings.Join(actionEffects, ", "))
		}
	}
	if !slices.Contains(actionRoles, cfg.MinRole) {
		return nil, fmt.Errorf("unknown role %q (%s)", cfg.MinRole, strings.Join(actionRoles, ", "))
	}
	if !slices.Contains(actionConfirms, cfg.Confirm) {
		return nil, fmt.Errorf("unknown confirmation %q (%s)", cfg.Confirm, strings.Join(actionConfirms, ", "))
	}
	switch running := settingString(settings, "ifRunning", "skip"); running {
	case "skip":
	case "queue":
		cfg.Queue = true
	default:
		return nil, fmt.Errorf("if it is running: skip or queue, not %q", running)
	}
	var err error
	list, _ := settings["parameters"].([]any)
	if cfg.Parameters, err = parseParameters(list, aiToolUserNameField, actionField, SlideField, "timestamp"); err != nil {
		return nil, err
	}
	return cfg, nil
}

// roleAllowed says whether a role of the group reaches the least one of the action.
func (c *actionConfig) roleAllowed(role string) bool {
	i := slices.Index(actionRoles, role)
	return i >= 0 && i >= slices.Index(actionRoles, c.MinRole)
}

// allows says whether a member of the group may launch the action: by its role or, with a role that the group made, when
// this names it. Never one of the administrators for who is not one.
func (c *actionConfig) allows(who common.MemberRole) bool {
	if who.Group == nil || who.Group.Permissions.Actions == nil {
		return c.roleAllowed(who.Role)
	}
	return who.Role != "" && slices.Contains(who.Group.Permissions.Actions, c.Name) && (c.MinRole != "Admin" || who.Role == "Admin")
}

// values are the parameters of a request: those declared, converted, within their limits, and the default of those that do not
// come. What is not a parameter is left out: a button sends all the values of its simulator.
func (c *actionConfig) values(raw map[string]any) (map[string]any, error) {
	known := map[string]any{}
	for _, p := range c.Parameters {
		if v, ok := raw[p.Name]; ok && v != nil && v != "" {
			known[p.Name] = v
		} else if p.Default != nil {
			known[p.Name] = p.Default
		}
	}
	return checkArguments(c.Parameters, known)
}

// checkLimits says what is wrong with a number, or with those of a list.
func checkLimits(p AiToolParameter, value any) error {
	if list, ok := value.([]any); ok {
		for i, v := range list {
			if err := checkLimits(p, v); err != nil {
				return fmt.Errorf("element %d: %w", i+1, err)
			}
		}
		return nil
	}
	f, ok := toFloat(value)
	if !ok {
		return nil
	}
	unit := ""
	if p.Unit != "" {
		unit = " " + p.Unit
	}
	switch {
	case math.IsNaN(f) || math.IsInf(f, 0):
		return errors.New("expected a number")
	case p.Min != nil && f < *p.Min:
		return fmt.Errorf("%v is less than its minimum, %v%s", value, *p.Min, unit)
	case p.Max != nil && f > *p.Max:
		return fmt.Errorf("%v is more than its maximum, %v%s", value, *p.Max, unit)
	}
	return nil
}

// actionRequest is what a button sends, and what waits when it is queued.
type actionRequest struct {
	Do        string         `json:"do,omitempty"` // launch (or "") or status
	Name      string         `json:"name,omitempty"`
	Values    map[string]any `json:"values,omitempty"`
	Slide     string         `json:"slide,omitempty"`
	Confirmed bool           `json:"confirmed,omitempty"`

	// what pipelines knows, never the request
	By     string `json:"by,omitempty"`
	Via    string `json:"via,omitempty"`
	Own    bool   `json:"own,omitempty"` // its answers are only for who launched it
	Window string `json:"window,omitempty"`
	// of the agent of the chat: who confirmed it there, and what was asked
	ApprovedBy string `json:"approvedBy,omitempty"`
	Question   string `json:"question,omitempty"`
}

// readActionRequest reads the message of a button. What pipelines knows by itself is not taken from it.
func readActionRequest(data []byte) (*actionRequest, error) {
	var r actionRequest
	dec := json.NewDecoder(strings.NewReader(string(data)))
	dec.UseNumber()
	if err := dec.Decode(&r); err != nil {
		return nil, errors.New("invalid request")
	}
	r.By, r.Via, r.Own, r.Window, r.ApprovedBy, r.Question = "", "", false, "", "", ""
	return &r, nil
}

// the question that an agent launched an action for, beside its parameters in the history (admin_api gives it apart:
// pipelineActionDAL.ts). No parameter can have this name
const actionQuestionField = "$question"

func (r *actionRequest) recorded() map[string]any {
	if r.Question == "" {
		return r.Values
	}
	out := map[string]any{actionQuestionField: r.Question}
	for k, v := range r.Values {
		out[k] = v
	}
	return out
}

// sender is who the messages of the action are of.
func (r *actionRequest) sender(now time.Time) *common.Sender {
	if r.By == "" {
		return nil
	}
	return &common.Sender{User: r.By, Source: common.SenderSourceNats, At: now, Simulation: r.Own, Window: r.Window}
}

// payload is the message that starts the flow: the values of the parameters, and payload.action.
func (r *actionRequest) payload(name, runId string, now time.Time) map[string]any {
	out := make(map[string]any, len(r.Values)+4)
	values := make(map[string]any, len(r.Values))
	for k, v := range r.Values {
		out[k], values[k] = v, v
	}
	out[actionField] = map[string]any{"name": name, "runId": runId, "by": r.By, "via": r.Via, "at": isoTime(now), "values": values}
	if r.By != "" {
		out[aiToolUserNameField] = r.By
	}
	if r.Slide != "" {
		out[SlideField] = r.Slide
	}
	out["timestamp"] = isoTime(now)
	return out
}

// actionExecution is an execution under way, in the KV.
type actionExecution struct {
	RunId   string           `json:"runId"`
	Started int64            `json:"started"`
	Request *actionRequest   `json:"request"`
	Failure string           `json:"failure,omitempty"`
	Holds   map[string]int64 `json:"holds"` // until when (ms), what holds it
	Next    *actionRequest   `json:"next,omitempty"`
}

// alive says whether something still holds the execution.
func (e *actionExecution) alive(now time.Time) bool {
	for _, until := range e.Holds {
		if now.UnixMilli() < until {
			return true
		}
	}
	return false
}

func (e *actionExecution) hold(key string, now time.Time, ttl time.Duration) {
	if e.Holds == nil {
		e.Holds = map[string]int64{}
	}
	e.Holds[key] = now.Add(ttl).UnixMilli()
}

// release takes a hold away, and those that expired: true when it was the last one, and the execution ended. An execution
// whose last hold expires was interrupted.
func (e *actionExecution) release(key, failure string, now time.Time) bool {
	if e.Failure == "" {
		e.Failure = failure
	}
	delete(e.Holds, key)
	expired := false
	for k, until := range e.Holds {
		if now.UnixMilli() >= until {
			delete(e.Holds, k)
			expired = true
		}
	}
	if expired && e.Failure == "" {
		e.Failure = "interrupted: the pipeline was deployed or stopped while it ran"
	}
	return len(e.Holds) == 0
}

// actionState is what the buttons show: whether it is running, since when and by whom.
func (e *actionExecution) state(now time.Time) map[string]any {
	if e == nil || !e.alive(now) {
		return map[string]any{"running": false}
	}
	out := map[string]any{"running": true, "runId": e.RunId, "started": e.Started, "by": e.Request.By, "via": e.Request.Via}
	if e.Next != nil {
		out["queued"] = true
		out["queuedBy"] = e.Next.By
	}
	return out
}

// describe is the action as its buttons need it.
func (c *actionConfig) describe() map[string]any {
	parameters := make([]map[string]any, 0, len(c.Parameters))
	for _, p := range c.Parameters {
		m := map[string]any{"name": p.Name, "type": p.Type, "required": p.Required}
		if p.Items != "" {
			m["items"] = p.Items
		}
		if p.Description != "" {
			m["description"] = p.Description
		}
		if p.Unit != "" {
			m["unit"] = p.Unit
		}
		if p.Min != nil {
			m["min"] = *p.Min
		}
		if p.Max != nil {
			m["max"] = *p.Max
		}
		if p.Default != nil {
			m["default"] = p.Default
		}
		if len(p.Enum) > 0 {
			m["enum"] = p.Enum
		}
		parameters = append(parameters, m)
	}
	return map[string]any{"name": c.Name, "description": c.Description, "parameters": parameters, "effects": c.Effects,
		"estimatedTime": c.EstimatedTime, "minRole": c.MinRole, "confirm": c.Confirm}
}

func clipText(text string, max int) string {
	if r := []rune(text); len(r) > max {
		return string(r[:max]) + "…"
	}
	return text
}

// sortedHolds are the holds of an execution, for the logs.
func (e *actionExecution) sortedHolds() []string {
	keys := make([]string, 0, len(e.Holds))
	for k := range e.Holds {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}
