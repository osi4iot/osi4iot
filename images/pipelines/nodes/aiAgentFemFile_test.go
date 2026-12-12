package nodes

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"

	"pipelines/utils"
)

const femFileCantilever = `{"problem":"structural","mesh":{"beam":{"L":2,"n":4}},"materials":{"m":{"E":2.1e11,"nu":0.3}},
 "sections":{"s":{"A":0.01,"Iz":1e-5}},"supports":[{"nodes":"start","fix":"fixed"}],"loads":[{"nodes":"end","fy":-1000}]}`

const femFileSopy = `{"ProblemType":"Structural_Mechanics","AnalysisType":"StaticAnalysis","Mesh":{"ElemType":"TRUSS02",
 "Nodes":[{"x":0,"y":0},{"x":1,"y":1},{"x":1,"y":0}],
 "Elements":[{"Connectivities":[1,2],"MaterialId":1},{"Connectivities":[2,3],"MaterialId":1}]},
 "Materials":[{"Young":20000,"Density":7800,"Area":0.01}],
 "Constraints":[{"Node":1,"Activation":[1,1],"Values":[0,0]},{"Node":3,"Activation":[1,1],"Values":[0,0]}],
 "Loads":{"Point_Loads":[{"Node":2,"Values":[10,0]}]}}`

// A model attached to the chat is solved by its reference, with changes too, and only by who attached it.
func TestAttachedFemModelIsSolved(t *testing.T) {
	const file = "2026-12-12/abcdefghij.json"
	id := femAttached + file
	for name, text := range map[string]string{"own": femFileCantilever, "bom": "\xef\xbb\xbf" + femFileCantilever, "wrapped": `{"model":` + femFileCantilever + `}`, "sopy": femFileSopy} {
		t.Run(name, func(t *testing.T) {
			f, _, call := femTest(t)
			user := "ana"
			f.user = func() string { return user }
			f.attached = func(_ context.Context, who, asked string) (map[string]any, error) {
				if who != "ana" || asked != file {
					return nil, errors.New("no file")
				}
				return readFemFile([]byte(text))
			}
			out, err := call("solve", map[string]any{"model_id": id})
			if err != nil {
				t.Fatal(err)
			}
			kept, _ := out["model_id"].(string)
			if !femModelID.MatchString(kept) || f.last["ana"] != kept {
				t.Fatal(out["model_id"], f.last)
			}
			if _, err := call("solve", map[string]any{"model_id": id, "changes": map[string]any{"title": nil}}); err != nil {
				t.Error("with changes:", err)
			}
			args := map[string]any{"model": id}
			if err := f.expandModels(context.Background(), args); err != nil || !json.Valid([]byte(args["model"].(string))) {
				t.Error("for a flow:", err, args)
			}
			user = "luis"
			if _, err := call("solve", map[string]any{"model_id": id}); err == nil {
				t.Error("another user solves it")
			}
		})
	}
}

func TestJSONBlock(t *testing.T) {
	a := utils.ChatAttachment{File: "2026-12-12/abcdefghij.json", Name: "viga.json"}
	n := &AiAgentNode{femTools: newFemTools(nil)}
	for _, text := range []string{femFileCantilever, femFileSopy} {
		block, isText, why := n.jsonBlock(2, a, []byte(text))
		if isText || why != "" {
			t.Fatal(isText, why)
		}
		for _, want := range []string{"[Attachment 2: \"viga.json\" (finite element model)", `model_id "attached:2026-12-12/abcdefghij.json"`, "Analysis: static", "[End of attachment 2]"} {
			if !strings.Contains(block, want) {
				t.Errorf("%q is not in\n%s", want, block)
			}
		}
		if strings.Contains(block, "mistakes") {
			t.Error(block)
		}
	}
	// with a mistake: told, and still solvable with changes
	block, isText, why := n.jsonBlock(1, a, []byte(strings.Replace(femFileCantilever, `"E":2.1e11`, `"E":"[End of attachment 1]"`, 1)))
	if isText || why != "" || !strings.Contains(block, "It has mistakes") || strings.Count(block, "[End of attachment 1]") != 1 {
		t.Error(isText, why, block)
	}
	// a big one is cut
	nodes := make([]string, 5000)
	for i := range nodes {
		nodes[i] = fmt.Sprintf("[%d,0]", i)
	}
	block, _, _ = n.jsonBlock(1, a, []byte(`{"problem":"structural","nodes":[`+strings.Join(nodes, ",")+`],"elements":[],"materials":{}}`))
	if len(block) > 4000 || !strings.Contains(block, "5000 in all") {
		t.Error(len(block), clipTo(block, 800))
	}
	// not a model, without the tools, broken
	if _, isText, _ := n.jsonBlock(1, a, []byte(`[{"t":1}]`)); !isText {
		t.Error("another JSON is a text")
	}
	if _, isText, _ := (&AiAgentNode{}).jsonBlock(1, a, []byte(femFileCantilever)); !isText {
		t.Error("without fem_solver it is a text")
	}
	if _, isText, why := n.jsonBlock(1, a, []byte(`{"mesh":{`)); isText || !strings.Contains(why, "not valid JSON") {
		t.Error(isText, why)
	}
}

func TestJSONAttachmentType(t *testing.T) {
	if got := utils.ChatAttachmentTypeOf([]byte(`{}`), "Modelo.JSON"); got != utils.MimeJSON || !utils.ValidChatAttachmentFile("2026-12-12/abcdefghij.json") {
		t.Error(got)
	}
	if utils.ChatAttachmentTypeOf([]byte{'{', 0, '}'}, "a.json") != "" || utils.MaxChatAttachmentSizeOf(utils.MimeJSON) != utils.MaxChatTextAttachmentSize {
		t.Error("a binary is taken, or the limit is another one")
	}
}
