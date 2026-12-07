package nodes

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// An image read with Bedrock's Converse: the model in the path, the image as a content block, the key as bearer
// token, and the JSON that the model writes read as the other providers'.
func TestImageReaderBedrock(t *testing.T) {
	png := []byte("\x89PNG fake")
	var calls int
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if r.URL.Path != "/model/eu.anthropic.claude-opus-5-5-v1:0/converse" {
			t.Errorf("path %s", r.URL.Path)
		}
		if r.Header.Get("Authorization") != "Bearer key" {
			t.Errorf("authorization %q", r.Header.Get("Authorization"))
		}
		raw, _ := io.ReadAll(r.Body)
		var body struct {
			System   []map[string]string `json:"system"`
			Messages []struct {
				Role    string `json:"role"`
				Content []struct {
					Text  string `json:"text"`
					Image *struct {
						Format string `json:"format"`
						Source struct {
							Bytes string `json:"bytes"`
						} `json:"source"`
					} `json:"image"`
				} `json:"content"`
			} `json:"messages"`
			InferenceConfig map[string]any `json:"inferenceConfig"`
		}
		if err := json.Unmarshal(raw, &body); err != nil {
			t.Fatal(err)
		}
		if len(body.System) != 1 || !strings.Contains(body.System[0]["text"], "transcribe") {
			t.Errorf("system %v", body.System)
		}
		c := body.Messages[0].Content
		if body.Messages[0].Role != "user" || len(c) != 2 || !strings.Contains(c[0].Text, "15 cm") || c[1].Image == nil ||
			c[1].Image.Format != "png" || c[1].Image.Source.Bytes != base64.StdEncoding.EncodeToString(png) {
			t.Errorf("messages %s", raw)
		}
		if _, ok := body.InferenceConfig["temperature"]; ok || body.InferenceConfig["maxTokens"] == nil {
			t.Errorf("inferenceConfig %v", body.InferenceConfig)
		}
		_, _ = w.Write([]byte(`{"output":{"message":{"role":"assistant","content":[{"text":"{\"rotation\":0,\"text\":\"\",\"description\":\"A glass of water\"}"}]}},"stopReason":"end_turn","usage":{"inputTokens":900,"outputTokens":40,"totalTokens":940}}`))
	}))
	defer srv.Close()
	r := &imageReader{ProviderURL: srv.URL, APIKey: "key", Model: "eu.anthropic.claude-opus-5-5-v1:0", ProviderType: "bedrock"}
	reading, err := r.Read(context.Background(), png, "image/png", "la altura del vaso son 15 cm")
	if err != nil {
		t.Fatal(err)
	}
	if reading.Description != "A glass of water" || calls != 1 {
		t.Errorf("reading %+v after %d calls", reading, calls)
	}
	if _, err := r.Read(context.Background(), png, "image/heic", ""); err == nil || calls != 1 {
		t.Errorf("a HEIC image: %v after %d calls", err, calls)
	}
}

func TestBedrockRuntimeURL(t *testing.T) {
	for in, want := range map[string]string{
		"https://bedrock-runtime.eu-west-3.amazonaws.com":  "https://bedrock-runtime.eu-west-3.amazonaws.com",
		"https://bedrock-runtime.eu-west-3.amazonaws.com/": "https://bedrock-runtime.eu-west-3.amazonaws.com",
		"bedrock-runtime.eu-west-1.amazonaws.com":          "https://bedrock-runtime.eu-west-1.amazonaws.com",
		"eu-central-1": "https://bedrock-runtime.eu-central-1.amazonaws.com",
		"":             "https://bedrock-runtime.us-east-1.amazonaws.com",
	} {
		if got := bedrockRuntimeURL(in); got != want {
			t.Errorf("%q: %q, want %q", in, got, want)
		}
	}
}
