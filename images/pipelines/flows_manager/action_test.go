package flows_manager

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/nats-io/nats.go"

	"pipelines/admin"
	"pipelines/config"
	"pipelines/utils"
)

// The actions of a pipeline (docs/pestanas_pipeline.md §6), with a NATS server as TestSimulation.

func actionPipeline(t *testing.T, script string, settings map[string]any, more ...string) (*Pipeline, *nats.Conn) {
	t.Helper()
	action := map[string]any{"actionName": "calculate", "description": "Calculates", "effects": []string{"costly"},
		"parameters": []map[string]any{
			{"name": "direction", "type": "number", "unit": "°", "min": 0, "max": 360, "required": true},
			{"name": "speed", "type": "number", "unit": "m/s", "default": 27, "max": 60},
		}}
	for k, v := range settings {
		action[k] = v
	}
	topic := func(ref string, setting string) map[string]any {
		return map[string]any{setting: "Topic reference", "topic": ref}
	}
	nodes := append([]string{testNode("act", "Action", action, "wait"),
		testNode("wait", "Delay", map[string]any{"delay": 0.3, "delayUnit": "seconds", "duration": 0.3, "timeUnit": "seconds"}, "f"),
		testNode("f", "Function", map[string]any{"onMessageScript": script}, "p"),
		testNode("p", "Publish", topic("dtm2sim", "publishTo"))}, more...)
	p, nc, _ := simulationPipeline(t, flow("O", "Operate", nodes...))
	return p, nc
}

const echoScript = `function process(msg) { return { payload: msg.payload }; }`

func actionSubject() string { return "action.Group_" + simGroup + ".Topic_action" }

func press(t *testing.T, nc *nats.Conn, user, window string, request map[string]any) map[string]any {
	t.Helper()
	data, _ := json.Marshal(request)
	msg := &nats.Msg{Subject: utils.UserChatSubject(user, actionSubject()), Data: data, Header: nats.Header{}}
	if window != "" {
		msg.Header.Set(utils.SimWindowHeader, window)
	}
	reply, err := nc.RequestMsg(msg, 3*time.Second)
	if err != nil {
		t.Fatalf("%v: %v", request, err)
	}
	var answer map[string]any
	_ = json.Unmarshal(reply.Data, &answer)
	return answer
}

func subscribe(t *testing.T, nc *nats.Conn, subject string) *nats.Subscription {
	t.Helper()
	sub, err := nc.SubscribeSync(subject)
	if err != nil {
		t.Fatal(err)
	}
	_ = nc.Flush()
	return sub
}

func expectEvent(t *testing.T, sub *nats.Subscription, event string) map[string]any {
	t.Helper()
	got, _ := next(t, sub)
	if got["event"] != event {
		t.Fatalf("the event is %v, not %s", got, event)
	}
	return got
}

func TestSimulatedAction(t *testing.T) {
	_, nc := actionPipeline(t, echoScript, nil)
	events := subscribe(t, nc, actionSubject())
	mine := subscribe(t, nc, utils.UserInboxSubject("editor", ansSubject))
	all := subscribe(t, nc, ansSubject)

	launch := map[string]any{"name": "calculate", "slide": "s1", "values": map[string]any{"direction": "270", "other": 5}, "by": "somebody"}
	if a := press(t, nc, "viewer", "w", launch); a["ok"] != false || !strings.Contains(fmt.Sprint(a["error"]), "Editor") {
		t.Fatalf("a Viewer launched it: %v", a)
	}
	if a := press(t, nc, "editor", "w", map[string]any{"name": "calculate", "values": map[string]any{"direction": 400}}); a["ok"] != false ||
		!strings.Contains(fmt.Sprint(a["error"]), "maximum") {
		t.Fatalf("out of its limits: %v", a)
	}
	if a := press(t, nc, "editor", "w", launch); a["ok"] != true || a["runId"] == nil {
		t.Fatalf("not launched: %v", a)
	}
	expectEvent(t, events, "started")
	if a := press(t, nc, "editor", "w", launch); a["skipped"] != true {
		t.Errorf("launched twice: %v", a)
	}
	status := press(t, nc, "viewer", "w", map[string]any{"name": "calculate", "do": "status"})
	if status["allowed"] != false || status["state"].(map[string]any)["running"] != true || status["state"].(map[string]any)["by"] != "editor" {
		t.Errorf("status: %v", status)
	}
	payload, header := next(t, mine)
	action := payload["action"].(map[string]any)
	if payload["direction"] != 270.0 || payload["speed"] != 27.0 || payload["other"] != nil || payload["$slide"] != "s1" ||
		action["by"] != "editor" || action["via"] != "button" || header.Get(utils.SimWindowHeader) != "w" {
		t.Errorf("the message: %v %v", payload, header)
	}
	if end := expectEvent(t, events, "done"); end["error"] != nil {
		t.Errorf("end: %v", end)
	}
	nothing(t, all)
	// for everybody
	press(t, nc, "editor", "", launch)
	next(t, all)
	nothing(t, mine)
}

func TestSimulatedActionFails(t *testing.T) {
	_, nc := actionPipeline(t, `function process(msg) { throw new Error("no model"); }`, nil)
	events := subscribe(t, nc, actionSubject())
	press(t, nc, "editor", "w", map[string]any{"name": "calculate", "values": map[string]any{"direction": 1}})
	expectEvent(t, events, "started")
	if end := expectEvent(t, events, "failed"); !strings.Contains(fmt.Sprint(end["error"]), "no model") {
		t.Errorf("end: %v", end)
	}
}

func TestSimulatedActionQueueAndConfirm(t *testing.T) {
	_, nc := actionPipeline(t, echoScript, map[string]any{"ifRunning": "queue", "confirm": "always", "minRole": "Viewer"})
	events := subscribe(t, nc, actionSubject())
	request := func(direction int) map[string]any {
		return map[string]any{"name": "calculate", "confirmed": true, "values": map[string]any{"direction": direction}}
	}
	if a := press(t, nc, "viewer", "w", map[string]any{"name": "calculate", "values": map[string]any{"direction": 1}}); a["confirm"] != true || a["ok"] != false {
		t.Fatalf("without a confirmation: %v", a)
	}
	press(t, nc, "viewer", "w", request(1))
	if a := press(t, nc, "editor", "w", request(2)); a["queued"] != true {
		t.Errorf("not queued: %v", a)
	}
	if a := press(t, nc, "editor", "w", request(3)); a["skipped"] != true {
		t.Errorf("two wait: %v", a)
	}
	for _, event := range []string{"started", "queued", "done", "started", "done"} {
		expectEvent(t, events, event)
	}
	nothing(t, events)
}

// from the pipeline: a message to its input
func TestSimulatedActionFromPipeline(t *testing.T) {
	p, nc := actionPipeline(t, echoScript, nil, testNode("ol", "Listen", map[string]any{"listenTo": "Topic reference", "topic": "sim2dtm"}, "act"))
	_ = p
	all := subscribe(t, nc, ansSubject)
	if err := nc.Publish(simSubject, []byte(`{"direction": 90, "speed": 10}`)); err != nil {
		t.Fatal(err)
	}
	payload, _ := next(t, all)
	if action := payload["action"].(map[string]any); action["via"] != "pipeline" || action["by"] != "" || payload["direction"] != 90.0 {
		t.Errorf("the message: %v", payload)
	}
}

// An action lasts until the end of the job that a FEM Runner of its flow sent, and what follows it goes to who launched it.
func TestSimulatedActionFemJob(t *testing.T) {
	const jobId = "0197a000-0000-7000-8000-000000000001"
	state := atomic.Value{}
	state.Store("running")
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.Contains(r.URL.Path, "/auth/") {
			part := func(text string) string { return base64.RawURLEncoding.EncodeToString([]byte(text)) }
			token := part(`{"alg":"HS256","typ":"JWT"}`) + "." + part(fmt.Sprintf(`{"exp":%d}`, time.Now().Add(time.Hour).Unix())) + ".c2ln"
			fmt.Fprintf(w, `{"accessToken":%q,"refreshToken":%q}`, token, token)
			return
		}
		if r.Method == http.MethodPost {
			w.WriteHeader(http.StatusCreated)
		}
		fmt.Fprintf(w, `{"id":%q,"kind":"solve","state":%q,"error":"it does not converge"}`, jobId, state.Load())
	}))
	defer server.Close()
	was := http.DefaultTransport
	http.DefaultTransport = &http.Transport{DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, server.Listener.Addr().String())
	}}
	defer func() { http.DefaultTransport = was }()

	runner := `{"nodeUid":"r","name":"r","type":"FemRunner","numOutputs":3,"settings":"{\"kind\":\"solve\",\"onNew\":\"queue\"}",
		"wires":[[],[],[{"nodeEndUid":"p"}]]}`
	p, nc, _ := simulationPipeline(t, flow("O", "Operate",
		testNode("act", "Action", map[string]any{"actionName": "calculate"}, "f"),
		testNode("f", "Function", map[string]any{"onMessageScript": `function process(msg) { return { payload: { model: { nodes: {}, elements: [] } } }; }`}, "r"),
		runner, testNode("p", "Publish", map[string]any{"publishTo": "Topic reference", "topic": "dtm2sim"})))
	var err error
	if p.Fm.Admin, err = admin.CreateAdmin(&config.Config{RefreshThreshold: 1}, p.Fm.log); err != nil {
		t.Fatal(err)
	}
	events := subscribe(t, nc, actionSubject())
	mine := subscribe(t, nc, utils.UserInboxSubject("editor", ansSubject))
	launch := map[string]any{"name": "calculate"}
	event := func(jobState string) {
		state.Store(jobState)
		_ = nc.Publish("femjob.Group_"+simGroup+".Twin_none.Job_"+jobId, []byte(fmt.Sprintf(`{"jobId":%q,"state":%q}`, jobId, jobState)))
	}
	for _, end := range []struct{ job, action string }{{"done", "done"}, {"failed", "failed"}} {
		state.Store("running")
		press(t, nc, "editor", "w", launch)
		expectEvent(t, events, "started")
		nothing(t, events)
		if a := press(t, nc, "editor", "w", launch); a["skipped"] != true {
			t.Errorf("the job runs, and it was launched again: %v", a)
		}
		event(end.job)
		if payload, header := next(t, mine); payload["jobId"] != jobId || header.Get(utils.SimWindowHeader) != "w" {
			t.Errorf("the end of the job: %v %v", payload, header)
		}
		got := expectEvent(t, events, end.action)
		if end.job == "failed" && !strings.Contains(fmt.Sprint(got["error"]), "does not converge") {
			t.Errorf("the failure: %v", got)
		}
	}
}
