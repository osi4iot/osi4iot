package nodes

import (
	"bufio"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"strings"
	"sync"
	"testing"

	"pipelines/llmagent"
	"pipelines/logger"
)

// fakeBlender speaks the supervisor's protocol: one turn at a time, its scene a string
type fakeBlender struct {
	t        *testing.T
	ln       net.Listener
	mu       sync.Mutex
	busy     bool // another pipelines holds it
	token    string
	scene    string
	link     map[string]any // the slide the scene is linked to (aiAgentBlenderLink.go), kept in the .blend
	upload   string         // the file sent in pieces
	executed []string
}

func newFakeBlender(t *testing.T) *fakeBlender {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	f := &fakeBlender{t: t, ln: ln}
	t.Cleanup(func() { ln.Close() })
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go f.serve(c)
		}
	}()
	return f
}

func (f *fakeBlender) addr() string { return f.ln.Addr().String() }

func (f *fakeBlender) serve(c net.Conn) {
	defer c.Close()
	raw, err := readBlenderMessage(bufio.NewReader(c), 1<<20)
	if err != nil {
		return
	}
	var req map[string]any
	_ = json.Unmarshal(raw, &req)
	f.mu.Lock()
	defer f.mu.Unlock()
	var out map[string]any
	switch req["type"] {
	case "begin":
		if f.busy || f.token != "" {
			out = map[string]any{"status": "busy"}
			break
		}
		blend, _ := base64.StdEncoding.DecodeString(req["blend"].(string))
		scene, link, _ := strings.Cut(string(blend), "\x00")
		f.token, f.scene, f.link = "tok", scene, nil
		if link != "" {
			_ = json.Unmarshal([]byte(link), &f.link)
		}
		out = map[string]any{"status": "ok", "token": "tok"}
	case "execute":
		if req["token"] != f.token || f.token == "" {
			out = map[string]any{"status": "error", "message": "no turn"}
			break
		}
		code := req["code"].(string)
		f.executed = append(f.executed, code)
		if strings.Contains(code, "BLENDER_WORKBENCH") {
			res := map[string]any{"objects": float64(len(f.scene))}
			if f.scene != "" {
				res["jpeg"] = base64.StdEncoding.EncodeToString([]byte("JPEG" + f.scene))
				res["check"] = map[string]any{"floating": []any{}}
			}
			out = map[string]any{"status": "ok", "result": res}
			break
		}
		if strings.Contains(code, "osi4iot_link_set") {
			// text.write("<the link as JSON, as a Python string>")
			_, lit, _ := strings.Cut(code, "text.write(")
			lit, _, _ = strings.Cut(lit, ")\n")
			var s string
			_ = json.Unmarshal([]byte(lit), &s)
			f.link = nil
			_ = json.Unmarshal([]byte(s), &f.link)
			out = map[string]any{"status": "ok", "result": map[string]any{}}
			break
		}
		if strings.Contains(code, "osi4iot_clear") {
			if f.scene != "" && f.link == nil && strings.Contains(code, "not False") {
				out = map[string]any{"status": "ok", "result": map[string]any{"refused": float64(len(f.scene))}}
				break
			}
			f.scene, f.link = "", nil
			out = map[string]any{"status": "ok", "result": map[string]any{"cleared": true}}
			break
		}
		if strings.Contains(code, "osi4iot_chunk") {
			_, lit, _ := strings.Cut(code, "base64.b64decode(")
			lit, _, _ = strings.Cut(lit, ")")
			var b64 string
			_ = json.Unmarshal([]byte(lit), &b64)
			data, _ := base64.StdEncoding.DecodeString(b64)
			if strings.Contains(code, `"wb"`) {
				f.upload = ""
			}
			f.upload += string(data)
			out = map[string]any{"status": "ok", "result": map[string]any{}}
			break
		}
		if strings.Contains(code, "osi4iot_import") {
			f.scene = f.upload
			out = map[string]any{"status": "ok", "result": map[string]any{"objects": float64(1), "names": []any{f.scene}}}
			break
		}
		if code == "wipe" {
			f.scene = ""
			out = map[string]any{"status": "ok", "result": map[string]any{}}
			break
		}
		if strings.Contains(code, "export_scene.gltf") {
			res := map[string]any{"objects": float64(len(f.scene)), "link": f.link}
			onlyLinked := strings.Contains(code, "not True")
			if f.scene != "" && (f.link != nil || !onlyLinked) {
				res["glb"] = base64.StdEncoding.EncodeToString([]byte("glTF" + f.scene))
			}
			out = map[string]any{"status": "ok", "result": res}
			break
		}
		f.scene += code + ";"
		out = map[string]any{"status": "ok", "result": map[string]any{"scene": f.scene}}
	case "end":
		blend := f.scene
		if f.link != nil {
			link, _ := json.Marshal(f.link)
			blend += "\x00" + string(link)
		}
		out = map[string]any{"status": "ok", "blend": base64.StdEncoding.EncodeToString([]byte(blend))}
		f.token = ""
	default:
		out = map[string]any{"status": "ok"}
	}
	b, _ := json.Marshal(out)
	_, _ = c.Write(append(b, 0))
}

// call is what blender-mcp does: one connection per call, to BLENDER_MCP_HOST/PORT
func call(t *testing.T, b *blenderTurns, code string) map[string]any {
	t.Helper()
	var out map[string]any
	if err := blenderRequest(context.Background(), b.ln.Addr().String(),
		map[string]any{"type": "execute", "code": code, "strict_json": true}, &out); err != nil {
		t.Fatal(err)
	}
	return out
}

type memScenes struct {
	mu sync.Mutex
	m  map[string][]byte
}

func (s *memScenes) scenes() blenderScenes {
	return blenderScenes{
		load: func(_ context.Context, user string) ([]byte, error) {
			s.mu.Lock()
			defer s.mu.Unlock()
			return s.m[user], nil
		},
		save: func(_ context.Context, user string, blend []byte) error {
			s.mu.Lock()
			defer s.mu.Unlock()
			s.m[user] = blend
			return nil
		},
	}
}

func TestBlenderTurns(t *testing.T) {
	busy, free := newFakeBlender(t), newFakeBlender(t)
	busy.busy = true
	store := &memScenes{m: map[string][]byte{}}
	b, err := newBlenderTurns(func(context.Context) []string { return []string{busy.addr(), free.addr()} }, store.scenes(), logger.NewLogger())
	if err != nil {
		t.Fatal(err)
	}
	defer b.close()
	if env := strings.Join(b.env(), " "); !strings.Contains(env, "BLENDER_MCP_HOST=127.0.0.1") {
		t.Fatal(env)
	}

	// outside a turn: refused, nothing opened
	if out := call(t, b, "a"); out["status"] != "error" || !strings.Contains(out["message"].(string), "only available while answering") {
		t.Errorf("outside a turn: %v", out)
	}

	// Ana's turn: the free replica, a new scene, the calls with the turn's token
	end := b.turn(context.Background(), llmagent.Prompt{UserName: "ana"})
	if out := call(t, b, "cube"); out["status"] != "ok" {
		t.Fatalf("in the turn: %v", out)
	}
	call(t, b, "sphere")
	end()
	if got := string(store.m["ana"]); got != "cube;sphere;" {
		t.Errorf("ana's scene stored: %q", got)
	}
	if call(t, b, "late")["status"] != "error" {
		t.Error("a call after the turn reached Blender")
	}

	// Luis's turn: his own (empty) scene
	end = b.turn(context.Background(), llmagent.Prompt{UserName: "luis"})
	if s := call(t, b, "cone")["result"].(map[string]any)["scene"]; s != "cone;" {
		t.Errorf("luis sees %q", s)
	}
	end()

	// Ana again: her scene, as she left it
	end = b.turn(context.Background(), llmagent.Prompt{UserName: "ana"})
	if s := call(t, b, "torus")["result"].(map[string]any)["scene"]; s != "cube;sphere;torus;" {
		t.Errorf("ana sees %q", s)
	}
	end()

	// a turn without calls to Blender opens nothing and stores nothing
	end = b.turn(context.Background(), llmagent.Prompt{UserName: "eva"})
	end()
	if _, ok := store.m["eva"]; ok || len(busy.executed) != 0 {
		t.Errorf("eva %v, busy replica ran %v", store.m["eva"], busy.executed)
	}
}

// every replica busy: the turn waits, and gives up when the prompt ends
func TestBlenderTurnsAllBusy(t *testing.T) {
	busy := newFakeBlender(t)
	busy.busy = true
	store := &memScenes{m: map[string][]byte{}}
	b, err := newBlenderTurns(func(context.Context) []string { return []string{busy.addr()} }, store.scenes(), logger.NewLogger())
	if err != nil {
		t.Fatal(err)
	}
	defer b.close()
	ctx, cancel := context.WithCancel(context.Background())
	end := b.turn(ctx, llmagent.Prompt{UserName: "ana"})
	done := make(chan map[string]any)
	go func() { done <- call(t, b, "cube") }()
	cancel()
	if out := <-done; out["status"] != "error" {
		t.Errorf("%v", out)
	}
	end()
}

// Against a Blender service (images/blender) on BLENDER_E2E_ADDR, e.g. 127.0.0.1:19876:
// docker run --rm --read-only --tmpfs /tmp:exec,mode=1777 -p 127.0.0.1:19876:9876 <image>
func TestBlenderTurnsWithTheService(t *testing.T) {
	addr := os.Getenv("BLENDER_E2E_ADDR")
	if addr == "" {
		t.Skip("BLENDER_E2E_ADDR not set")
	}
	store := &memScenes{m: map[string][]byte{}}
	b, err := newBlenderTurns(func(context.Context) []string { return []string{addr} }, store.scenes(), logger.NewLogger())
	if err != nil {
		t.Fatal(err)
	}
	defer b.close()
	objects := "import bpy\nresult = {'objects': sorted(o.name for o in bpy.data.objects)}"
	names := func(out map[string]any) string {
		res, _ := out["result"].(map[string]any)
		obj, _ := json.Marshal(res["objects"])
		return string(obj)
	}

	end := b.turn(context.Background(), llmagent.Prompt{UserName: "ana"})
	if out := call(t, b, "import bpy\nbpy.ops.mesh.primitive_monkey_add()\nbpy.context.active_object.name = 'Mono'\nresult = {}"); out["status"] != "ok" {
		t.Fatal(out)
	}
	end()
	if len(store.m["ana"]) < 1000 {
		t.Fatalf("ana's .blend: %d bytes", len(store.m["ana"]))
	}

	end = b.turn(context.Background(), llmagent.Prompt{UserName: "luis"})
	if got := names(call(t, b, objects)); got != "[]" {
		t.Errorf("luis sees %s", got)
	}
	end()

	end = b.turn(context.Background(), llmagent.Prompt{UserName: "ana"})
	if got := names(call(t, b, objects)); got != `["Mono"]` {
		t.Errorf("ana sees %s", got)
	}
	// the preview: a picture, and the scene as it was (its camera, ground and world removed)
	call(t, b, "import bpy\nbpy.ops.mesh.primitive_cube_add(location=(0, 0, 4))\nbpy.context.active_object.name = 'Caja'\nresult = {}")
	code := strings.Replace(blenderPreviewCode, "__VIEW__", `"iso"`, 1)
	var pic map[string]any
	if err := blenderRequest(context.Background(), b.ln.Addr().String(), map[string]any{"type": "execute", "code": code, "strict_json": true}, &pic); err != nil {
		t.Fatal(err)
	}
	res, _ := pic["result"].(map[string]any)
	jpeg, _ := base64.StdEncoding.DecodeString(fmt.Sprint(res["jpeg"]))
	check, _ := json.Marshal(res["check"])
	if len(jpeg) < 5000 || len(jpeg) > maxAnswerChartBytes || jpeg[0] != 0xff || !strings.Contains(string(check), `"floating":["Caja"]`) {
		t.Errorf("preview: %d bytes, check %s (%v)", len(jpeg), check, pic["message"])
	}
	if got := names(call(t, b, objects)); got != `["Caja","Mono"]` {
		t.Errorf("after the preview: %s", got)
	}
	end()
}
