package flows_manager

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/nats-io/nats.go"
	"github.com/nats-io/nats.go/jetstream"
	"gopkg.in/yaml.v3"

	"pipelines/common"
	"pipelines/leader_election"
	nats_pkg "pipelines/nats"
	"pipelines/nodes"
	"pipelines/utils"
)

// The simulation of each person (docs/pestanas_pipeline.md §6.1) with a NATS server: TEST_NATS_URL (with JetStream), as
//
//	docker run --rm -p 14222:4222 ghcr.io/osi4iot/nats:2.15.2-alpine -js
//	TEST_NATS_URL=nats://localhost:14222 go test ./flows_manager -run Simulat -v

// (a group of its own in each run: several may use the same server)
var (
	simGroup   = "g" + strconv.FormatInt(time.Now().UnixNano(), 36)
	simSubject = "sim2dtm.Group_" + simGroup + ".Topic_sim2dtm"
	ansSubject = "dtm2sim.Group_" + simGroup + ".Topic_dtm2sim"
)

func flow(tabUid, class string, nodesJSON ...string) string {
	list := ""
	for i, n := range nodesJSON {
		if i > 0 {
			list += ","
		}
		list += n
	}
	return fmt.Sprintf(`{"tabUid":%q,"name":%q,"class":%q,"enabled":true,"nodes":[%s]}`, tabUid, tabUid, class, list)
}

func testNode(uid, nodeType string, settings map[string]any, next ...string) string {
	text, _ := json.Marshal(settings)
	wires := [][]map[string]string{{}}
	for _, end := range next {
		wires[0] = append(wires[0], map[string]string{"nodeEndUid": end})
	}
	data, _ := json.Marshal(map[string]any{"nodeUid": uid, "name": uid, "type": nodeType, "numOutputs": 1, "settings": string(text), "wires": wires})
	return string(data)
}

func simulationPipeline(t *testing.T, tabs string) (*Pipeline, *nats.Conn, *nats_pkg.KVStore) {
	t.Helper()
	url := os.Getenv("TEST_NATS_URL")
	if url == "" {
		t.Skip("without TEST_NATS_URL")
	}
	nc, err := nats.Connect(url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(nc.Close)
	ctx := context.Background()
	js, err := jetstream.New(nc)
	if err != nil {
		t.Fatal(err)
	}
	p := testPipeline(t, nil)
	p.OrgHash, p.DigitalTwinUid, p.GroupId = "o", "t"+strconv.FormatInt(time.Now().UnixNano(), 36), "g1"
	kv, err := nats_pkg.CreateDigitalTwinKeyValueStore(ctx, p.OrgHash, p.DigitalTwinUid, p.Fm.log, js, 1)
	if err != nil {
		t.Fatal(err)
	}
	bucket, err := js.KeyValue(ctx, fmt.Sprintf("org_%s-dt_%s", p.OrgHash, p.DigitalTwinUid))
	if err != nil {
		t.Fatal(err)
	}
	if p.LeaderElector, err = leader_election.NewLeaderElector(1, p.OrgHash, "pipeline", p.DigitalTwinUid, bucket, 10*time.Second, p.Fm.log); err != nil {
		t.Fatal(err)
	}
	p.electing = true // (not started: it never leads)
	p.Fm.Nats, p.Fm.FunctionsTimeout = nc, 5000
	p.Fm.DigitalTwins.Store(testTwin, &common.DigitalTwin{Id: testTwin, Pipeline: p, KvStore: kv})
	p.Fm.Groups.Store("g1", &common.Group{Id: "g1", GroupUID: simGroup})
	for _, ref := range []string{"sim2dtm", "dtm2sim", "inject", "action"} {
		p.Fm.DigitalTwinTopicsRef.Store(makeDigitalTwinTopicRefKey(testTwin, ref), &common.Topic{TopicType: ref, GroupUid: simGroup, TopicUid: ref})
	}
	groupRoles.Store("g1/"+testTwin+"/viewer", groupRoleEntry{role: common.MemberRole{Role: "Viewer"}, at: time.Now()})
	groupRoles.Store("g1/"+testTwin+"/editor", groupRoleEntry{role: common.MemberRole{Role: "Editor"}, at: time.Now()})
	if problems := p.addTabs(ctx, testTabs(t, "["+tabs+"]")); len(problems) > 0 {
		t.Fatal(problems)
	}
	p.startTabs(ctx, nil, false)
	t.Cleanup(func() { p.stopNodes(ctx, p.getNodesSnapshot()) })
	time.Sleep(200 * time.Millisecond) // (the subscriptions)
	return p, nc, kv
}

func simulate(t testing.TB, nc *nats.Conn, user, window string, seq int, payload map[string]any) {
	data, _ := json.Marshal(payload)
	msg := &nats.Msg{Subject: utils.UserChatSubject(user, simSubject), Data: data, Header: nats.Header{}}
	msg.Header.Set(utils.SimWindowHeader, window)
	msg.Header.Set(utils.SimSeqHeader, strconv.Itoa(seq))
	if err := nc.PublishMsg(msg); err != nil {
		t.Error(err)
	}
}

func next(t *testing.T, sub *nats.Subscription) (map[string]any, nats.Header) {
	t.Helper()
	msg, err := sub.NextMsg(2 * time.Second)
	if err != nil {
		t.Fatalf("%s: %v", sub.Subject, err)
	}
	var payload map[string]any
	_ = json.Unmarshal(msg.Data, &payload)
	return payload, msg.Header
}

func nothing(t *testing.T, sub *nats.Subscription) {
	t.Helper()
	if msg, err := sub.NextMsg(400 * time.Millisecond); err == nil {
		t.Errorf("%s got %s", sub.Subject, msg.Data)
	}
}

const countScript = `function process(msg) {
	const { tabStore } = Go().All();
	const n = tabStore.GetNumberValue("n") + 1;
	tabStore.SetValue("n", n);
	return { payload: { n: n, x: msg.payload.x, user: msg.payload.userName || "", tab: "NAME" } };
}`

func viewAndOperate(viewNodes ...string) string {
	script := func(name string) map[string]any {
		return map[string]any{"onMessageScript": replaceName(countScript, name)}
	}
	topic := func(ref string, setting string) map[string]any {
		return map[string]any{setting: "Topic reference", "topic": ref}
	}
	view := append([]string{
		testNode("vl", "Listen", topic("sim2dtm", "listenTo"), "vf"), testNode("vf", "Function", script("view"), "vp"),
		testNode("vp", "Publish", topic("dtm2sim", "publishTo")),
	}, viewNodes...)
	return flow("V", "View", view...) + "," + flow("O", "Operate",
		testNode("ol", "Listen", topic("sim2dtm", "listenTo"), "of"), testNode("of", "Function", script("operate"), "op"),
		testNode("op", "Publish", topic("dtm2sim", "publishTo")))
}

func replaceName(script, name string) string {
	return string([]byte(script[:len(script)-len(`NAME" } };`+"\n}")])) + name + "\" } };\n}"
}

func TestSimulationOfEachPerson(t *testing.T) {
	_, nc, kv := simulationPipeline(t, viewAndOperate())
	inbox := func(user string) *nats.Subscription {
		sub, err := nc.SubscribeSync(utils.UserInboxSubject(user, ansSubject))
		if err != nil {
			t.Fatal(err)
		}
		return sub
	}
	everybody, _ := nc.SubscribeSync(ansSubject)
	viewer, editor := inbox("viewer"), inbox("editor")
	_ = nc.Flush()

	// a Viewer reaches only the View tab, and only it gets the answer; the name that it writes is not used
	simulate(t, nc, "viewer", "w1", 1, map[string]any{"x": 1, "userName": "editor"})
	got, header := next(t, viewer)
	if got["tab"] != "view" || got["user"] != "viewer" || got["n"] != 1.0 || header.Get(utils.SimWindowHeader) != "w1" || header.Get(utils.SimSeqHeader) != "1" {
		t.Errorf("%v %v", got, header)
	}
	nothing(t, viewer)

	// its other window has its own memory
	simulate(t, nc, "viewer", "w2", 1, map[string]any{"x": 2})
	if got, _ := next(t, viewer); got["n"] != 1.0 || got["x"] != 2.0 {
		t.Errorf("%v", got)
	}

	// a role of the group without the simulators does not move them, and one with them does
	groupRoles.Store("g1/"+testTwin+"/visitor", groupRoleEntry{role: common.MemberRole{Role: "Viewer", Group: &common.GroupRole{Name: "Visitor"}}, at: time.Now()})
	groupRoles.Store("g1/"+testTwin+"/operator", groupRoleEntry{role: common.MemberRole{Role: "Viewer",
		Group: &common.GroupRole{Name: "Operator", Permissions: common.RolePermissions{Simulators: true}}}, at: time.Now()})
	visitor, operator := inbox("visitor"), inbox("operator")
	_ = nc.Flush()
	simulate(t, nc, "visitor", "w1", 1, map[string]any{"x": 1})
	simulate(t, nc, "operator", "w1", 1, map[string]any{"x": 1})
	if got, _ := next(t, operator); got["tab"] != "view" {
		t.Errorf("%v", got)
	}
	nothing(t, operator)
	nothing(t, visitor)

	// an Editor reaches both
	simulate(t, nc, "editor", "w3", 1, map[string]any{"x": 3})
	tabs := map[any]bool{}
	for range 2 {
		got, _ := next(t, editor)
		tabs[got["tab"]] = true
		if got["n"] != 1.0 {
			t.Errorf("%v", got)
		}
	}
	if !tabs["view"] || !tabs["operate"] {
		t.Errorf("%v", tabs)
	}
	nothing(t, everybody)

	// on the topic of the group ("Everyone"), everybody gets it
	_ = nc.Publish(simSubject, []byte(`{"x": 4, "userName": "viewer"}`))
	for range 2 {
		if got, header := next(t, everybody); got["user"] != "" || got["n"] != 1.0 || header.Get(utils.SimWindowHeader) != "" {
			t.Errorf("%v %v", got, header)
		}
	}
	nothing(t, viewer)

	// what is not used any more is forgotten
	ctx := context.Background()
	before, _ := kv.ListKeys(ctx, "")
	if err := nodes.ForgetOldState(ctx, kv, "o", "x"); err != nil {
		t.Error(err)
	}
	if after, _ := kv.ListKeys(ctx, ""); len(after) != len(before) || len(before) != 7 {
		t.Errorf("%v, %v", before, after)
	}
}

// The nodes that remember messages keep those of each person apart.
func TestSimulationMemory(t *testing.T) {
	topic := func(ref string, setting string) map[string]any {
		return map[string]any{setting: "Topic reference", "topic": ref}
	}
	p, nc, kv := simulationPipeline(t, flow("V", "View",
		testNode("l", "Listen", topic("sim2dtm", "listenTo"), "b", "d", "w", "tr"),
		testNode("b", "Batch", map[string]any{"batchMode": "Group by number of messages", "batchSize": 2}, "p"),
		testNode("d", "Deadband", map[string]any{"fields": []any{map[string]any{"path": "payload.x", "band": 10}}, "path": "payload.x", "band": 10}),
		testNode("w", "Window", map[string]any{"type": "count", "size": 2, "mode": "tumbling", "fields": []any{"payload.x"}, "statistics": []any{"mean"}}),
		testNode("tr", "Trigger", map[string]any{"sendMode": "wait_for", "firstMessageType": "nothing", "secondMessageType": "latest_message", "delay": 0.5}, "p"),
		testNode("p", "Publish", topic("dtm2sim", "publishTo"))))
	inboxes := map[string]*nats.Subscription{}
	for _, user := range []string{"ana", "leo"} {
		inboxes[user], _ = nc.SubscribeSync(utils.UserInboxSubject(user, ansSubject))
	}
	_ = nc.Flush()
	simulate(t, nc, "ana", "a", 1, map[string]any{"x": 1})
	simulate(t, nc, "leo", "l", 1, map[string]any{"x": 100})
	time.Sleep(100 * time.Millisecond)
	simulate(t, nc, "ana", "a", 2, map[string]any{"x": 2})
	simulate(t, nc, "leo", "l", 2, map[string]any{"x": 200})
	for user, want := range map[string]string{"ana": "[1 2]", "leo": "[100 200]"} {
		var batch, trigger string
		for range 2 {
			got, _ := next(t, inboxes[user])
			if list, ok := got["batch"].([]any); ok {
				var xs []any
				for _, m := range list {
					xs = append(xs, m.(map[string]any)["x"])
				}
				batch = fmt.Sprint(xs)
			} else {
				trigger = fmt.Sprint(got["x"])
			}
		}
		if batch != want || (user == "ana") != (trigger == "2") {
			t.Errorf("%s: batch %s, trigger %s", user, batch, trigger)
		}
	}
	keys, _ := kv.ListKeys(context.Background(), "org_o.dt_"+p.DigitalTwinUid+".person.")
	if len(keys) < 4 {
		t.Errorf("states of each person: %v", keys)
	}
	p.clearTabs(context.Background(), []string{"V"})
	if keys, _ = kv.ListKeys(context.Background(), ""); len(keys) != 0 {
		t.Errorf("after Reinitialize: %v", keys)
	}
}

// 50 people move their simulators at the same time: how long each answer takes, and that nobody loses its last value.
func TestSimulationOf50People(t *testing.T) {
	for _, c := range []struct {
		name   string
		workMs int
		limit  time.Duration // of the 95 %
	}{{"light", 0, 200 * time.Millisecond}, {"a script of 10 ms", 10, 0}} {
		t.Run(c.name, func(t *testing.T) {
			script := fmt.Sprintf(`function process(msg) {
				const { tabStore } = Go().All();
				tabStore.SetValue("last", msg.payload.x);
				const end = Date.now() + %d; let s = 0;
				do { for (let i = 0; i < 100; i++) s += Math.sqrt(i); } while (Date.now() < end);
				return { payload: { x: msg.payload.x, s: s } };
			}`, c.workMs)
			topic := func(ref string, setting string) map[string]any {
				return map[string]any{setting: "Topic reference", "topic": ref}
			}
			_, nc, _ := simulationPipeline(t, flow("V", "View", testNode("l", "Listen", topic("sim2dtm", "listenTo"), "f"),
				testNode("f", "Function", map[string]any{"onMessageScript": script}, "p"), testNode("p", "Publish", topic("dtm2sim", "publishTo"))))
			const people, messages = 50, 25
			var mu sync.Mutex
			sent := map[string]time.Time{}
			last := map[string]float64{}
			var delays []time.Duration
			lastDelay := time.Duration(0)
			for i := range people {
				user := fmt.Sprintf("u%d", i)
				_, err := nc.Subscribe(utils.UserInboxSubject(user, ansSubject), func(m *nats.Msg) {
					now := time.Now()
					var got struct{ X float64 }
					_ = json.Unmarshal(m.Data, &got)
					mu.Lock()
					defer mu.Unlock()
					last[user] = got.X
					d := now.Sub(sent[user+"/"+m.Header.Get(utils.SimSeqHeader)])
					delays = append(delays, d)
					if got.X == messages {
						lastDelay = max(lastDelay, d)
					}
				})
				if err != nil {
					t.Fatal(err)
				}
			}
			_ = nc.Flush()
			var wg sync.WaitGroup
			for i := range people {
				wg.Go(func() {
					user := fmt.Sprintf("u%d", i)
					time.Sleep(time.Duration(i*4) * time.Millisecond)
					for seq := 1; seq <= messages; seq++ {
						mu.Lock()
						sent[user+"/"+strconv.Itoa(seq)] = time.Now()
						mu.Unlock()
						simulate(t, nc, user, "w", seq, map[string]any{"x": seq})
						time.Sleep(200 * time.Millisecond)
					}
				})
			}
			wg.Wait()
			time.Sleep(2 * time.Second)
			mu.Lock()
			defer mu.Unlock()
			for i := range people {
				if user := fmt.Sprintf("u%d", i); last[user] != messages {
					t.Errorf("%s ends with %v", user, last[user])
				}
			}
			sort.Slice(delays, func(i, j int) bool { return delays[i] < delays[j] })
			p95 := delays[len(delays)*95/100]
			t.Logf("%s: %d of %d answered; median %v, 95 %% %v, worst %v; the last value of each, worst %v", c.name, len(delays), people*messages,
				delays[len(delays)/2], p95, delays[len(delays)-1], lastDelay)
			if c.limit > 0 && p95 > c.limit {
				t.Errorf("95 %% of the answers in %v", p95)
			}
		})
	}
}

// The View tab of an example (digital_twin_examples/floating_wind_turbine): the scene moves for everybody, and with the
// weather of its simulator for who moves it, again and again, by a Trigger of each person that a message back stops.
func TestSimulationOfTheFloatingTurbine(t *testing.T) {
	data, err := os.ReadFile("../../../digital_twin_examples/floating_wind_turbine/pipeline.yml")
	if err != nil {
		t.Skip("without the examples")
	}
	var file struct {
		Tabs []map[string]any `yaml:"tabs"`
	}
	if err := yaml.Unmarshal(data, &file); err != nil {
		t.Fatal(err)
	}
	tab := file.Tabs[0]
	for _, node := range tab["nodes"].([]any) {
		n := node.(map[string]any)
		settings, _ := json.Marshal(n["settings"])
		n["settings"] = string(settings)
	}
	text, _ := json.Marshal(tab)
	p, nc, kv := simulationPipeline(t, string(text))
	if err := p.LeaderElector.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	everybody, _ := nc.SubscribeSync(ansSubject)
	viewer, _ := nc.SubscribeSync(utils.UserInboxSubject("viewer", ansSubject))
	_ = nc.Flush()
	time.Sleep(6 * time.Second) // (the nodes see within 5 s that they lead)

	weather := map[string]any{"$slide": "turbine", "windSpeed": 20, "windDirection": 0, "waveHeight": 5, "wavePeriod": 12, "waveDirection": 0}
	simulate(t, nc, "viewer", "w1", 1, weather)
	begin, count := time.Now(), 0
	for time.Since(begin) < 3*time.Second {
		if msg, err := viewer.NextMsg(time.Second); err == nil {
			var got map[string]any
			_ = json.Unmarshal(msg.Data, &got)
			if got["eventTriggerTopicType"] != "sim2dtm" || got["customAnimation"] == nil || msg.Header.Get(utils.SimWindowHeader) != "w1" {
				t.Fatalf("%v %s", msg.Header, msg.Data)
			}
			count++
		}
	}
	t.Logf("%d messages in 3 s", count)
	if count < 8 {
		t.Errorf("%d messages in 3 s", count)
	}
	live := 0
	for {
		msg, err := everybody.NextMsg(100 * time.Millisecond)
		if err != nil {
			break
		}
		var got map[string]any
		_ = json.Unmarshal(msg.Data, &got)
		if got["eventTriggerTopicType"] == "sim2dtm" || msg.Header.Get(utils.SimWindowHeader) != "" || got["customAnimation"] == nil {
			t.Fatalf("everybody got what the Viewer simulates: %v %s", msg.Header, msg.Data)
		}
		live++
	}
	if live < 8 {
		t.Errorf("%d messages of the live scene", live)
	}

	// without its scenario (ten minutes later, or its memory emptied) it says so once and stops
	ctx := context.Background()
	keys, _ := kv.ListKeys(ctx, "")
	for _, key := range keys {
		if strings.Contains(key, ".tabstore.") {
			_ = kv.DeleteEntry(ctx, key)
		}
	}
	time.Sleep(time.Second)
	for {
		if _, err := viewer.NextMsg(50 * time.Millisecond); err != nil {
			break
		}
	}
	nothing(t, viewer)
}
