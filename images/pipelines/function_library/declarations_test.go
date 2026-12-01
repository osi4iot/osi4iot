package function_library

import (
	"net/http"
	"os"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/dop251/goja"

	"pipelines/common"
)

const declarations = "../../frontend/app/src/components/PlatformAssistant/DigitalTwin3DViewer/Pipeline/editor/worker/osi4iot.d.ts"

type libraryManager struct{ common.Manager }

func (libraryManager) GetFunctionHttpClient() *http.Client { return http.DefaultClient }
func (libraryManager) GetFunctionsTimeout() int            { return 5000 }

// membersOf lists what an interface of the declarations has.
func membersOf(t *testing.T, text, name string) []string {
	t.Helper()
	_, body, ok := strings.Cut(text, "\ninterface "+name+" {")
	if !ok {
		t.Fatalf("there is no interface %s", name)
	}
	body, _, _ = strings.Cut(body, "\n}")
	var out []string
	for _, m := range regexp.MustCompile(`(?m)^    (?:readonly )?(\w+)\??[(:]`).FindAllStringSubmatch(body, -1) {
		if !slices.Contains(out, m[1]) { // overloads
			out = append(out, m[1])
		}
	}
	slices.Sort(out)
	return out
}

// The editor of the Function nodes declares the packages that there are, and no
// other: those of Go() and those of Go().All().
func TestDeclarations(t *testing.T) {
	data, err := os.ReadFile(declarations)
	if os.IsNotExist(err) {
		t.Skip("the frontend is not here")
	}
	if err != nil {
		t.Fatal(err)
	}
	text := string(data)
	g := newGolang(femNode{}, libraryManager{}, nil)
	var methods, keys []string
	for i, typ := 0, reflect.TypeOf(g); i < typ.NumMethod(); i++ {
		methods = append(methods, typ.Method(i).Name)
	}
	for k := range g.All() {
		keys = append(keys, k)
	}
	slices.Sort(methods)
	slices.Sort(keys)
	if want := membersOf(t, text, "GoRoot"); !slices.Equal(methods, want) {
		t.Errorf("Go() has %v, and the editor declares %v", methods, want)
	}
	if want := membersOf(t, text, "GoAllResult"); !slices.Equal(keys, want) {
		t.Errorf("Go().All() has %v, and the editor declares %v", keys, want)
	}
}

// Both ways give the same packages to a script.
func TestPackages(t *testing.T) {
	vm := goja.New()
	g := newGolang(femNode{}, libraryManager{}, nil)
	_ = vm.Set("Go", func() *Golang { return g })
	v, err := vm.RunString(`const all = Go().All(); const c = Go().Color().NewRGBA(1, 2, 3, 4);
	[typeof Go().Yolo().Preprocess, typeof all.yolo.Preprocess, typeof Go().Dsp().WelchPSD, typeof all.dsp.WelchPSD,
	 c.R, c.A, all.color.NewRGBA(9, 2, 3, 4).R, Go().Color().CMYKToRGB(0, 0, 0, 0).join("/")].join()`)
	if err != nil {
		t.Fatal(err)
	}
	if got := v.String(); got != "function,function,function,function,1,4,9,255/255/255" {
		t.Error(got)
	}
}
