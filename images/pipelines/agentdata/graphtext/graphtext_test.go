package graphtext

import (
	"encoding/json"
	"strings"
	"testing"
)

// a taxi company with taxis in folders, a device, a topic and a sensor, and a control room
const sample = `{"groupId": "7","nodes":[
 {"nodeUid":"nd_company","kind":"asset","name":"Taxi company","props":{},"parentUid":null,"position":0,"assetId": "1","assetUid":"a_company","digitalTwinIds":["3"],"longitude":-0.37,"latitude":39.47},
 {"nodeUid":"nd_north","kind":"folder","name":"North","props":{"color":"#2b8a3e"},"parentUid":"nd_company","position":0},
 {"nodeUid":"nd_t1","kind":"asset","name":"Taxi 0123","props":{},"parentUid":"nd_north","position":0,"assetId": "2","assetUid":"a_t1","isSubasset":true,"longitude":-0.38,"latitude":39.48},
 {"nodeUid":"nd_t2","kind":"asset","name":"Taxi 0789","props":{},"parentUid":"nd_company","position":1,"assetId": "3","assetUid":"a_t2","isSubasset":true},
 {"nodeUid":"nd_dev","kind":"device","name":"GPS 0123","props":{},"parentUid":"nd_t1","position":0,"deviceUid":"dv0123"},
 {"nodeUid":"nd_topic","kind":"topic","name":"gps","props":{},"parentUid":"nd_dev","position":0,"topicUid":"tp1","topicType":"dev2pdb_wt","topicRef":"dev2pdb_1"},
 {"nodeUid":"nd_sensor","kind":"sensor","name":"Position","props":{},"parentUid":"nd_topic","position":0,"sensorUid":"sn1","sensorRef":"sensor_1","sensorType":"Mobile geolocation"},
 {"nodeUid":"nd_room","kind":"asset","name":"Control room","props":{},"parentUid":null,"position":1,"assetId": "9","assetUid":"a_room","context":"group"}
],"edges":[{"parentUid":"nd_t1","childUid":"nd_sensor","relation":"measures","position":0}]}`

func graph(t *testing.T) *Graph {
	t.Helper()
	var g Graph
	if err := json.Unmarshal([]byte(sample), &g); err != nil {
		t.Fatal(err)
	}
	return &g
}

func TestPathsAndUids(t *testing.T) {
	g := graph(t)
	p := Paths(g)
	if strings.Join(p["a_t1"], "/") != "Taxi company/North" || len(p["a_company"]) != 0 || strings.Join(p["a_t2"], "/") != "Taxi company" {
		t.Fatalf("paths: %v", p)
	}
	if AssetUidOf(g, "2") != "a_t1" || AssetUidOf(g, "99") != "" {
		t.Fatal("AssetUidOf")
	}
}

func TestOverview(t *testing.T) {
	g := graph(t)
	o := Overview(g, "a_company", 2000)
	for _, want := range []string{
		"4 assets (2 of them subassets)", "1 folders, 1 devices, 1 topics, 1 sensors",
		`- asset "Taxi company" [uid a_company] (this digital twin's asset)`,
		`  - folder "North"`, `    - subasset "Taxi 0123" [uid a_t1]: 1 devices, 1 sensors`, `control room "Control room"`,
	} {
		if !strings.Contains(o, want) {
			t.Errorf("overview lacks %q:\n%s", want, o)
		}
	}
	if strings.Contains(o, "GPS 0123") {
		t.Errorf("devices are only counted:\n%s", o)
	}
	short := Overview(g, "", 150)
	if !strings.Contains(short, "more folders and assets") || len(short) > 200 {
		t.Errorf("short overview:\n%s", short)
	}
	if s := PromptSection(g, "a_company"); !strings.HasPrefix(s, "## The asset graph") {
		t.Errorf("prompt section: %s", s)
	}
	if PromptSection(&Graph{Nodes: []Node{{NodeUid: "x", Kind: "asset", Name: "Alone"}}}, "") != "" {
		t.Error("a graph of one asset needs no section")
	}
}

func TestFindListDescribe(t *testing.T) {
	g := graph(t)
	if n, err := Find(g, "a_t1"); err != nil || n.NodeUid != "nd_t1" {
		t.Fatalf("by asset uid: %v %v", n, err)
	}
	if n, err := Find(g, "taxi 0789"); err != nil || n.NodeUid != "nd_t2" {
		t.Fatalf("by name: %v %v", n, err)
	}
	if _, err := Find(g, "nobody"); err == nil {
		t.Fatal("unknown node")
	}
	company, _ := Find(g, "nd_company")
	l := List(g, "asset", company, nil, "", 10)
	if !strings.Contains(l, `subasset "Taxi 0123" [uid a_t1] [node nd_t1], in Taxi company / North`) || strings.Contains(l, "Control room") {
		t.Errorf("list:\n%s", l)
	}
	if l := List(g, "sensor", nil, nil, "pos", 10); !strings.Contains(l, "Position") {
		t.Errorf("sensors:\n%s", l)
	}
	if l := List(g, "", nil, nil, "", 2); !strings.Contains(l, "and 6 more") {
		t.Errorf("limit:\n%s", l)
	}
	t1, _ := Find(g, "nd_t1")
	d := Describe(g, t1, "a_company")
	for _, want := range []string{"In: Taxi company / North", "A subasset", "Base (fixed position): latitude 39.480000", `Measured by the sensor "Position"`, `Holds 1:`} {
		if !strings.Contains(d, want) {
			t.Errorf("describe lacks %q:\n%s", want, d)
		}
	}
	s, _ := Find(g, "nd_sensor")
	if d := Describe(g, s, ""); !strings.Contains(d, `Measures the subasset "Taxi 0123"`) {
		t.Errorf("sensor:\n%s", d)
	}
}

func TestDevicesTopicsSensors(t *testing.T) {
	g := graph(t)
	topic, _ := Find(g, "nd_topic")
	d := Describe(g, topic, "")
	for _, want := range []string{`topic "gps" (dev2pdb_wt)`, "In: Taxi company / North / Taxi 0123 / GPS 0123", "Reference in its asset: dev2pdb_1", "Topic uid: tp1", `sensor "Position" [sensor_1], type Mobile geolocation`} {
		if !strings.Contains(d, want) {
			t.Errorf("topic lacks %q:\n%s", want, d)
		}
	}
	dev, _ := Find(g, "dv0123")
	if d := Describe(g, dev, ""); !strings.Contains(d, "connects as dev_dv0123") || !strings.Contains(d, "Without password yet") {
		t.Errorf("device:\n%s", d)
	}
	sensor, _ := Find(g, "sn1")
	if d := Describe(g, sensor, ""); !strings.Contains(d, "Sensor uid: sn1") || !strings.Contains(d, `Measures the subasset "Taxi 0123"`) {
		t.Errorf("sensor:\n%s", d)
	}
}

// a course in folders of the group: its topics are conceptual root assets, each with its digital twin
const course = `{"groupId": "8","nodes":[
 {"nodeUid":"nd_course","kind":"folder","name":"Structures II","props":{},"parentUid":null,"position":0},
 {"nodeUid":"nd_block","kind":"folder","name":"Dynamics","props":{},"parentUid":"nd_course","position":0},
 {"nodeUid":"nd_topic1","kind":"asset","name":"Modal analysis","props":{},"parentUid":"nd_block","position":0,"assetId": "11","assetUid":"a_modal","nature":"conceptual","context":"asset","digitalTwinIds":["5"],"longitude":0,"latitude":0},
 {"nodeUid":"nd_case","kind":"asset","name":"Footbridge case","props":{},"parentUid":"nd_topic1","position":0,"assetId": "12","assetUid":"a_case","nature":"conceptual","isSubasset":true},
 {"nodeUid":"nd_room","kind":"asset","name":"Course room","props":{},"parentUid":"nd_course","position":1,"assetId": "13","assetUid":"a_room","context":"group"}
],"edges":[]}`

func TestConceptualAssetsInGroupFolders(t *testing.T) {
	var g Graph
	if err := json.Unmarshal([]byte(course), &g); err != nil {
		t.Fatal(err)
	}
	p := Paths(&g)
	if strings.Join(p["a_modal"], "/") != "Structures II/Dynamics" || strings.Join(p["a_case"], "/") != "Structures II/Dynamics/Modal analysis" {
		t.Fatalf("paths: %v", p)
	}
	o := Overview(&g, "a_modal", 2000)
	for _, want := range []string{
		"3 assets (1 of them subassets, 2 conceptual), 2 folders",
		`- folder "Structures II"`, `    - conceptual asset "Modal analysis" [uid a_modal] (this digital twin's asset)`,
		`      - conceptual subasset "Footbridge case"`, `  - control room "Course room"`,
	} {
		if !strings.Contains(o, want) {
			t.Errorf("overview lacks %q:\n%s", want, o)
		}
	}
	d := Describe(&g, &g.Nodes[2], "")
	if !strings.Contains(d, "In: Structures II / Dynamics") || !strings.Contains(d, "without position") || strings.Contains(d, "latitude") {
		t.Errorf("describe:\n%s", d)
	}
}
