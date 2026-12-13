package docker

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/aws/aws-sdk-go-v2/aws"
	s3types "github.com/aws/aws-sdk-go-v2/service/s3/types"
)

func TestWithCORSRule(t *testing.T) {
	rule := browserCORSRule([]string{"https://a.org"})
	other := s3types.CORSRule{ID: aws.String("other"), AllowedMethods: []string{"PUT"}, AllowedOrigins: []string{"*"}}

	rules, changed := withCORSRule([]s3types.CORSRule{other}, rule)
	if !changed || len(rules) != 2 || *rules[0].ID != "other" {
		t.Fatalf("%v %+v", changed, rules)
	}
	if _, changed = withCORSRule(rules, rule); changed {
		t.Error("the same rule is written again")
	}
	rules, changed = withCORSRule(rules, browserCORSRule([]string{"https://b.org"}))
	if !changed || len(rules) != 2 || rules[1].AllowedOrigins[0] != "https://b.org" {
		t.Errorf("%v %+v", changed, rules)
	}
}

// the bucket's settings are written once, and never when they cannot be read
func TestEnsureCORS(t *testing.T) {
	stored, denied, puts := "", false, 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fail := func(status int, code string) {
			w.WriteHeader(status)
			io.WriteString(w, "<Error><Code>"+code+"</Code><Message>x</Message></Error>")
		}
		switch {
		case !r.URL.Query().Has("cors"):
			fail(400, "Unexpected")
		case denied:
			fail(403, "AccessDenied")
		case r.Method == http.MethodPut:
			body, _ := io.ReadAll(r.Body)
			stored = string(body)
			puts++
		case stored == "":
			fail(404, "NoSuchCORSConfiguration")
		default:
			io.WriteString(w, stored)
		}
	}))
	defer server.Close()
	cli, err := awsS3Client(context.Background(), "id", "secret", "us-east-1", server.URL, nil)
	if err != nil {
		t.Fatal(err)
	}
	store := &PlatformS3{source: &awsSource{cli: cli}, bucket: "data"}
	for i, want := range []bool{true, false} {
		got, err := store.EnsureBrowserAccess(context.Background(), []string{"https://a.org"})
		if err != nil || got != want {
			t.Fatalf("call %d: %v, %v", i, got, err)
		}
	}
	if puts != 1 || !strings.Contains(stored, "https://a.org") {
		t.Errorf("%d writes: %s", puts, stored)
	}
	denied = true
	if _, err := store.EnsureBrowserAccess(context.Background(), []string{"https://b.org"}); err == nil || puts != 1 {
		t.Error(err, puts)
	}
	// Garage: the platform's own domain
	if changed, err := (&PlatformS3{source: &garageStore{}}).EnsureBrowserAccess(context.Background(), nil); changed || err != nil {
		t.Error(changed, err)
	}
}
