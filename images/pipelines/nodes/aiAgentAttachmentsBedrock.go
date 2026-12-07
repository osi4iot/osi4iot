package nodes

// The images attached to the chat read with Amazon Bedrock: its Converse API, with the image as a content block and
// the organization's Bedrock API key as bearer token (as the AI agent: llmagent/providers.go).

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"

	"pipelines/llmagent"
	"pipelines/llmusage"
)

// what the image model may write about one image (its JSON of fields of at most aiAgentAttachmentFieldMax)
const aiAgentImageBedrockMaxTokens = 8000

// bedrockImageReader: the node's image model (without "imageModel", the agent's own model: a Bedrock model with
// vision, Claude, Nova, Llama 4…) in the region of the provider URL.
func (n *AiAgentNode) bedrockImageReader(apiKey, providerURL string) *imageReader {
	model, _ := n.Settings["imageModel"].(string)
	model = strings.TrimSpace(model)
	if p, id, ok := strings.Cut(model, ":"); ok && p == "bedrock" {
		model = id
	}
	if model == "" {
		_, model = splitAgentModel(n.agentConfig.Model)
	}
	return &imageReader{
		ProviderURL:  bedrockRuntimeURL(providerURL),
		APIKey:       apiKey,
		Model:        model,
		ProviderType: "bedrock",
		HTTPClient:   llmusage.Client(0), // metered: the tokens of each image are recorded
	}
}

// bedrockRuntimeURL: the endpoint of Bedrock's runtime in the region of the provider URL
func bedrockRuntimeURL(providerURL string) string {
	u := strings.TrimRight(strings.TrimSpace(providerURL), "/")
	if strings.Contains(u, "bedrock-runtime.") {
		if !strings.HasPrefix(u, "http") {
			u = "https://" + u
		}
		return u
	}
	return "https://bedrock-runtime." + llmagent.BedrockRegion(providerURL) + ".amazonaws.com"
}

// bedrockImageFormat: Converse takes png, jpeg, gif and webp
func bedrockImageFormat(mimeType string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(strings.SplitN(mimeType, ";", 2)[0])) {
	case "image/png":
		return "png", nil
	case "image/jpeg", "image/jpg":
		return "jpeg", nil
	case "image/gif":
		return "gif", nil
	case "image/webp":
		return "webp", nil
	}
	return "", fmt.Errorf("Bedrock does not take images of type %s (only PNG, JPEG, GIF and WebP)", mimeType)
}

// converse: one call to Bedrock's Converse API with the image
func (r *imageReader) converse(ctx context.Context, data []byte, mimeType, user string) (string, error) {
	format, err := bedrockImageFormat(mimeType)
	if err != nil {
		return "", err
	}
	request := map[string]any{
		"system": []map[string]any{{"text": aiAgentImageSystemPrompt}},
		"messages": []map[string]any{{
			"role": "user",
			"content": []map[string]any{
				{"text": user},
				// (a []byte is written in base64, as Converse wants it)
				{"image": map[string]any{"format": format, "source": map[string]any{"bytes": data}}},
			},
		}},
		"inferenceConfig": map[string]any{"maxTokens": aiAgentImageBedrockMaxTokens},
	}
	body, err := json.Marshal(request)
	if err != nil {
		return "", err
	}
	address := r.ProviderURL + "/model/" + url.PathEscape(r.Model) + "/converse"
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, address, bytes.NewReader(body))
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", "Bearer "+r.APIKey)
	req.Header.Set("Content-Type", "application/json")
	client := r.HTTPClient
	if client == nil {
		client = http.DefaultClient
	}
	resp, err := client.Do(req)
	if err != nil {
		return "", fmt.Errorf("image model request failed: %w", err)
	}
	defer resp.Body.Close()
	respBody, err := io.ReadAll(resp.Body)
	if err != nil {
		return "", err
	}
	if resp.StatusCode != http.StatusOK {
		text := string(respBody)
		if len(text) > 300 {
			text = text[:300]
		}
		return "", &imageReaderStatusError{Code: resp.StatusCode, Body: text}
	}
	var result struct {
		Output struct {
			Message struct {
				Content []struct {
					Text string `json:"text"`
				} `json:"content"`
			} `json:"message"`
		} `json:"output"`
	}
	if err := json.Unmarshal(respBody, &result); err != nil {
		return "", fmt.Errorf("invalid image model response: %w", err)
	}
	var text strings.Builder
	for _, c := range result.Output.Message.Content {
		text.WriteString(c.Text)
	}
	if text.Len() == 0 {
		return "", errors.New("empty image model response")
	}
	return text.String(), nil
}
