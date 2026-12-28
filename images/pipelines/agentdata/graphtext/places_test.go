package graphtext

import (
	"encoding/json"
	"strings"
	"testing"
)

const samplePlaces = `{"floors":[
 {"floorId": "10","siteId": "1","site":"Building C","siteKind":"building","floorNumber":0,"name":"Ground floor","whole":false,"spaces":[{"id": "100","name":"Sala 2.14"},{"id": "101","name":"Almacén"}]},
 {"floorId": "11","siteId": "1","site":"Building C","siteKind":"building","floorNumber":1,"name":"","whole":true,"spaces":[{"id": "110","name":"Almacén"},{"id": "111","name":"Lab"}]},
 {"floorId": "20","siteId": "2","site":"Riverside field","siteKind":"land","floorNumber":0,"name":"","whole":true,"spaces":[{"id": "200","name":"Plot 3"}]}
],"assets":[{"assetId": "1","floorId": "11","spaceId":null},{"assetId": "2","floorId": "10","spaceId": "100"}]}`

func withPlaces(t *testing.T) *Graph {
	t.Helper()
	g := graph(t)
	if err := json.Unmarshal([]byte(samplePlaces), &g.Places); err != nil {
		t.Fatal(err)
	}
	for i := range g.Nodes {
		if g.Nodes[i].NodeUid == "nd_t1" {
			g.Nodes[i].GeolocationMode = "dynamic"
		}
	}
	return g
}

func has(t *testing.T, text string, wants ...string) {
	t.Helper()
	for _, w := range wants {
		if !strings.Contains(text, w) {
			t.Errorf("lacks %q:\n%s", w, text)
		}
	}
}

func TestFindPlace(t *testing.T) {
	g := withPlaces(t)
	for ref, want := range map[string]string{
		"2.14":                         "Building C / Floor 0 · Ground floor / Sala 2.14",
		"sala 2.14":                    "Building C / Floor 0 · Ground floor / Sala 2.14",
		"building c":                   "Building C",
		"Floor 1":                      "Building C / Floor 1",
		"ground floor":                 "Building C / Floor 0 · Ground floor",
		"Floor 1/almacen":              "Building C / Floor 1 / Almacén",
		"Building C/ground / ALMACÉN":  "Building C / Floor 0 · Ground floor / Almacén",
		"Building C/Lab":               "Building C / Floor 1 / Lab",
		"Riverside field/Plot 3":       "Riverside field / Plot 3",
		"Building C / Floor 0/Almacén": "Building C / Floor 0 · Ground floor / Almacén",
	} {
		p, err := FindPlace(g, ref)
		if err != nil || p.String() != want {
			t.Errorf("%q: %v %v", ref, p, err)
		}
	}
	if _, err := FindPlace(g, "almacen"); err == nil || !strings.Contains(err.Error(), "Floor 1 / Almacén") {
		t.Errorf("two places with the name: %v", err)
	}
	for _, ref := range []string{"", "Kitchen", "Riverside field/Lab", "/"} {
		if p, err := FindPlace(g, ref); err == nil {
			t.Errorf("%q found %v", ref, p)
		}
	}
	if _, err := FindPlace(graph(t), "Lab"); err == nil {
		t.Error("a graph without places")
	}
}

func TestListPlaces(t *testing.T) {
	g := withPlaces(t)
	all := ListPlaces(g, nil, 100)
	has(t, all, "Building Building C / Floor 0 · Ground floor (only some", `assets in "Sala 2.14": 1`, "it moves", "spaces without assets: Almacén",
		"assets out of its spaces: 1", "Land Riverside field (all of it)", "Without a floor: 1", `subasset "Taxi 0789"`, "3 assets in all")
	if strings.Contains(all, "Control room") {
		t.Errorf("a control room is in no place:\n%s", all)
	}
	room, _ := FindPlace(g, "2.14")
	one := ListPlaces(g, room, 100)
	has(t, one, `subasset "Taxi 0123"`, "1 assets in all")
	if strings.Contains(one, "Floor 1") || strings.Contains(one, "Almacén") || strings.Contains(one, "Without a floor") {
		t.Errorf("only the room:\n%s", one)
	}
	empty, _ := FindPlace(g, "Lab")
	has(t, ListPlaces(g, empty, 100), `assets in "Lab": 0`)
	has(t, ListPlaces(g, nil, 1), "and 1 more")
	has(t, ListPlaces(graph(t), nil, 10), "no sites")
}

func TestPlacesInTheOtherTools(t *testing.T) {
	g := withPlaces(t)
	room, _ := FindPlace(g, "2.14")
	l := List(g, "sensor", nil, room, "", 10)
	has(t, l, `sensor "Position"`)
	floor, _ := FindPlace(g, "Floor 1")
	if l := List(g, "", nil, floor, "", 10); !strings.Contains(l, "Taxi company") || strings.Contains(l, "Taxi 0123\"") {
		t.Errorf("a subasset has its own place:\n%s", l)
	}
	t1, _ := Find(g, "nd_t1")
	has(t, Describe(g, t1, ""), "Place: Building C / Floor 0 · Ground floor / Sala 2.14 (it moves")
	company, _ := Find(g, "nd_company")
	has(t, Describe(g, company, ""), "Place: Building C / Floor 1\n")
	has(t, PromptSection(g, "a_company"), "Its places: Building C, Riverside field; 3 floors, 5 named spaces")
	if strings.Contains(PromptSection(graph(t), "a_company"), "Its places") {
		t.Error("without places nothing is said of them")
	}
}
