// Runs the four Function nodes of the Riverside estate twin as the platform would, with the go.fem and geo of the
// pipelines (only read: ../../../images/pipelines) and an in-memory store: go run . <nodes dir>
//
// The geo sets are not in a bucket here: geo.ReadFromSlide gives a local wind (the strongest at 15:00) and a terrain
// that falls to the south-west, as the real ones would come. It goes through a session: a forecast of the Weather node,
// the accepted, progress and end messages of the FEM Runner node of type wind, a flood scenario of the simulator and the
// end of its job, and stops on what is wrong. It prints what each step answered.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/dop251/goja"
	"github.com/osi4iot/fem_go_lib/fem"
	"pipelines/common"
	fl "pipelines/function_library"
)

type node struct{ common.Node }

func (node) GetNodeContext() context.Context { return context.Background() }

func fail(format string, a ...any) {
	fmt.Fprintf(os.Stderr, format+"\n", a...)
	os.Exit(1)
}

// the store of the twin, fem (SaveToSlide keeps what it is given) and geo (ReadFromSlide from the sets above)
const shared = `var KV = {};
var WIND_FROM = 285; // from the west-north-west
var STORE = { GetStringValue: (k) => (k in KV ? KV[k] : ""), SetValue: (k, v) => { KV[k] = v; }, DeleteEntry: (k) => { delete KV[k]; } };
var SAVED = null;
var READS = [];
var FEM = new Proxy({}, { get: (t, k) => k === "SaveToSlide"
	? (x, o) => { SAVED = { export: x, options: o }; return { saved: true, version: "local" }; }
	: k === "FromScene" // the scene of the slide yard is scenes/yard.glb
	? (scene, o) => REAL_FEM.FromScene(scene && scene.slide === "yard" ? YARD_GLB : scene, o)
	: REAL_FEM[k] });
var GEO = new Proxy({}, { get: (t, k) => k === "ReadFromSlide" ? (o) => { READS.push(o); return SETS(o); } : REAL_GEO[k] });
function SETS(o) {
	if (o.slide !== "site") return null;
	if (o.set === "local_wind") {
		const times = [], speed = [], direction = [], u = [], v = [];
		for (let h = 0; h < 24; h++) {
			times.push("2026-12-23T" + String(h).padStart(2, "0") + ":00:00Z");
			const s = 6 + 12 * Math.exp(-Math.pow((h - 15) / 3, 2)); // 18 m/s at 15:00
			speed.push(s); direction.push(WIND_FROM);
			u.push(s * Math.sin(105 * Math.PI / 180)); v.push(s * Math.cos(105 * Math.PI / 180));
		}
		return { slide: o.slide, set: o.set, source: "wind", issued: "", lon: o.lon, lat: o.lat, times: times,
			values: { wind_10m: { u: u, v: v, speed: speed, direction: direction } } };
	}
	if (o.set === "terrain") {
		// it falls to the east and has a channel at 39.4300
		const z = 30 + 2000 * (o.lon + 0.4170) + 800 * Math.abs(o.lat - 39.4300);
		return { slide: o.slide, set: o.set, source: "ign-mdt", issued: "", lon: o.lon, lat: o.lat, times: ["2026-12-23T00:00:00Z"],
			values: { elevation: [z] } };
	}
	return null;
}
function Go() { return { All: () => ({ fem: FEM, geo: GEO }), KvStore: () => STORE }; }`

// the action that each button launches (build.py): "slide/button"
var actions = map[string]string{
	"site/simulate":       "simulate_flood",
	"site/wind":           "local_wind",
	"buildings/calculate": "wind_around_buildings",
	"buildings/transient": "transient_wind_les",
	"buildings/forecast":  "forecast_around_buildings",
	"buildings/comfort":   "pedestrian_comfort",
	"loads/load":          "load_warehouse",
	"loads/play":          "play_pressures",
	"geometry/draw":       "draw_cfd_geometry",
	"geometry/mesh":       "draw_cfd_mesh",
	"yard/load":           "load_yard",
}

// asAction gives the message of the Action node of the button that is 1 in a payload; without one, that of the sliders
func asAction(payload map[string]any) map[string]any {
	p := map[string]any{}
	for k, v := range payload {
		name := actions[fmt.Sprint(payload["$slide"])+"/"+k]
		if name == "" {
			p[k] = v
		} else if v == 1 {
			p["action"] = map[string]any{"name": name}
		}
	}
	return p
}

type runtime struct{ vm *goja.Runtime }

func (r runtime) load(path string) goja.Callable {
	src, err := os.ReadFile(path)
	if err != nil {
		fail("%v", err)
	}
	v, err := r.vm.RunString("(function () {\n" + string(src) + "\nreturn process;\n})()")
	if err != nil {
		fail("%s: %v", path, err)
	}
	f, ok := goja.AssertFunction(v)
	if !ok {
		fail("%s has no process", path)
	}
	return f
}

// call gives the messages of the outputs of a node (one per output, nil where it sends none), through JSON as the
// pipeline passes them on
func (r runtime) call(name string, f goja.Callable, payload map[string]any) []map[string]any {
	v, err := f(goja.Undefined(), r.vm.ToValue(map[string]any{"topic": "t", "payload": asAction(payload)}))
	if err != nil {
		fail("%s: %v", name, err)
	}
	data, err := json.Marshal(v.Export())
	if err != nil {
		fail("%s: %v", name, err)
	}
	var out []map[string]any
	if json.Unmarshal(data, &out) != nil {
		fail("%s: the answer is not a list of outputs: %s", name, data)
	}
	return out
}

// callOne is call for a node of one output, which must answer with the message itself: the pipeline refuses a list
// ("processed data is not of type Message")
func (r runtime) callOne(name string, f goja.Callable, payload map[string]any) []map[string]any {
	v, err := f(goja.Undefined(), r.vm.ToValue(map[string]any{"topic": "t", "payload": asAction(payload)}))
	if err != nil {
		fail("%s: %v", name, err)
	}
	data, err := json.Marshal(v.Export())
	if err != nil {
		fail("%s: %v", name, err)
	}
	var out map[string]any
	if json.Unmarshal(data, &out) != nil {
		fail("%s: a node of one output answers with a message, not with a list: %s", name, data)
	}
	if out == nil {
		return nil
	}
	return []map[string]any{out}
}

func check(ok bool, format string, a ...any) {
	if !ok {
		fail(format, a...)
	}
}

// text is a field of the payload of a message to dtm2sim: <slide>.<field>
func text(msgs []map[string]any, slide, field string) string {
	check(len(msgs) > 0 && msgs[0] != nil, "no message to dtm2sim")
	payload, _ := msgs[0]["payload"].(map[string]any)
	panel, _ := payload[slide].(map[string]any)
	s, _ := panel[field].(string)
	check(s != "", "no %s.%s in %v", slide, field, payload)
	return s
}

func payloadOf(msgs []map[string]any, k int) map[string]any {
	check(len(msgs) > k && msgs[k] != nil, "no message at the output %d", k+1)
	p, _ := msgs[k]["payload"].(map[string]any)
	return p
}

// solved checks that go.fem solves a model under its own weight (its supports hold it)
func solved(model any, what string) {
	data, err := json.Marshal(model)
	check(err == nil, "%s: %v", what, err)
	var m map[string]any
	check(json.Unmarshal(data, &m) == nil, "%s: not JSON", what)
	m["loads"] = []any{map[string]any{"gravity": []any{0.0, 0.0, -9.81}}}
	parsed, err := fem.Parse(m)
	check(err == nil, "%s: %v", what, err)
	res, err := fem.Solve(context.Background(), parsed, fem.Options{})
	check(err == nil && res != nil, "%s under its weight: %v", what, err)
}

// calculated solves a job of a Function node as fem_runner does, with the values of its parameters, and gives its report
func calculated(job map[string]any, what string) *fem.Report {
	values, _ := job["parameters"].(map[string]any)
	filled, _, err := fem.FillParameters(job["model"].(map[string]any), values)
	check(err == nil, "%s: %v", what, err)
	model, err := fem.Parse(filled)
	check(err == nil, "%s: %v", what, err)
	res, err := fem.Solve(context.Background(), model, fem.Options{})
	check(err == nil, "%s: %v", what, err)
	return model.Report(res)
}

// resultValue is a value of a node FEM Results (build.py: FRAME_VALUES, LOADS_VALUES)
type resultValue struct {
	Name, Field, Group, Statistic string
	Scale                         float64
}

// resultsOf gives payload.values of a node FEM Results
func resultsOf(r *fem.Report, values []resultValue) map[string]any {
	out := map[string]any{}
	for _, v := range values {
		fields := r.Fields
		if v.Group != "" {
			check(r.Groups[v.Group] != nil, "the group %s is not in the report", v.Group)
			fields = r.Groups[v.Group].Fields
		}
		f, ok := fields[v.Field]
		if !ok { // the von Mises stress of the shells is a field of its own, which the node looks for too
			f, ok = fields["shell "+v.Field]
		}
		check(ok, "%s: the report has no %s in %q", v.Name, v.Field, v.Group)
		value := f.Max.Value
		if v.Statistic == "min" {
			value = f.Min.Value
		} else if v.Statistic == "abs" {
			value = math.Max(math.Abs(f.Min.Value), math.Abs(f.Max.Value))
		}
		out[v.Name] = value * v.Scale
	}
	return out
}

// sameFrame checks the results of the frame with those of one whose loads are numbers, written here apart
func sameFrame(got map[string]any, q float64, fromEast bool) {
	k := q * 1000 * 6 // N/m: a frame every 6 m
	sign, windward, leeward, up, down := 1.0, 0, 3, 1, 2
	if fromEast {
		sign, windward, leeward, up, down = -1, 3, 0, 2, 1
	}
	text, _ := json.Marshal(map[string]any{
		"problem": "structural", "elemType": "FRAME2D",
		"nodes":      [][]float64{{0, 0}, {0, 8}, {10, 10}, {20, 8}, {20, 0}},
		"elements":   [][]int{{0, 1}, {1, 2}, {2, 3}, {3, 4}},
		"materials":  map[string]any{"S275": map[string]any{"E": 2.1e11, "nu": 0.3}},
		"sections":   map[string]any{"column": map[string]any{"shape": map[string]any{"profile": "IPE 400"}}, "rafter": map[string]any{"shape": map[string]any{"profile": "IPE 360"}}},
		"properties": []any{map[string]any{"elements": []int{0, 3}, "material": "S275", "section": "column"}, map[string]any{"elements": []int{1, 2}, "material": "S275", "section": "rafter"}},
		"supports":   []any{map[string]any{"nodes": []int{0, 4}, "fix": "pinned"}},
		"loads": []any{
			map[string]any{"elements": []int{1, 2}, "qy": -0.3 * 1000 * 6},
			map[string]any{"elements": windward, "qx": sign * 0.8 * k}, map[string]any{"elements": leeward, "qx": sign * 0.5 * k},
			map[string]any{"elements": up, "qy": 0.9 * k, "axes": "local"}, map[string]any{"elements": down, "qy": 0.5 * k, "axes": "local"},
		},
	})
	model, err := fem.ParseJSON(text)
	check(err == nil, "the frame with numbers: %v", err)
	res, err := fem.Solve(context.Background(), model, fem.Options{})
	check(err == nil, "the frame with numbers: %v", err)
	// the report has the greatest moment along the bars, which may be inside one: the ends alone give a little less
	r := model.Report(res).Fields["Mz"]
	most := r.Max
	if -r.Min.Value > most.Value {
		most = r.Min
	}
	moment := 0.0
	for _, e := range res.Elements.Mz {
		for _, m := range e {
			moment = math.Max(moment, math.Abs(m))
		}
	}
	fmt.Printf("the greatest moment: %.3f kN·m at %.2f m of the bar %d; at the ends of the bars, %.3f\n", most.Value/1e3, *most.X, *most.Element, moment/1e3)
	check(math.Abs(most.Value) >= moment*(1-1e-9) && math.Abs(most.Value) < moment*1.01, "the moment along the bars %v, and at their ends %v", most.Value, moment)
	want := map[string]float64{"moment_kNm": math.Abs(most.Value) / 1e3, "drift_mm": math.Max(math.Abs(res.Nodes["ux"][1]), math.Abs(res.Nodes["ux"][3])) * 1e3,
		"west_foot_kN": res.Reactions["fy"]["0"] / 1e3, "east_foot_kN": res.Reactions["fy"]["4"] / 1e3}
	for name, w := range want {
		v, _ := got[name].(float64)
		check(math.Abs(v-w) <= 1e-9*math.Abs(w), "%s of the frame: %v, and %v with its loads as numbers", name, v, w)
	}
	fmt.Printf("the same frame (from the east: %v): %v\n", fromEast, want)
}

func main() {
	if len(os.Args) != 2 {
		fail("go run . <nodes dir>")
	}
	dir := os.Args[1]
	vm := goja.New()
	_ = vm.Set("REAL_FEM", fl.NewFem(node{}, nil))
	_ = vm.Set("REAL_GEO", fl.NewGeo(node{}, nil))
	yard, err := os.ReadFile(filepath.Join(dir, "..", "scenes", "yard.glb"))
	if err != nil {
		fail("the scene of the yard (build.py writes it): %v", err)
	}
	_ = vm.Set("YARD_GLB", vm.NewArrayBuffer(yard))
	if _, err := vm.RunString(shared); err != nil {
		fail("%v", err)
	}
	r := runtime{vm}

	// the forecast: hourly from an hour ago, a gust of 22 m/s in 5 h and 8 mm of rain
	forecast := r.load(filepath.Join(dir, "forecast.js"))
	now := time.Now().UTC().Truncate(time.Hour)
	series := map[string][]any{}
	for h := -1; h < 47; h++ {
		series["time"] = append(series["time"], now.Add(time.Duration(h)*time.Hour).Format(time.RFC3339))
		gust := 8.0
		if h == 5 {
			gust = 22
		}
		rain := 0.0
		if h >= 2 && h < 6 {
			rain = 2
		}
		series["wind_gusts_10m"] = append(series["wind_gusts_10m"], gust)
		series["wind_10m_speed"] = append(series["wind_10m_speed"], gust/1.6)
		series["wind_10m_direction"] = append(series["wind_10m_direction"], 290.0)
		series["precipitation"] = append(series["precipitation"], rain)
		series["temperature_2m"] = append(series["temperature_2m"], 12+float64(h%24)/4)
	}
	out := r.call("forecast", forecast, map[string]any{"source": "open-meteo", "issued": now.Format(time.RFC3339),
		"lon": -0.417, "lat": 39.428, "series": series})
	fmt.Println("forecast:\n" + text(out, "site", "forecast"))
	check(len(out) == 2, "the forecast calculates nothing by itself: %d outputs", len(out))
	alarms := payloadOf(out, 1)
	check(alarms["gust"] == 22.0 && alarms["rain24"] == 8.0, "the alarms: %v", alarms)
	// the local wind, with its button: the forecast kept
	localWind := r.load(filepath.Join(dir, "local_wind.js"))
	out = r.call("local wind", localWind, map[string]any{"$slide": "site", "wind": 1})
	fmt.Println("local wind: " + text(out, "site", "wind"))
	wind := payloadOf(out, 1)
	probes, _ := wind["wind"].(map[string]any)["probes"].([]any)
	check(len(probes) == 1 && wind["series"] != nil, "the wind job: %v", wind)
	check(r.call("forecast", forecast, map[string]any{"other": 1}) == nil, "a message that is not a forecast")

	// the wind over the terrain, and the warehouse under it
	warehouse := r.load(filepath.Join(dir, "warehouse_wind.js"))
	fmt.Println("accepted: " + text(r.call("warehouse", warehouse, map[string]any{"accepted": true, "jobId": "j1"}), "site", "wind"))
	fmt.Println("progress: " + text(r.call("warehouse", warehouse, map[string]any{"jobId": "j1", "state": "running", "cpuSeconds": 12}), "site", "wind"))
	fmt.Println("failed: " + text(r.call("warehouse", warehouse, map[string]any{"jobId": "j1", "state": "failed", "attempts": 1, "error": "no terrain"}), "site", "wind"))
	out = r.call("warehouse", warehouse, map[string]any{"jobId": "j1", "state": "done", "attempts": 1, "set": "local_wind",
		"result": map[string]any{"probes": []any{}}})
	fmt.Println("wind: " + text(out, "site", "wind"))
	pressure := payloadOf(out, 1)
	q, _ := pressure["pressure"].(float64)
	// 18 m/s at 10 m, to the ridge (10 m) with z0 = 0.3 and a gust of 1.7: ½·1.25·(1.7·18)² = 0.585 kN/m²
	check(math.Abs(q-0.59) < 0.011, "the pressure %v", pressure)
	// the frame that goes to fem_runner, and what the node FEM Results reads of it
	job := payloadOf(out, 2)
	check(job["fem_runner_type"] == "viewer" && vm.Get("SAVED").Export() == nil, "the frame is calculated by fem_runner: %v", job)
	frameValues := []resultValue{{"moment_kNm", "Mz", "", "abs", 1e-3}, {"drift_mm", "ux", "eaves", "abs", 1e3},
		{"west_foot_kN", "reaction fy", "west_foot", "min", 1e-3}, {"east_foot_kN", "reaction fy", "east_foot", "min", 1e-3}}
	values := resultsOf(calculated(job, "the frame"), frameValues)
	// the loads of the parameters are those of EN 1991-1-4 put on a frame without them, from the west and from the east
	windOf := func() float64 {
		var w struct{ Q float64 }
		check(json.Unmarshal([]byte(vm.Get("KV").ToObject(vm).Get("riverside_frame_wind").String()), &w) == nil && w.Q > 0, "the wind of the frame")
		return w.Q
	}
	sameFrame(values, windOf(), false)
	model, _ := json.Marshal(job["model"])
	_, _ = vm.RunString("WIND_FROM = 80")
	east := payloadOf(r.call("warehouse", warehouse, map[string]any{"jobId": "j1", "state": "done", "attempts": 1, "set": "local_wind"}), 2)
	sameFrame(resultsOf(calculated(east, "the frame from the east"), frameValues), windOf(), true)
	again, _ := json.Marshal(east["model"])
	check(string(again) == string(model), "another wind is another version of the model of the frame: only its values must change")
	_, _ = vm.RunString("WIND_FROM = 285")
	r.call("warehouse", warehouse, map[string]any{"jobId": "j1", "state": "done", "attempts": 1, "set": "local_wind"})
	frameReport := r.load(filepath.Join(dir, "frame_report.js"))
	check(strings.Contains(text(r.callOne("frame", frameReport, map[string]any{"accepted": false, "error": "no turn"}), "warehouse", "frame"), "no turn"), "a frame refused")
	check(r.callOne("frame", frameReport, map[string]any{"jobId": "f1", "state": "done", "attempts": 1}) == nil, "FEM Results says the end")
	frame := text(r.callOne("frame", frameReport, map[string]any{"jobId": "f1", "values": values, "ok": values["drift_mm"].(float64) < 53.3,
		"run": map[string]any{"model": "warehouse_frame", "version": 1.0}}), "warehouse", "frame")
	fmt.Println(frame)
	check(strings.Contains(frame, "uplift"), "a suction of 0.9 on the roof lifts a light frame: %s", frame)

	// the buttons of the slide buildings: a wind chosen, and the forecast kept by the node Forecast
	var kept []map[string]any
	check(json.Unmarshal([]byte(vm.Get("KV").ToObject(vm).Get("riverside_cfd_forecast").String()), &kept) == nil && len(kept) == 25,
		"the forecast kept for the buildings: %v", vm.Get("KV").ToObject(vm).Get("riverside_cfd_forecast"))
	scenarioWind := r.load(filepath.Join(dir, "wind_scenario.js"))
	check(r.call("wind scenario", scenarioWind, map[string]any{"$slide": "buildings", "speed": 15}) == nil, "the sliders are of the View tab")
	windView := r.load(filepath.Join(dir, "wind_view.js"))
	for slide, field := range map[string]string{"buildings": "cfd", "loads": "state", "yard": "state"} {
		said := text(r.callOne("wind view", windView, map[string]any{"$slide": slide, "speed": 15, "direction": 300}), slide, field)
		fmt.Println("wind view: " + said)
		check(strings.Contains(said, "15 m/s at 10 m from the NW (300°)"), "the wind of the sliders: %s", said)
	}
	check(r.callOne("wind view", windView, map[string]any{"$slide": "site"}) == nil,
		"another slide in the View tab")
	out = r.call("wind scenario", scenarioWind, map[string]any{"$slide": "buildings", "speed": 15, "direction": 300, "calculate": 1})
	fmt.Println("wind scenario: " + text(out, "buildings", "cfd"))
	chosen, _ := payloadOf(out, 1)["cfd"].(map[string]any)
	times, _ := chosen["times"].([]any)
	check(len(times) == 1 && times[0].(map[string]any)["speed"] == 15.0 && times[0].(map[string]any)["direction"] == 300.0 &&
		len(chosen["probes"].([]any)) == 1, "the wind chosen: %v", chosen)
	_, err = time.Parse(time.RFC3339, times[0].(map[string]any)["time"].(string))
	check(err == nil, "the time of the wind chosen: %v", times[0])
	out = r.call("wind scenario", scenarioWind, map[string]any{"$slide": "buildings", "forecast": 1})
	fmt.Println("wind scenario: " + text(out, "buildings", "cfd"))
	chosen, _ = payloadOf(out, 1)["cfd"].(map[string]any)
	check(len(chosen["times"].([]any)) == 25, "the forecast sent: %v", chosen)
	// the transient calculation: only the directions of the 12 that the wind chosen needs
	for direction, want := range map[float64]string{270: "[270]", 280: "[270 300]", 345: "[330 0]"} {
		out = r.call("wind scenario", scenarioWind, map[string]any{"$slide": "buildings", "speed": 25, "direction": direction, "transient": 1})
		chosen, _ = payloadOf(out, 1)["cfd"].(map[string]any)
		check(chosen["method"] == "les" && fmt.Sprint(chosen["only"]) == want, "the transient calculation from %g°: %v", direction, chosen)
	}
	fmt.Println("wind scenario: " + text(out, "buildings", "cfd"))
	out = r.call("wind scenario", scenarioWind, map[string]any{"$slide": "buildings", "comfort": 1})
	fmt.Println("wind scenario: " + text(out, "buildings", "cfd"))
	chosen, _ = payloadOf(out, 1)["cfd"].(map[string]any)
	check(chosen["comfort"] == true && chosen["times"] == nil && len(chosen["probes"].([]any)) == 1, "the comfort asked: %v", chosen)

	// the wind around the buildings
	cfd := r.load(filepath.Join(dir, "cfd_report.js"))
	check(r.call("cfd", cfd, map[string]any{"accepted": false, "skipped": true}) == nil, "a skipped forecast")
	fmt.Println("accepted: " + text(r.call("cfd", cfd, map[string]any{"accepted": true, "jobId": "j3"}), "buildings", "cfd"))
	fmt.Println("progress: " + text(r.call("cfd", cfd, map[string]any{"jobId": "j3", "state": "running", "done": 5, "total": 12, "cpuSeconds": 2400}), "buildings", "cfd"))
	out = r.call("cfd", cfd, map[string]any{"jobId": "j3", "state": "done", "attempts": 1, "cpuSeconds": 9000, "result": map[string]any{
		"start": "2026-12-23T10:00:00Z", "times": []any{0.0, 3600.0}, "heights": []any{1.75, 10.0}, "maxSpeed": []any{9.4, 14.2},
		"cases": []any{map[string]any{"direction": 0.0, "converged": true, "cached": true},
			map[string]any{"direction": 30.0, "cached": true, "converged": false, "averaged": 500.0, "cpChange": 0.012, "cpSwing": 0.2}},
		"warnings": []any{"1 of 2 directions did not converge in 1000 iterations (30°): they give the mean of the last 500, as is usual between buildings, and that of the pressures is steady: it moves up to 0.012 of Cp (a single iteration swings up to 0.20)"},
		"probes": []any{map[string]any{"name": "door", "speed": []any{[]any{4.1, 6.0}, []any{nil, nil}},
			"direction": []any{[]any{280.0, 285.0}, []any{nil, nil}}}}}})
	fmt.Println(text(out, "buildings", "cfd"))
	check(strings.Contains(text(out, "buildings", "cfd"), "2 already calculated, 1 converged, 1 with the mean of their iterations;") &&
		strings.Contains(text(out, "buildings", "cfd"), "✓ steady: the mean of the last 500 iterations moves up to 0.012 of Cp (30°)") &&
		!strings.Contains(text(out, "buildings", "cfd"), "did not converge"), "the convergence: %s", text(out, "buildings", "cfd"))
	// one that still moves is warned of
	moving := r.call("cfd", cfd, map[string]any{"jobId": "j3", "state": "done", "attempts": 1, "cpuSeconds": 9000, "result": map[string]any{
		"cases":    []any{map[string]any{"direction": 30.0, "converged": false, "averaged": 500.0, "cpChange": 0.09}},
		"warnings": []any{"1 of 1 directions did not converge in 1000 iterations (30°): they give the mean of the last 500, and that of the pressures still moves up to 0.09 of Cp; raise iterations"}}})
	check(strings.Contains(text(moving, "buildings", "cfd"), "| Mean pressures | not steady yet") && strings.Contains(text(moving, "buildings", "cfd"), "⚠️ 1 of 1 directions did not"),
		"what still moves: %s", text(moving, "buildings", "cfd"))
	door := payloadOf(out, 1)
	check(door["door"] == 4.1, "the wind at the door: %v", door)
	check(strings.Contains(text(out, "buildings", "cfd"), "12-23 10:00 UTC"), "the hour of the strongest wind")
	// the comfort: the share of the area in each class, and the door
	out = r.call("cfd", cfd, map[string]any{"jobId": "j4", "state": "done", "attempts": 1, "cpuSeconds": 30, "result": map[string]any{
		"times": []any{}, "heights": []any{1.75, 10.0}, "cases": []any{map[string]any{"direction": 0.0, "cached": true}},
		"comfort": map[string]any{"criteria": "lawson", "factor": 0.867, "gusts": true, "heights": []any{1.75, 10.0},
			"areas":       []any{[]any{0.42, 0.31, 0.17, 0.08, 0.02}, []any{0.1, 0.2, 0.3, 0.2, 0.2}},
			"safetyAreas": []any{[]any{0.97, 0.02, 0.01}, []any{0.9, 0.05, 0.05}},
			"probes": []any{map[string]any{"name": "door", "class": []any{2.0, 3.0}, "safety": []any{0.0, 0.0},
				"speed5": []any{5.3, 7.1}, "over5": []any{6.2, 14.0}}}}}})
	fmt.Println(text(out, "buildings", "cfd"))
	comfort := text(out, "buildings", "cfd")
	check((len(out) < 2 || out[1] == nil) && strings.Contains(comfort, "| 🟦 sitting | 42% |") && strings.Contains(comfort, "**At the door:** 🟩 standing; 5.3 m/s") &&
		strings.Contains(comfort, "| ⚠️ unsafe for the frail and the cyclists or worse | 3% |"), "the comfort report: %s", comfort)

	// the geometry of the calculation: its button asks for it without calculating, and the report says the heights
	check(r.call("wind scenario", scenarioWind, map[string]any{"$slide": "geometry", "draw": 0}) == nil, "the geometry without its button")
	out = r.call("wind scenario", scenarioWind, map[string]any{"$slide": "geometry", "draw": 1, "direction": 90})
	fmt.Println("geometry: " + text(out, "geometry", "state"))
	draw, _ := payloadOf(out, 1)["cfd"].(map[string]any)
	winds, _ := draw["times"].([]any)
	check(draw["draw"] == true && len(winds) == 1 && fmt.Sprint(winds[0].(map[string]any)["direction"]) == "90", "the geometry asked: %v", draw)
	counts := map[string]any{"total": 157.0, "height": 1.0, "levels": 0.0, "catastro": 100.0, "added": 44.0, "assumed": 12.0, "assumedHeight": 9.0,
		"domain":   map[string]any{"direction": 270.0, "length": 832.0, "width": 608.0, "height": 154.0},
		"analysed": []any{map[string]any{"name": "Warehouse", "height": 8.5, "from": "height"}, map[string]any{"name": "Tank 1", "height": 0.0, "from": "scene"}}}
	out = r.call("cfd report", cfd, map[string]any{"accepted": false, "skipped": true, "drawn": true, "reason": "drawn", "buildings": counts})
	heights := text(out, "geometry", "state")
	fmt.Println(heights)
	check(strings.Contains(heights, "| the floors of the Catastro | 100 |") && strings.Contains(heights, "only the Catastro has | 44 |") &&
		strings.Contains(heights, "from 270°: 832 m along the wind, 608 m across it and 154 m high") &&
		strings.Contains(heights, "**Warehouse** (8.5 m, given in metres), **Tank 1**.") && !strings.Contains(heights, "🟦 blue") && payloadOf(out, 0)["buildings"] == nil, "the heights: %s", heights)
	out = r.call("cfd report", cfd, map[string]any{"accepted": true, "jobId": "j9", "buildings": counts})
	check(strings.Contains(text(out, "geometry", "state"), "157 buildings") && strings.Contains(text(out, "buildings", "cfd"), "j9"), "the job accepted")
	check(r.call("cfd report", cfd, map[string]any{"accepted": false, "skipped": true, "reason": "the same"}) == nil, "a job skipped")

	// the mesh of OpenFOAM: a job of its own, told in the slide of the geometry
	out = r.call("wind scenario", scenarioWind, map[string]any{"$slide": "geometry", "mesh": 1, "draw": 0, "direction": 90})
	asked, _ := payloadOf(out, 1)["cfd"].(map[string]any)
	check(asked["mesh"] == true && asked["draw"] == nil && strings.Contains(text(out, "geometry", "mesh"), "OpenFOAM"), "the mesh asked: %v", asked)
	out = r.call("cfd report", cfd, map[string]any{"accepted": true, "mesh": true, "jobId": "j10", "buildings": counts})
	check(strings.Contains(text(out, "geometry", "mesh"), "j10") && strings.Contains(text(out, "geometry", "state"), "157 buildings") && payloadOf(out, 0)["buildings"] == nil, "the mesh accepted")
	out = r.call("cfd report", cfd, map[string]any{"jobId": "j10", "mesh": true, "state": "done", "attempts": 1, "drawn": true, "result": map[string]any{
		"mesh": map[string]any{"direction": 90.0, "cells": 712345.0, "hexahedra": 655000.0, "cell": 8.0, "cellSize": 1.0, "length": 832.0, "width": 608.0,
			"height": 154.0, "lost": []any{"Building 7"}, "full": true, "memoryMB": 3364.0}, "jobMemoryMB": 13107.0, "atATime": 3.0}})
	fmt.Println(text(out, "geometry", "mesh"))
	check(strings.Contains(text(out, "geometry", "mesh"), "about 712 000 cells, 92% of them hexahedra, from 8 m far away to 1.0 m") &&
		strings.Contains(text(out, "geometry", "mesh"), "Building 7") && strings.Contains(text(out, "geometry", "mesh"), "about 3.4 GB of memory: fem_runner does 3 at a time") && payloadOf(out, 0)["buildings"] == nil, "the mesh drawn: %s", text(out, "geometry", "mesh"))

	// the warnings of the mesh and the memory, while it is calculated and at the end, once each
	out = r.call("cfd report", cfd, map[string]any{"jobId": "j11", "state": "progress", "warnings": []any{"the mesh reached the most cells"}})
	check(strings.Contains(text(out, "buildings", "cfd"), "⚠️ The mesh reached the most cells."), "the warning while it is calculated: %s", text(out, "buildings", "cfd"))
	out = r.call("cfd report", cfd, map[string]any{"jobId": "j11", "state": "done", "attempts": 1, "warnings": []any{"the mesh reached the most cells"},
		"result": map[string]any{"cases": []any{}, "times": []any{}, "maxSpeed": []any{5.0, 9.0}, "warnings": []any{"the mesh reached the most cells"}}})
	check(strings.Count(text(out, "buildings", "cfd"), "reached the most cells") == 1, "the warning at the end: %s", text(out, "buildings", "cfd"))

	// a flood scenario, and its report
	scenario := r.load(filepath.Join(dir, "flood_scenario.js"))
	floodView := r.load(filepath.Join(dir, "flood_view.js"))
	fmt.Println("flood view: " + text(r.callOne("flood view", floodView, map[string]any{"$slide": "site", "peak": 400}), "site", "flood"))
	out = r.call("scenario", scenario, map[string]any{"$slide": "site", "peak": 600, "duration": 6, "rain": 40, "simulated": 8, "simulate": 1})
	fmt.Println("scenario: " + text(out, "site", "flood"))
	flood, _ := payloadOf(out, 1)["flood"].(map[string]any)
	inflow := flood["inflows"].([]any)[0].(map[string]any)
	check(math.Abs(inflow["lat"].(float64)-39.43) < 0.002, "the inlet is not in the channel: %v", inflow)
	data, _ := json.Marshal(flood)
	fmt.Println("the flood job: " + string(data))
	reads := len(vm.Get("READS").Export().([]any))
	r.call("scenario", scenario, map[string]any{"$slide": "site", "simulate": 1})
	check(len(vm.Get("READS").Export().([]any)) == reads, "the inlet is read again")

	report := r.load(filepath.Join(dir, "flood_report.js"))
	fmt.Println("accepted: " + text(r.call("report", report, map[string]any{"accepted": true, "jobId": "j2"}), "site", "flood"))
	out = r.call("report", report, map[string]any{"jobId": "j2", "state": "done", "attempts": 1, "cpuSeconds": 40,
		"result": map[string]any{"floodedArea": 412000.0, "maxDepth": 2.31, "probes": []any{map[string]any{
			"name": "warehouse", "i": 80, "j": 90, "maxDepth": 0.42, "maxSpeed": 0.8, "arrival": 5400.0}}}})
	fmt.Println(text(out, "site", "flood"))
	water := payloadOf(out, 1)
	check(water["depth"] == 0.42 && water["arrivalHours"] == 1.5, "the water: %v", water)

	// the warehouse under the wind of OpenFOAM: the box sent is a model of go.fem, and the report of its loads
	loadScenario := r.load(filepath.Join(dir, "load_scenario.js"))
	check(r.call("load scenario", loadScenario, map[string]any{"$slide": "loads", "speed": 30}) == nil, "the sliders are of the View tab")
	out = r.call("load scenario", loadScenario, map[string]any{"$slide": "loads", "speed": 30, "direction": 240, "gust": 1.4, "load": 1})
	fmt.Println("load scenario: " + text(out, "loads", "state"))
	sent := payloadOf(out, 1)
	wl, _ := sent["windLoad"].(map[string]any)
	check(wl["speed"] == 30.0 && wl["direction"] == 240.0 && wl["gust"] == 1.4, "the wind of the loads: %v", wl)
	faces, err := fem.PressureFaces(sent["model"], nil)
	check(err == nil && len(faces) > 1000, "the skin of the warehouse: %v, %d faces", err, len(faces))
	ridge := 0.0
	for _, f := range faces {
		ridge = math.Max(ridge, f.Centroid[2])
	}
	check(ridge > 9.5 && ridge < 10, "the ridge of the warehouse at 10 m: %.2f", ridge)
	solved(sent["model"], "the warehouse")
	// what FEM Results reads of it, here under its weight
	pushed := map[string]any{}
	for k, v := range sent["model"].(map[string]any) {
		pushed[k] = v
	}
	pushed["loads"] = []any{map[string]any{"gravity": []any{0.0, 0.0, -9.81}}}
	skin := calculated(map[string]any{"model": pushed}, "the skin")
	skinValues := resultsOf(skin, []resultValue{{"ux_mm", "ux", "", "abs", 1e3}, {"uy_mm", "uy", "", "abs", 1e3}, {"uz_mm", "uz", "", "abs", 1e3},
		{"walls_MPa", "vonMises", "walls", "max", 1e-6}, {"roof_MPa", "vonMises", "roof", "max", 1e-6}})
	// the pressures along the time: without the gust factor of the slider
	out = r.call("load scenario", loadScenario, map[string]any{"$slide": "loads", "speed": 30, "direction": 240, "gust": 1.4, "play": 1})
	fmt.Println("load scenario: " + text(out, "loads", "state"))
	wl, _ = payloadOf(out, 1)["windLoad"].(map[string]any)
	check(wl["speed"] == 30.0 && wl["gust"] == nil && wl["evolution"] != nil && payloadOf(out, 1)["model"] != nil, "the evolution asked: %v", wl)
	loads := r.load(filepath.Join(dir, "loads_report.js"))
	check(strings.Contains(text(r.callOne("loads", loads, map[string]any{"accepted": false, "error": "only the transient cases (les) have the evolution of the pressures: these are steady"}),
		"loads", "state"), "Transient (LES)"), "what to do without the transient cases")
	out = r.callOne("loads", loads, map[string]any{"accepted": true, "jobId": "j6", "windLoad": map[string]any{
		"speed": 30.0, "direction": 240.0, "key": "0123456789abcdef", "faces": 1800.0, "loaded": 1800.0, "q": 562.5,
		"minPressure": -1650.0, "maxPressure": 640.0, "force": []any{120000.0, 60000.0, 540000.0}, "warnings": []any{},
		"evolution": map[string]any{"frames": 60.0, "seconds": 10.0, "from": 42.0, "of": 80.0, "greatestForceAt": 5.0, "leastForce": 210000.0, "greatestForce": 556000.0}}})
	fmt.Println(text(out, "loads", "loads"))
	check(strings.Contains(text(out, "loads", "loads"), "| Greatest force | 556 kN, at t = 5.00 s |"), "the greatest force of the evolution")
	fmt.Println(text(r.callOne("loads", loads, map[string]any{"accepted": false, "error": "the cases have no pressures"}), "loads", "state"))
	check(strings.Contains(text(r.callOne("loads", loads, map[string]any{"accepted": false, "error": "the digital twin has no cases of OpenFOAM"}),
		"loads", "state"), "Calculate this wind"), "what to do without the cases of OpenFOAM")
	out = r.callOne("loads", loads, map[string]any{"accepted": true, "jobId": "j5", "windLoad": map[string]any{
		"speed": 30.0, "direction": 240.0, "key": "0123456789abcdef", "faces": 1800.0, "loaded": 1800.0, "q": 1102.5,
		"minPressure": -1650.0, "maxPressure": 640.0, "force": []any{120000.0, 60000.0, 540000.0}, "warnings": []any{}}})
	fmt.Println(text(out, "loads", "state"))
	fmt.Println(text(out, "loads", "loads"))
	check(strings.Contains(text(out, "loads", "loads"), "| Vertical force | 540 kN (uplift) |"), "the uplift")
	check(r.callOne("loads", loads, map[string]any{"jobId": "j5", "state": "running"}) == nil, "a progress message")
	fmt.Println(text(r.callOne("loads", loads, map[string]any{"jobId": "j5", "state": "done", "attempts": 1}), "loads", "state"))
	out = r.callOne("loads", loads, map[string]any{"jobId": "j5", "values": skinValues, "run": map[string]any{"model": "warehouse_openfoam", "version": 4.0}})
	fmt.Println(text(out, "loads", "results"))
	check(strings.Contains(text(out, "loads", "results"), "version 4"), "the results of the warehouse")
	// the yard: its scene as the node cfd_wind reads it, and the structure that fem.FromScene makes of it
	meshes, err := fem.ReadSceneMeshes(yard)
	check(err == nil, "the scene of the yard: %v", err)
	names := map[string]bool{}
	for _, m := range meshes {
		names[m.Name] = true
		if strings.HasPrefix(m.Name, "Column") {
			check(m.Extras["cfd"] == "ignore", "%s out of the wind: %v", m.Name, m.Extras)
		}
	}
	check(names["Tank A"] && names["Tank B"] && names["Canopy"] && len(meshes) == 7, "the objects of the yard: %v", names)
	yardScenario := r.load(filepath.Join(dir, "yard_scenario.js"))
	out = r.call("yard scenario", yardScenario, map[string]any{"$slide": "yard", "speed": 30, "direction": 270, "gust": 1.5, "load": 1})
	fmt.Println("yard scenario: " + text(out, "yard", "state"))
	sent = payloadOf(out, 1)
	check(sent["windLoad"].(map[string]any)["speed"] == 30.0, "the wind of the yard: %v", sent["windLoad"])
	faces, err = fem.PressureFaces(sent["model"], nil)
	check(err == nil && len(faces) > 300, "the shells of the yard: %v, %d faces", err, len(faces))
	// the canopy at its mid-plane, 5 m; the tanks up to 10 m
	var canopy, top float64
	for _, f := range faces {
		if math.Abs(f.Normal[2]) > 0.99 && f.Centroid[2] > 4 && f.Centroid[2] < 6 {
			canopy++
		}
		top = math.Max(top, f.Centroid[2])
	}
	check(canopy > 20 && top > 9.5 && top <= 10, "the canopy (%v shells near 5 m) and the tops of the tanks (%.2f)", canopy, top)
	solved(sent["model"], "the yard")
	yardReport := r.load(filepath.Join(dir, "yard_report.js"))
	out = r.callOne("yard report", yardReport, map[string]any{"accepted": true, "jobId": "j6", "windLoad": map[string]any{
		"speed": 30.0, "direction": 270.0, "key": "0123456789abcdef", "faces": 900.0, "loaded": 880.0, "q": 1265.6,
		"minPressure": -1900.0, "maxPressure": 1000.0, "force": []any{250000.0, 1000.0, 30000.0}, "warnings": []any{}}})
	fmt.Println(text(out, "yard", "state"))
	fmt.Println(text(out, "yard", "loads"))
	check(strings.Contains(text(out, "yard", "loads"), "| Horizontal force | 250 kN |"), "the force on the yard")
	fmt.Println(text(r.callOne("yard report", yardReport, map[string]any{"jobId": "j6", "state": "done", "attempts": 1}), "yard", "state"))
	fmt.Println("all the steps passed")
}
