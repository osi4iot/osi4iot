// Runs the Function nodes of the floating wind turbine as the platform would, with the go.fem of the pipelines (only
// read: ../../../images/pipelines), an in-memory store and an Open-Meteo that does not leave this computer:
//
//	go run . <nodes dir> <out dir>
//
// It goes through a session and stops on what is wrong: the weather and the response of the platform, its motion, a
// scenario of the simulator, the readings of the virtual sensors and of a real station, the motions of a storm and the
// structure. It writes in <out dir> what fem.SaveToSlide would save (model.glb, results.json) and the answers.
package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/dop251/goja"
	"pipelines/common"
	"pipelines/dsp"
	fl "pipelines/function_library"
)

type node struct{ common.Node }

func (node) GetNodeContext() context.Context { return context.Background() }

func fail(format string, a ...any) {
	fmt.Fprintf(os.Stderr, format+"\n", a...)
	os.Exit(1)
}

func check(ok bool, format string, a ...any) {
	if !ok {
		fail(format, a...)
	}
}

const shared = `var KV = {}, TAB = {}, SAVED = null, ASKED = [], ONLINE = true;
var STORE = { GetStringValue: (k) => (k in KV ? KV[k] : ""), SetValue: (k, v) => { KV[k] = v; }, DeleteEntry: (k) => { delete KV[k]; } };
var TAB_STORE = { GetStringValue: (k) => (k in TAB ? TAB[k] : ""), SetValue: (k, v) => { TAB[k] = v; } };
var FEM = new Proxy({}, { get: (t, k) => k === "SaveToSlide"
	? (x, o) => { SAVED = { export: x, options: o }; return { saved: true, version: "local" }; }
	: REAL_FEM[k] });
// three days from midnight: a wind of 9 to 13 m/s that turns through the north, and waves of 1.7 to 2.7 m
var HTTP = { GetWithProviderKey: (provider, url) => {
	if (provider !== "openmeteo") throw new Error("provider " + provider);
	ASKED.push(url);
	if (!ONLINE) return null;
	const t0 = Math.floor(Date.now() / 86400000) * 86400, time = [], h = [];
	for (let i = 0; i < 72; i++) { time.push(t0 + 3600 * i); h.push(i); }
	const wave = (i) => (1 - Math.cos(2 * Math.PI * i / 36)) / 2;
	if (url.includes("marine-api")) return { hourly: { time: time, wave_height: h.map((i) => 1.7 + wave(i)), wave_direction: h.map((i) => (355 + i / 4) % 360),
		wave_period: h.map((i) => (i === 71 ? null : 7.5)) } };
	return { hourly: { time: time, wind_speed_80m: h.map((i) => 9 + 4 * wave(i)), wind_speed_120m: h.map((i) => 9.8 + 4 * wave(i)), wind_direction_80m: h.map((i) => (350 + i) % 360) } };
} };
function Go() { return { All: () => ({ fem: FEM, kvStore: STORE, http: HTTP, log: { Warnf: () => {}, Infof: () => {} },
	utils: { GetTopicFromMessage: (m) => "Topic_" + m.topic } }), KvStore: () => STORE, TabStore: () => TAB_STORE }; }`

type runtime struct {
	vm     *goja.Runtime
	dir    string
	common string
}

func (r runtime) load(name string) goja.Callable {
	src, err := os.ReadFile(filepath.Join(r.dir, name))
	if err != nil {
		fail("%v", err)
	}
	common := r.common
	if strings.HasPrefix(name, "motion") { // as build.py does
		moves, err := os.ReadFile(filepath.Join(r.dir, "moves.js"))
		check(err == nil, "%v", err)
		common += string(moves)
	}
	v, err := r.vm.RunString("(function () {\n" + common + string(src) + "\nreturn process;\n})()")
	if err != nil {
		fail("%s: %v", name, err)
	}
	f, ok := goja.AssertFunction(v)
	check(ok, "%s has no process", name)
	return f
}

// call gives the messages of the outputs of a node (nil where it sends none), through JSON as the pipeline passes them on
func (r runtime) call(name string, f goja.Callable, topic string, payload map[string]any) []map[string]any {
	start := time.Now()
	v, err := f(goja.Undefined(), r.vm.ToValue(map[string]any{"topic": topic, "payload": payload}))
	if err != nil {
		fail("%s: %v", name, err)
	}
	if took := time.Since(start); took > 2*time.Second {
		fail("%s took %v: a function has 5 s, in a slower computer", name, took)
	} else {
		fmt.Printf("%s: %d ms\n", name, took.Milliseconds())
	}
	data, err := json.Marshal(v.Export())
	if err != nil {
		fail("%s: %v", name, err)
	}
	var out []map[string]any
	if json.Unmarshal(data, &out) != nil {
		var one map[string]any
		if json.Unmarshal(data, &one) != nil {
			fail("%s: %s", name, data)
		}
		out = []map[string]any{one}
	}
	return out
}

func payloadOf(msgs []map[string]any, k int) map[string]any {
	check(len(msgs) > k && msgs[k] != nil, "no message at the output %d", k+1)
	p, _ := msgs[k]["payload"].(map[string]any)
	return p
}

func get(p map[string]any, path ...string) any {
	var v any = p
	for _, k := range path {
		m, _ := v.(map[string]any)
		v = m[k]
	}
	return v
}

func num(p map[string]any, path ...string) float64 {
	x, ok := get(p, path...).(float64)
	check(ok && !math.IsNaN(x) && !math.IsInf(x, 0), "%v is not a number: %v", path, get(p, path...))
	return x
}

func near(what string, got, want, tolerance float64) {
	fmt.Printf("  %s: %.4g (expected %.4g)\n", what, got, want)
	check(math.Abs(got-want) <= tolerance, "%s: %v, not %v ± %v", what, got, want, tolerance)
}

func main() {
	if len(os.Args) != 3 {
		fail("go run . <nodes dir> <out dir>")
	}
	src, err := os.ReadFile(filepath.Join(os.Args[1], "common.js"))
	check(err == nil, "%v", err)
	out := os.Args[2]
	check(os.MkdirAll(out, 0o755) == nil, "%s", out)
	vm := goja.New()
	_ = vm.Set("REAL_FEM", fl.NewFem(node{}, nil))
	if _, err := vm.RunString(shared); err != nil {
		fail("%v", err)
	}
	r := runtime{vm, os.Args[1], string(src) + "\n"}

	// the definition: what the masses and stiffnesses of the report give, against the periods published for this platform
	v, err := vm.RunString("(function () {" + string(src) + "return { surge: PERIODS.surge, heave: PERIODS.heave, pitch: PERIODS.pitch, weight: BODY.m * G + 1.839e6, buoyancy: BUOYANCY }; })()")
	check(err == nil, "common.js: %v", err)
	d := v.Export().(map[string]any)
	f := func(k string) float64 { return vm.ToValue(d[k]).ToFloat() }
	near("period of surge (s)", f("surge"), 107, 2)
	near("period of heave (s)", f("heave"), 17.3, 0.5)
	near("period of pitch (s)", f("pitch"), 25.5, 1.5)
	near("weight and moorings over buoyancy", f("weight")/f("buoyancy"), 1, 0.001)

	motion, weather := r.load("motion.js"), r.load("weather.js")
	// before the first weather, a usual day
	p := payloadOf(r.call("motion", motion, "t", map[string]any{}), 0)
	near("the usual wind", num(p, "windSpeed"), 9, 4)
	// two messages of the clock bring the wind and the waves; the third asks nothing
	var o []map[string]any
	for i := 0; i < 3; i++ {
		o = r.call("weather", weather, "t", map[string]any{})
	}
	check(vm.Get("ASKED").ToObject(vm).Get("length").ToInteger() == 2, "Open-Meteo is asked more than it should")
	site, _ := get(payloadOf(o, 0), "site").(map[string]any)
	check(site["source"] == "Open-Meteo" && len(site["power"].([]any)) == 49, "the forecast: %v", site)
	fmt.Println(site["text"])
	near("the strongest wind", num(payloadOf(o, 1), "windMax"), 13.2, 0.4)

	o = r.call("motion", motion, "t", map[string]any{})
	p = payloadOf(o, 0)
	check(len(o) == 1 && p["eventTriggerTopicType"] == nil, "the live motion is for everybody")
	simulated := r.load("motion_simulated.js")
	o = r.call("motion of the simulator", simulated, "t", map[string]any{})
	check(payloadOf(o, 1)["reset"] == true && payloadOf(o, 0)["customAnimation"] == nil, "nobody simulates yet")
	for _, name := range []string{"Main_column", "Tower", "Column_1", "Column_2", "Column_3", "Braces", "Mooring", "Nacelle",
		"Gauge_1", "Gauge_2", "Gauge_3", "Gauge_4", "Motion_unit", "Anemometer"} {
		q, _ := get(p, "customAnimation", name, "quaternion").([]any)
		check(len(q) == 4, "%s has no quaternion", name)
		n := 0.0
		for _, x := range q {
			n += x.(float64) * x.(float64)
		}
		check(math.Abs(n-1) < 1e-3, "the quaternion of %s: %v", name, q)
	}
	data, _ := json.Marshal(p)
	fmt.Println("  a message of the motion:", len(data), "bytes")

	// the simulator: a wind from the north that pushes to the south (z of the scene), the nacelle to the north
	o = r.call("scenario", r.load("scenario.js"), "t", map[string]any{"$slide": "turbine", "windSpeed": 11.4, "windDirection": 0.0,
		"waveHeight": 0.0, "wavePeriod": 9.0, "waveDirection": 0.0})
	check(num(payloadOf(o, 0), "at") > 0, "the node Again and again gets nothing")
	check(vm.Get("KV").ToObject(vm).Get("owt_scenario") == nil, "a View tab does not write in the store of the twin")
	o = r.call("motion of the simulator", simulated, "t", map[string]any{})
	p = payloadOf(o, 0)
	check(p["eventTriggerTopicType"] == "sim2dtm" && len(o) == 2 && o[1] == nil, "the simulated motion")
	fmt.Println(get(p, "turbine", "simulated"))
	pos := get(p, "customAnimation", "Tower", "position").([]any)
	near("drift to the south at the rated wind (m)", pos[2].(float64), 11.1, 2)
	near("and to the east", pos[0].(float64), 0, 0.01)
	q := get(p, "customAnimation", "Tower", "quaternion").([]any)
	near("lean to the south (°)", 2*math.Asin(q[0].(float64))*180/math.Pi, 3.8, 0.8)
	// a sensor goes with the tower: at 84.5 m, its drift and what the lean takes it to the south
	unit := get(p, "customAnimation", "Motion_unit", "position").([]any)
	lean := 2 * math.Asin(q[0].(float64))
	near("the motion unit, to the south (m)", unit[2].(float64), pos[2].(float64)+84.5*math.Sin(lean)+2.2*math.Cos(lean), 0.02)
	near("and its height (m)", unit[1].(float64), pos[1].(float64)+84.5*math.Cos(lean)-2.2*math.Sin(lean), 0.02)
	nacelle := get(p, "customAnimation", "Nacelle", "quaternion").([]any)
	near("the nacelle turned half a turn", math.Abs(nacelle[1].(float64)), 1, 0.01)
	check(num(p, "Eps_1") > 0 && num(p, "Eps_3") < 0, "north in tension and south in compression: %v %v", p["Eps_1"], p["Eps_3"])

	// the devices
	o = r.call("virtual sensors", r.load("virtual_sensors.js"), "t", map[string]any{})
	check(len(o) == 4, "four devices")
	readings := r.load("readings.js")
	watched := map[string]any{}
	for i := range o {
		a := r.call("readings", readings, fmt.Sprintf("dev2pdb_%d", i+1), payloadOf(o, i))
		stored := payloadOf(a, 0)
		check(stored["virtual"] == nil && stored["series"] == nil && get(stored, "sql", "action") == "Insert", "what is stored: %v", stored)
		// each alarm has its output, and gets nothing from the devices that do not measure what it watches
		check(len(a) == 7, "%d outputs", len(a))
		for k, name := range []string{"lean", "acceleration", "windSpeed", "waveHeight", "towerStress"} {
			if a[k+1] != nil {
				watched[name] = num(payloadOf(a, k+1), name)
			}
		}
		if i == 3 {
			check(len(payloadOf(a, 6)["stress"].([]any)) == 20, "the stresses of the fatigue")
		}
	}
	fmt.Println("  watched:", watched)
	for _, k := range []string{"lean", "acceleration", "windSpeed", "waveHeight", "towerStress"} {
		num(watched, k)
	}
	check(vm.Get("KV").ToObject(vm).Get("owt_measured") == nil, "a virtual reading taken as a real one")
	r.call("readings", readings, "dev2pdb_1", map[string]any{"windSpeed": 20.0, "windDirection": 90.0})
	r.call("weather", weather, "t", map[string]any{})
	p = payloadOf(r.call("motion", motion, "t", map[string]any{}), 0)
	near("the wind of a real station moves the twin", num(p, "windSpeed"), 20, 6)

	o = r.call("fatigue", r.load("fatigue.js"), "t", map[string]any{"event": "summary", "since": "2026-12-28T00:00:00Z", "cyclesTotal": 100.0,
		"maxRange": 31.0, "lifeConsumedPercent": 0.00012, "histogram": dsp.RangeHistogram([]dsp.Cycle{{Range: 7, Count: 80.5}}, 5)})
	bins, _ := get(payloadOf(o, 0), "fatigue", "range").([]any)
	check(len(bins) > 0 && bins[len(bins)-1] == 7.5, "the bins of the fatigue: %v", bins)

	p = payloadOf(r.call("seakeeping", r.load("seakeeping.js"), "t", map[string]any{"$slide": "motions", "windSpeed": 11.4,
		"waveHeight": 4.0, "wavePeriod": 11.0}), 0)
	fmt.Println(get(p, "motions", "text"))
	data, _ = json.MarshalIndent(p, "", " ")
	_ = os.WriteFile(filepath.Join(out, "motions.json"), data, 0o644)

	// the structure, with the values its simulator opens with
	p = payloadOf(r.call("structure", r.load("structure.js"), "t", map[string]any{"$slide": "structure", "windSpeed": 11.4, "direction": 0.0,
		"waveHeight": 4.0, "wavePeriod": 11.0, "calculate": 1}), 0)
	fmt.Println(get(p, "structure", "text"))
	check(num(p, "structure", "unbalanced") < 2000, "the loads are not balanced: %v N at the support", get(p, "structure", "unbalanced"))
	check(num(p, "structure", "f1") > 0.3 && num(p, "structure", "f1") < 0.6, "the first frequency of the tower: %v", get(p, "structure", "f1"))
	data, _ = json.MarshalIndent(p, "", " ")
	_ = os.WriteFile(filepath.Join(out, "structure.json"), data, 0o644)
	saved, _ := vm.Get("SAVED").Export().(map[string]any)
	check(saved != nil, "the structure was not saved in its slide")
	export, _ := saved["export"].(map[string]any)
	glb, err := base64.StdEncoding.DecodeString(fmt.Sprint(export["glb"]))
	check(err == nil, "glb: %v", err)
	results, err := json.Marshal(export["results"])
	check(err == nil, "results: %v", err)
	_ = os.WriteFile(filepath.Join(out, "model.glb"), glb, 0o644)
	_ = os.WriteFile(filepath.Join(out, "results.json"), results, 0o644)

	// the warnings of AEMET, as its Weather node sends them: one in force where the turbine is, one of another island and one
	// expired, which are sent again every minute with the forecast
	warning := func(event, level string, n int, hours float64, here bool) (map[string]any, map[string]any) {
		onset, expires := time.Now().UTC().Format("2006-01-02T15:04:05-00:00"), time.Now().UTC().Add(time.Duration(hours*float64(time.Hour))).Format("2006-01-02T15:04:05-00:00")
		w := map[string]any{"event": event, "level": level, "levelNumber": n, "onset": onset, "expires": expires, "area": "An area", "atCenter": here}
		return w, map[string]any{"type": "Feature", "geometry": map[string]any{"type": "Polygon", "coordinates": []any{}},
			"properties": map[string]any{"event": event, "level": level, "levelNumber": n, "expires": expires, "color": "#f5c400"}}
	}
	w1, f1 := warning("Aviso de fenómenos costeros de nivel naranja", "orange", 2, 10, true)
	w2, f2 := warning("Aviso de vientos de nivel amarillo", "yellow", 1, 10, false)
	w3, f3 := warning("Aviso de lluvias de nivel amarillo", "yellow", 1, -1, true)
	line := func() string {
		return fmt.Sprint(get(payloadOf(r.call("weather", weather, "t", map[string]any{}), 0), "site", "text"))
	}
	check(strings.Contains(line(), "needs the key of AEMET"), "without AEMET: %s", line())
	aemet := r.load("warnings.js")
	features := func(p map[string]any) []any { list, _ := get(p, "site", "warnings", "features").([]any); return list }
	list := features(payloadOf(r.call("warnings", aemet, "t", map[string]any{"source": "aemet:warnings", "warnings": []any{w1, w2, w3},
		"geojson": map[string]any{"type": "FeatureCollection", "features": []any{f1, f2, f3}}}), 0))
	check(len(list) == 2 && get(list[1].(map[string]any), "properties", "label") == "Rough sea, orange", "the warnings of the map: %v", list)
	check(len(features(payloadOf(r.call("weather", weather, "t", map[string]any{}), 0))) == 2, "the warnings are not sent again")
	fmt.Println(line())
	check(strings.Contains(line(), "🟠 **Rough sea**") && strings.Contains(line(), "(1 in other areas") && !strings.Contains(line(), "Rain"), "the line of the warnings: %s", line())
	// AEMET takes them away: they leave the map
	list = features(payloadOf(r.call("warnings", aemet, "t", map[string]any{"source": "aemet:warnings", "warnings": []any{},
		"geojson": map[string]any{"type": "FeatureCollection", "features": []any{}}}), 0))
	check(list != nil && len(list) == 0 && strings.Contains(line(), "none here"), "no warnings: %v %s", list, line())

	// without the internet the twin goes on
	_, _ = vm.RunString("ONLINE = false; KV = {};")
	for i := 0; i < 2; i++ {
		o = r.call("weather offline", weather, "t", map[string]any{})
	}
	check(get(payloadOf(o, 0), "site", "source") != "Open-Meteo", "offline")
	fmt.Println("everything is right")
}
