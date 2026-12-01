package function_library

import (
	"context"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/dop251/goja"

	"pipelines/common"
)

const editor = "../../frontend/app/src/components/PlatformAssistant/DigitalTwin3DViewer/Pipeline/editor/worker/"

type libraryManager struct{ common.Manager }

func (libraryManager) GetFunctionHttpClient() *http.Client { return http.DefaultClient }
func (libraryManager) GetFunctionsTimeout() int            { return 5000 }

// libraryNode says nothing of the errors.
type libraryNode struct{ common.Node }

func (libraryNode) HandleError(error)               {}
func (libraryNode) GetNodeContext() context.Context { return nil }

func library() *Golang { return newGolang(libraryNode{}, libraryManager{}, nil) }

func readDeclarations(t *testing.T) string {
	t.Helper()
	return readEditorFile(t, "osi4iot.d.ts")
}

func readEditorFile(t *testing.T, name string) string {
	t.Helper()
	data, err := os.ReadFile(editor + name)
	if os.IsNotExist(err) {
		t.Skip("the frontend is not here")
	}
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

// declared is a member of an interface or class of the declarations.
type declared struct {
	method bool
	params []string // their types
	typ    string   // of the property, or what the method returns
}

var (
	typeHeader = regexp.MustCompile(`(?m)^(?:interface|declare class) (\w+)[^{\n]*\{$`)
	comment    = regexp.MustCompile(`(?s)/\*.*?\*/|//[^\n]*`)
	member     = regexp.MustCompile(`(?m)^    (?:readonly )?(\w+)\??(\(|:)`)
)

// splitTop cuts at the commas that are not inside of brackets.
func splitTop(s string) []string {
	var out []string
	depth, from := 0, 0
	for i, c := range s {
		switch c {
		case '(', '{', '[', '<':
			depth++
		case ')', '}', ']':
			depth--
		case '>':
			if i == 0 || s[i-1] != '=' {
				depth--
			}
		case ',':
			if depth == 0 {
				out, from = append(out, s[from:i]), i+1
			}
		}
	}
	if strings.TrimSpace(s[from:]) != "" {
		out = append(out, s[from:])
	}
	return out
}

// untilEnd cuts at the ";" that is not inside of brackets.
func untilEnd(s string) string {
	depth := 0
	for i, c := range s {
		switch c {
		case '(', '{', '[':
			depth++
		case ')', '}', ']':
			depth--
		case ';':
			if depth == 0 {
				return s[:i]
			}
		}
	}
	return s
}

// typesOf reads the interfaces and classes of the declarations.
func typesOf(t *testing.T, text string) map[string]map[string]declared {
	t.Helper()
	all := map[string]map[string]declared{}
	for _, h := range typeHeader.FindAllStringSubmatchIndex(text, -1) {
		body, _, ok := strings.Cut(text[h[1]:], "\n}")
		if !ok {
			t.Fatalf("%s does not end", text[h[2]:h[3]])
		}
		body = comment.ReplaceAllString(body, "")
		members := map[string]declared{}
		for _, m := range member.FindAllStringSubmatchIndex(body, -1) {
			name, rest := body[m[2]:m[3]], body[m[5]:]
			if body[m[4]:m[5]] == ":" {
				typ := untilEnd(rest)
				members[name] = declared{typ: strings.TrimSpace(typ)}
				continue
			}
			d, depth, i := declared{method: true}, 1, 0
			for ; i < len(rest) && depth > 0; i++ {
				switch rest[i] {
				case '(':
					depth++
				case ')':
					depth--
				}
			}
			for _, p := range splitTop(rest[:i-1]) {
				_, typ, _ := strings.Cut(p, ":")
				d.params = append(d.params, strings.TrimSpace(typ))
			}
			typ := untilEnd(rest[i:])
			d.typ = strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(typ), ":"))
			members[name] = d
		}
		all[text[h[2]:h[3]]] = members
	}
	return all
}

// fits says whether a type of the declarations may be that of Go: the basic
// types have to be the same, and the others are not followed.
func fits(typ string, g reflect.Type) bool {
	if typ == "any" {
		return true
	}
	if strings.Contains(typ, "|") && !strings.Contains(typ, "(") {
		return slices.ContainsFunc(strings.Split(typ, "|"), func(x string) bool { return fits(strings.TrimSpace(x), g) })
	}
	list := strings.HasSuffix(typ, "[]")
	switch k := g.Kind(); {
	case k == reflect.Interface:
		return g.NumMethod() == 0 || !slices.Contains([]string{"string", "number", "boolean"}, typ)
	case k == reflect.String:
		return typ == "string" || strings.HasPrefix(typ, `"`) || typ == "ImageFormat" || typ == "ExtrapolationMode"
	case k == reflect.Bool:
		return typ == "boolean"
	case k >= reflect.Int && k <= reflect.Float64:
		// time.Duration, time.Month… are objects of the script, with their methods
		return typ == "number" || g.PkgPath() != "" && !list && typ != "string" && typ != "boolean"
	case k == reflect.Slice || k == reflect.Array:
		return list && fits(strings.TrimSuffix(typ, "[]"), g.Elem()) || g.Name() != "" && typ == "Color"+g.Name()
	}
	return !list && typ != "string" && typ != "number" && typ != "boolean" && typ != "void"
}

// returns says whether a method may return what is declared: several values are
// a list, or a tuple, and an error at the end is an exception.
func returns(typ string, f reflect.Type) bool {
	var out []reflect.Type
	for i := range f.NumOut() {
		out = append(out, f.Out(i))
	}
	if n := len(out); n > 0 && out[n-1] == reflect.TypeFor[error]() {
		out = out[:n-1]
	}
	switch {
	case len(out) == 0:
		return typ == "void"
	case len(out) == 1:
		return fits(typ, out[0])
	case strings.HasPrefix(typ, "["):
		parts := splitTop(strings.TrimSuffix(typ[1:], "]"))
		return len(parts) == len(out) && !slices.ContainsFunc(out, func(o reflect.Type) bool {
			name, t, ok := strings.Cut(parts[slices.Index(out, o)], ":")
			if !ok {
				t = name
			}
			return !fits(strings.TrimSpace(t), o)
		})
	case strings.HasSuffix(typ, "[]"):
		return !slices.ContainsFunc(out, func(o reflect.Type) bool { return !fits(strings.TrimSuffix(typ, "[]"), o) })
	}
	return typ == "any"
}

// problem is what is wrong in a declared member of a type of Go ("": nothing).
func problem(name string, d declared, typ reflect.Type) string {
	m, isMethod := typ.MethodByName(name)
	if !isMethod {
		e := typ
		if e.Kind() == reflect.Pointer {
			e = e.Elem()
		}
		if e.Kind() != reflect.Struct {
			return "Go does not have it"
		}
		f, ok := e.FieldByName(name)
		switch {
		case !ok || !f.IsExported():
			return "Go does not have it"
		case d.method:
			return "in Go it is not a method"
		case !fits(d.typ, f.Type):
			return fmt.Sprintf("it is a %s, and in Go a %v", d.typ, f.Type)
		}
		return ""
	}
	if !d.method {
		return "in Go it is a method"
	}
	if m.Type.NumIn() == 3 && m.Type.In(1) == reflect.TypeFor[goja.FunctionCall]() {
		return "" // it reads the arguments itself
	}
	if len(d.params) != m.Type.NumIn()-1 && !m.Type.IsVariadic() {
		return fmt.Sprintf("it has %d arguments, and in Go %d", len(d.params), m.Type.NumIn()-1)
	}
	if !m.Type.IsVariadic() {
		for i, p := range d.params {
			if !fits(p, m.Type.In(i+1)) {
				return fmt.Sprintf("its argument %d is a %s, and in Go a %v", i+1, p, m.Type.In(i+1))
			}
		}
	}
	if !returns(d.typ, m.Type) {
		return fmt.Sprintf("it returns %s, and in Go %v", d.typ, m.Type)
	}
	return ""
}

// exported lists what a script can use of a type.
func exported(typ reflect.Type) []string {
	var out []string
	for i := range typ.NumMethod() {
		out = append(out, typ.Method(i).Name)
	}
	if typ.Kind() == reflect.Pointer {
		for _, f := range reflect.VisibleFields(typ.Elem()) {
			if f.IsExported() {
				out = append(out, f.Name)
			}
		}
	}
	return out
}

// The editor of the Function nodes declares the packages that there are, and no
// other: those of Go() and those of Go().All().
func TestDeclarations(t *testing.T) {
	types := typesOf(t, readDeclarations(t))
	g := library()
	names := func(m map[string]declared) []string {
		var out []string
		for k := range m {
			out = append(out, k)
		}
		slices.Sort(out)
		return out
	}
	methods := exported(reflect.TypeOf(g))
	slices.Sort(methods)
	var keys []string
	all := g.All()
	for k := range all {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	if want := names(types["GoRoot"]); !slices.Equal(methods, want) {
		t.Errorf("Go() has %v, and the editor declares %v", methods, want)
	}
	if want := names(types["GoAllResult"]); !slices.Equal(keys, want) {
		t.Errorf("Go().All() has %v, and the editor declares %v", keys, want)
	}
	// each package has what Go has, as Go has it
	for _, key := range keys {
		name, typ := types["GoAllResult"][key].typ, reflect.TypeOf(all[key])
		members := types[name]
		if len(members) == 0 {
			t.Errorf("%s is a %s, which is not declared", key, name)
			continue
		}
		for _, n := range exported(typ) {
			if _, ok := members[n]; !ok {
				t.Errorf("%s.%s is not declared", key, n)
			}
		}
		for n, d := range members {
			if p := problem(n, d, typ); p != "" {
				t.Errorf("%s.%s: %s", key, n, p)
			}
		}
	}
}

// What the packages return is declared as it is in Go (not necessarily all of it).
func TestDeclaredTypes(t *testing.T) {
	types := typesOf(t, readDeclarations(t))
	r := image.Rect(0, 0, 1, 1)
	for name, v := range map[string]any{
		"Time": time.Time{}, "TimeDuration": time.Second, "TimeLocation": time.UTC, "TimeMonth": time.May,
		"TimeWeekday": time.Monday, "TimeParseError": &time.ParseError{},
		"ImageRectangle": r, "ImagePoint": r.Min, "ImageYCbCrSubsampleRatio": image.YCbCrSubsampleRatio420,
		"ImageRGBA": image.NewRGBA(r), "ImageRGBA64": image.NewRGBA64(r), "ImageNRGBA": image.NewNRGBA(r),
		"ImageNRGBA64": image.NewNRGBA64(r), "ImageAlpha": image.NewAlpha(r), "ImageAlpha16": image.NewAlpha16(r),
		"ImageCMYK": image.NewCMYK(r), "ImageGray": image.NewGray(r), "ImageGray16": image.NewGray16(r),
		"ImageYCbCr": image.NewYCbCr(r, 0), "ImageNYCbCrA": image.NewNYCbCrA(r, 0),
		"ImagePaletted": image.NewPaletted(r, nil), "ImageUniform": image.Black, "Image": image.NewRGBA(r), "MutableImage": image.NewRGBA(r),
		"Color": color.RGBA{}, "ColorModel": color.Palette{},
		"ColorRGBA": color.RGBA{}, "ColorRGBA64": color.RGBA64{}, "ColorNRGBA": color.NRGBA{}, "ColorNRGBA64": color.NRGBA64{},
		"ColorAlpha": color.Alpha{}, "ColorAlpha16": color.Alpha16{}, "ColorGray": color.Gray{}, "ColorGray16": color.Gray16{},
		"ColorCMYK": color.CMYK{}, "ColorYCbCr": color.YCbCr{}, "ColorNYCbCrA": color.NYCbCrA{}, "ColorPalette": color.Palette{},
	} {
		if len(types[name]) == 0 {
			t.Errorf("%s is not declared", name)
		}
		for n, d := range types[name] {
			if p := problem(n, d, reflect.TypeOf(v)); p != "" {
				t.Errorf("%s.%s: %s", name, n, p)
			}
		}
	}
}

// Both ways give the same packages to a script.
func TestPackages(t *testing.T) {
	vm := goja.New()
	g := library()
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

// What the editor offers, as it is used in a script. The editor checks the same
// script (LanguageServer.test.ts).
func TestLibraryScript(t *testing.T) {
	script := readEditorFile(t, "libraryScript.test.txt")
	vm := goja.New()
	g := library()
	_ = vm.Set("Go", func() *Golang { return g })
	v, err := vm.RunString(script + "\nout.join()")
	if err != nil {
		t.Fatal(err)
	}
	want := "0,65535,8,4,2,true,192,4,4,1799,1,8,8,2313,9,2026-12-01,10:00AM,1,1500,1500,3,true,false,a,20,a,true,0,2"
	if got := v.String(); got != want {
		t.Errorf("%s\nwant %s", got, want)
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		sent, _ := io.ReadAll(r.Body)
		answer, _ := json.Marshal(map[string]string{"a": r.Method + " " + r.Header.Get("Authorization") + " " + string(sent)})
		_, _ = w.Write(answer)
	}))
	defer srv.Close()
	_ = vm.Set("url", srv.URL)
	// with the token, and with the null that used to be the context of Go
	v, err = vm.RunString(`const http = Go().Http(); [http.GetWithJwt(url, "t").a, http.PostWithJwt(url, {b: 1}, "t").a,
		http.PatchWithJwt(url, {b: 1}, "t").a, http.DeleteWithJwt(url, "t").a, http.PostWithJwt(url, null, "t").a,
		http.GetWithJwt(null, url, "t").a, http.PostWithJwt(null, url, {b: 1}, "t").a, http.PatchWithJwt(undefined, url, {b: 1}, "t").a,
		http.DeleteWithJwt(null, url, "t").a].join()`)
	if err != nil {
		t.Fatal(err)
	}
	const body, none = `{"b":1}`, "{}"
	if got := v.String(); got != "GET Bearer t ,POST Bearer t "+body+",PATCH Bearer t "+body+",DELETE Bearer t ,POST Bearer t "+none+
		",GET Bearer t ,POST Bearer t "+body+",PATCH Bearer t "+body+",DELETE Bearer t " {
		t.Error(got)
	}
	for _, bad := range []string{`http.GetWithJwt()`, `http.GetWithJwt(url)`, `http.PostWithJwt(url, {})`, `http.GetWithJwt(null, url)`} {
		v, err = vm.RunString(`try { ` + bad + `; "no error" } catch (e) { e.name + ": " + e.message }`)
		if err != nil || !strings.HasSuffix(v.String(), "WithJwt needs the url and the token") || !strings.HasPrefix(v.String(), "TypeError: ") {
			t.Errorf("%s: %v, %v", bad, v, err)
		}
	}
}
