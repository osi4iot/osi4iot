package function_library

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/dop251/goja"

	"pipelines/common"
	"pipelines/logger"
)

func TestProviderURL(t *testing.T) {
	for _, c := range []struct{ address, key, want string }{
		{"https://api.open-meteo.com/v1/forecast?a=1", "k&1", "https://customer-api.open-meteo.com/v1/forecast?a=1&apikey=k%261"},
		{"https://marine-api.open-meteo.com/v1/marine?a=1,2", "k", "https://customer-marine-api.open-meteo.com/v1/marine?a=1%2C2&apikey=k"},
		{"https://customer-api.open-meteo.com/v1/forecast?apikey=old", "k", "https://customer-api.open-meteo.com/v1/forecast?apikey=k"},
		{"https://api.open-meteo.com/v1/forecast?a=1", "", "https://api.open-meteo.com/v1/forecast?a=1"},
	} {
		if got, err := providerURL("openmeteo", c.address, c.key); err != nil || got != c.want {
			t.Errorf("%s: %s, %v", c.address, got, err)
		}
	}
	// the key goes nowhere else
	for _, address := range []string{"http://api.open-meteo.com/", "https://example.com/", "https://open-meteo.com/", "https://evilopen-meteo.com/",
		"https://api.open-meteo.com.example.com/", "https://api.open-meteo.com@example.com/", "https://example.com#.open-meteo.com",
		"https://api.open-meteo.com:8443/", "https://a.b.open-meteo.com/", "https://u:p@api.open-meteo.com/", "%"} {
		if got, err := providerURL("openmeteo", address, "secret"); err == nil || strings.Contains(err.Error(), "secret") {
			t.Errorf("%s: %q, %v", address, got, err)
		}
	}
	if _, err := providerURL("aemet", "https://opendata.aemet.es/", "k"); err == nil {
		t.Error("another provider is taken")
	}
}

type keyTransport struct {
	asked []string
	err   error
}

func (k *keyTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	k.asked = append(k.asked, r.URL.String())
	if k.err != nil {
		return nil, k.err
	}
	return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"ok":true}`)), Request: r}, nil
}

type keyManager struct {
	common.Manager
	transport *keyTransport
	key       string
	err       error
	orgs      []string
}

func (m *keyManager) GetFunctionHttpClient() *http.Client {
	return &http.Client{Transport: m.transport}
}
func (m *keyManager) GetGeoProviderKey(_ context.Context, orgId, _ string) (string, error) {
	m.orgs = append(m.orgs, orgId)
	return m.key, m.err
}

type keyNode struct{ common.Node }

func (keyNode) GetNodeContext() context.Context { return context.Background() }
func (keyNode) GetOrgId() string                { return "org1" }

func TestGetWithProviderKey(t *testing.T) {
	fm := &keyManager{transport: &keyTransport{}, key: "secret"}
	vm := goja.New()
	_ = vm.Set("http", NewHttp(keyNode{}, fm, logger.NewLogger()))
	ask := func(address string) goja.Value {
		t.Helper()
		v, err := vm.RunString(`http.GetWithProviderKey("openmeteo", "` + address + `")`)
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
	const free = "https://api.open-meteo.com/v1/forecast?a=1"
	if v := ask(free); goja.IsNull(v) || !v.ToObject(vm).Get("ok").ToBoolean() {
		t.Error("no answer")
	}
	fm.key = ""
	ask(free)
	want := []string{"https://customer-api.open-meteo.com/v1/forecast?a=1&apikey=secret", free}
	if len(fm.transport.asked) != 2 || fm.transport.asked[0] != want[0] || fm.transport.asked[1] != want[1] || fm.orgs[0] != "org1" {
		t.Errorf("asked %v for %v", fm.transport.asked, fm.orgs)
	}
	// another server, or a key that cannot be read: nothing is asked
	if v := ask("https://example.com/"); !goja.IsNull(v) || len(fm.orgs) != 2 {
		t.Error("another server is taken")
	}
	fm.err = errors.New("no admin_api")
	if v := ask(free); !goja.IsNull(v) || len(fm.transport.asked) != 2 {
		t.Error("asked without having read the key")
	}
}

func TestWithoutURL(t *testing.T) {
	client := &http.Client{Transport: &keyTransport{err: errors.New("refused")}}
	_, err := client.Get("https://customer-api.open-meteo.com/?apikey=secret")
	if err == nil || !strings.Contains(err.Error(), "secret") {
		t.Fatalf("the error of net/http has the address: %v", err)
	}
	if got := WithoutURL(err); got.Error() != "refused" {
		t.Errorf("%v", got)
	}
	if WithoutURL(nil) != nil {
		t.Error("an error from nothing")
	}
}
