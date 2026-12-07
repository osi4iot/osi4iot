package llmagent

import (
	"encoding/json"
	"fmt"
	"strings"
	"time"
)

// Some OpenAI models take function tools only in /v1/responses: gpt-6.2-sol answers /v1/chat/completions with
// "Function tools with reasoning_effort are not supported … use /v1/responses or set reasoning_effort to 'none'",
// and does not take "none". agent-sdk-go only speaks Chat Completions (without streaming), so openAIAdapter sends the
// requests of the models whose profile says so (model_profiles.go: those of OpenAI's API but its classic chat ones)
// to /v1/responses: the chat request is written as a Responses one, and the answer back as a chat completion. The conversation goes whole in each request (store false), as in Chat Completions.

// chatToResponses writes a /v1/chat/completions request as a /v1/responses one.
func chatToResponses(raw []byte) ([]byte, error) {
	var chat map[string]json.RawMessage
	if err := json.Unmarshal(raw, &chat); err != nil {
		return nil, err
	}
	out := map[string]any{"store": false}
	for _, k := range []string{"model", "temperature", "top_p", "parallel_tool_calls", "user", "metadata", "safety_identifier", "prompt_cache_key", "service_tier"} {
		if v, ok := chat[k]; ok && string(v) != "null" {
			out[k] = v
		}
	}
	for _, k := range []string{"max_completion_tokens", "max_tokens"} {
		if v, ok := chat[k]; ok && string(v) != "null" {
			out["max_output_tokens"] = v
			break
		}
	}
	if effort := jsonString(chat["reasoning_effort"]); effort != "" {
		out["reasoning"] = map[string]any{"effort": effort}
	}
	// response_format json_schema: text.format
	if v, ok := chat["response_format"]; ok && string(v) != "null" {
		var rf struct {
			Type       string `json:"type"`
			JSONSchema struct {
				Name        string          `json:"name"`
				Description string          `json:"description,omitempty"`
				Schema      json.RawMessage `json:"schema,omitempty"`
				Strict      *bool           `json:"strict,omitempty"`
			} `json:"json_schema"`
		}
		if json.Unmarshal(v, &rf) == nil {
			format := map[string]any{"type": rf.Type}
			if rf.Type == "json_schema" {
				format["name"] = rf.JSONSchema.Name
				if rf.JSONSchema.Description != "" {
					format["description"] = rf.JSONSchema.Description
				}
				if len(rf.JSONSchema.Schema) > 0 {
					format["schema"] = rf.JSONSchema.Schema
				}
				if rf.JSONSchema.Strict != nil {
					format["strict"] = *rf.JSONSchema.Strict
				}
			}
			out["text"] = map[string]any{"format": format}
		}
	}
	// tools: {type: function, function: {…}} → {type: function, name, …}; strict only when the request asks for it
	// (in Responses it is true by default, and the schemas of the tools are not written for it)
	if v, ok := chat["tools"]; ok && string(v) != "null" {
		var tools []struct {
			Type     string `json:"type"`
			Function struct {
				Name        string          `json:"name"`
				Description string          `json:"description,omitempty"`
				Parameters  json.RawMessage `json:"parameters,omitempty"`
				Strict      *bool           `json:"strict,omitempty"`
			} `json:"function"`
		}
		if err := json.Unmarshal(v, &tools); err != nil {
			return nil, fmt.Errorf("tools: %w", err)
		}
		var list []map[string]any
		for _, t := range tools {
			if t.Type != "function" {
				continue
			}
			x := map[string]any{"type": "function", "name": t.Function.Name, "strict": t.Function.Strict != nil && *t.Function.Strict}
			if t.Function.Description != "" {
				x["description"] = t.Function.Description
			}
			if len(t.Function.Parameters) > 0 {
				x["parameters"] = t.Function.Parameters
			}
			list = append(list, x)
		}
		if len(list) > 0 {
			out["tools"] = list
		}
	}
	if v, ok := chat["tool_choice"]; ok && string(v) != "null" {
		var choice struct {
			Type     string `json:"type"`
			Function struct {
				Name string `json:"name"`
			} `json:"function"`
		}
		if s := jsonString(v); s != "" {
			out["tool_choice"] = s
		} else if json.Unmarshal(v, &choice) == nil && choice.Function.Name != "" {
			out["tool_choice"] = map[string]any{"type": "function", "name": choice.Function.Name}
		}
	}
	var messages []struct {
		Role       string          `json:"role"`
		Content    json.RawMessage `json:"content"`
		ToolCallID string          `json:"tool_call_id"`
		ToolCalls  []struct {
			ID       string `json:"id"`
			Function struct {
				Name      string `json:"name"`
				Arguments string `json:"arguments"`
			} `json:"function"`
		} `json:"tool_calls"`
	}
	if err := json.Unmarshal(chat["messages"], &messages); err != nil {
		return nil, fmt.Errorf("messages: %w", err)
	}
	input := []any{}
	for _, m := range messages {
		switch m.Role {
		case "tool":
			input = append(input, map[string]any{"type": "function_call_output", "call_id": m.ToolCallID, "output": chatContentText(m.Content)})
		case "assistant":
			if text := chatContentText(m.Content); text != "" {
				input = append(input, map[string]any{"role": "assistant", "content": text})
			}
			for _, c := range m.ToolCalls {
				input = append(input, map[string]any{"type": "function_call", "call_id": c.ID, "name": c.Function.Name, "arguments": c.Function.Arguments})
			}
		default: // system, developer, user
			input = append(input, map[string]any{"role": m.Role, "content": inputContent(m.Content)})
		}
	}
	out["input"] = input
	return json.Marshal(out)
}

// chatContentText is the text of a chat message's content: a string, or the text of its parts.
func chatContentText(raw json.RawMessage) string {
	if s := jsonString(raw); s != "" {
		return s
	}
	var parts []struct {
		Type string `json:"type"`
		Text string `json:"text"`
	}
	if json.Unmarshal(raw, &parts) != nil {
		return ""
	}
	var texts []string
	for _, p := range parts {
		if p.Text != "" {
			texts = append(texts, p.Text)
		}
	}
	return strings.Join(texts, "\n")
}

// inputContent is the content of a system or user message in Responses: its string, or its parts (text, images,
// files) as input parts.
func inputContent(raw json.RawMessage) any {
	if s := jsonString(raw); s != "" || string(raw) == `""` {
		return s
	}
	var parts []struct {
		Type     string `json:"type"`
		Text     string `json:"text"`
		ImageURL struct {
			URL    string `json:"url"`
			Detail string `json:"detail"`
		} `json:"image_url"`
		File struct {
			FileData string `json:"file_data"`
			FileID   string `json:"file_id"`
			Filename string `json:"filename"`
		} `json:"file"`
	}
	if json.Unmarshal(raw, &parts) != nil {
		return ""
	}
	var out []map[string]any
	for _, p := range parts {
		switch p.Type {
		case "text":
			out = append(out, map[string]any{"type": "input_text", "text": p.Text})
		case "image_url":
			x := map[string]any{"type": "input_image", "image_url": p.ImageURL.URL}
			if p.ImageURL.Detail != "" {
				x["detail"] = p.ImageURL.Detail
			} else {
				x["detail"] = "auto"
			}
			out = append(out, x)
		case "file":
			x := map[string]any{"type": "input_file"}
			for k, v := range map[string]string{"file_data": p.File.FileData, "file_id": p.File.FileID, "filename": p.File.Filename} {
				if v != "" {
					x[k] = v
				}
			}
			out = append(out, x)
		}
	}
	return out
}

// responsesToChat writes a /v1/responses answer as a chat completion: its text and its function calls, with the
// usage under the names of Chat Completions.
func responsesToChat(raw []byte) ([]byte, error) {
	var r struct {
		ID                string `json:"id"`
		CreatedAt         int64  `json:"created_at"`
		Model             string `json:"model"`
		Status            string `json:"status"`
		IncompleteDetails *struct {
			Reason string `json:"reason"`
		} `json:"incomplete_details"`
		Output []struct {
			Type    string `json:"type"`
			CallID  string `json:"call_id"`
			Name    string `json:"name"`
			Args    string `json:"arguments"`
			Content []struct {
				Type    string `json:"type"`
				Text    string `json:"text"`
				Refusal string `json:"refusal"`
			} `json:"content"`
		} `json:"output"`
		Usage *struct {
			InputTokens        int64 `json:"input_tokens"`
			OutputTokens       int64 `json:"output_tokens"`
			TotalTokens        int64 `json:"total_tokens"`
			InputTokensDetails struct {
				CachedTokens int64 `json:"cached_tokens"`
			} `json:"input_tokens_details"`
			OutputTokensDetails struct {
				ReasoningTokens int64 `json:"reasoning_tokens"`
			} `json:"output_tokens_details"`
		} `json:"usage"`
	}
	if err := json.Unmarshal(raw, &r); err != nil {
		return nil, err
	}
	var text, refusal []string
	var calls []map[string]any
	for _, o := range r.Output {
		switch o.Type {
		case "message":
			for _, c := range o.Content {
				switch c.Type {
				case "output_text":
					text = append(text, c.Text)
				case "refusal":
					refusal = append(refusal, c.Refusal)
				}
			}
		case "function_call":
			calls = append(calls, map[string]any{"id": o.CallID, "type": "function",
				"function": map[string]any{"name": o.Name, "arguments": o.Args}})
		}
	}
	msg := map[string]any{"role": "assistant", "content": nil}
	if len(text) > 0 {
		msg["content"] = strings.Join(text, "")
	}
	if len(refusal) > 0 {
		msg["refusal"] = strings.Join(refusal, "")
	}
	finish := "stop"
	switch {
	case len(calls) > 0:
		msg["tool_calls"] = calls
		finish = "tool_calls"
	case r.Status == "incomplete" && r.IncompleteDetails != nil && r.IncompleteDetails.Reason == "content_filter":
		finish = "content_filter"
	case r.Status == "incomplete":
		finish = "length"
	}
	created := r.CreatedAt
	if created == 0 {
		created = time.Now().Unix()
	}
	out := map[string]any{"id": r.ID, "object": "chat.completion", "created": created, "model": r.Model,
		"choices": []any{map[string]any{"index": 0, "message": msg, "finish_reason": finish}}}
	if u := r.Usage; u != nil {
		total := u.TotalTokens
		if total == 0 {
			total = u.InputTokens + u.OutputTokens
		}
		out["usage"] = map[string]any{"prompt_tokens": u.InputTokens, "completion_tokens": u.OutputTokens, "total_tokens": total,
			"prompt_tokens_details":     map[string]any{"cached_tokens": u.InputTokensDetails.CachedTokens},
			"completion_tokens_details": map[string]any{"reasoning_tokens": u.OutputTokensDetails.ReasoningTokens}}
	}
	return json.Marshal(out)
}
