// Package femjson is the FEM JSON of a FEM Runner node (model "node"): a FEM model written in the node, whose values
// may come from the messages, by placeholders {{<source><path>|<default>}}:
//
//   - source: payload (the message that has just come), or a topic reference of the digital twin (dev2pdb_1,
//     dtm2pdb_2, dev2dtm, sim2dtm…): the last payload that came on that topic.
//   - path, as the measurements of a sensor name a field (admin_api utils/measurements): dots between levels
//     (".battery.voltage"), numbers for the items of an array (".sensors.0.t"), "*" for all of them (".sensors.*.t":
//     the list of the t of every item), or a JSON Pointer ("/power/dc/voltage", for a name with dots). Without a path,
//     the whole payload.
//   - default, after "|": the value while the source has not sent any, or has not the field. JSON ("0", "[1, 2]",
//     "true", "\"steel\"") or, if it is not JSON, a text. Without it, a value that is missing stops the job.
//
// A placeholder that is the whole of a JSON text ("{{dev2pdb_1.load|0}}") or stands where a value goes
// ({{dev2pdb_1.load|0}} without quotes) is replaced by the value itself (a number stays a number); inside a longer text
// ("case {{payload.id}}") it is written as text.
package femjson

import (
	"encoding/json"
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

// Placeholder is one {{…}} of a FEM JSON.
type Placeholder struct {
	Text       string // as written, without the braces
	Source     string // "payload" or a topic reference
	Path       []string
	Default    any
	HasDefault bool
}

var sourcePattern = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_]*$`)

// parsePlaceholder reads the inside of a {{…}}.
func parsePlaceholder(text string) (Placeholder, error) {
	p := Placeholder{Text: text}
	spec := text
	if before, after, ok := strings.Cut(text, "|"); ok {
		spec, p.HasDefault = before, true
		def := strings.TrimSpace(after)
		var v any
		if err := json.Unmarshal([]byte(def), &v); err == nil {
			p.Default = v
		} else {
			p.Default = def
		}
	}
	spec = strings.TrimSpace(spec)
	cut := strings.IndexAny(spec, "./")
	source, path := spec, ""
	if cut >= 0 {
		source, path = spec[:cut], spec[cut:]
	}
	if !sourcePattern.MatchString(source) {
		return p, fmt.Errorf("{{%s}}: it must start with payload or a topic reference of the digital twin (dev2pdb_1, sim2dtm…)", text)
	}
	p.Source = source
	switch {
	case path == "":
	case path[0] == '/': // JSON Pointer (RFC 6901)
		for s := range strings.SplitSeq(path[1:], "/") {
			p.Path = append(p.Path, strings.ReplaceAll(strings.ReplaceAll(s, "~1", "/"), "~0", "~"))
		}
	default:
		for s := range strings.SplitSeq(path[1:], ".") {
			if s == "" {
				return p, fmt.Errorf("{{%s}}: an empty level in the path", text)
			}
			p.Path = append(p.Path, s)
		}
	}
	return p, nil
}

// Placeholders are the {{…}} of a FEM JSON, in order.
func placeholders(template string) ([]Placeholder, error) {
	var out []Placeholder
	for rest := template; ; {
		start := strings.Index(rest, "{{")
		if start < 0 {
			return out, nil
		}
		end := strings.Index(rest[start+2:], "}}")
		if end < 0 {
			return nil, fmt.Errorf("a {{ without its }}")
		}
		p, err := parsePlaceholder(rest[start+2 : start+2+end])
		if err != nil {
			return nil, err
		}
		out = append(out, p)
		rest = rest[start+2+end+2:]
	}
}

// lookup reads a path in a value: map keys, array items by number, and "*" for every item.
func lookup(v any, path []string) (any, bool) {
	for i, s := range path {
		switch node := v.(type) {
		case map[string]any:
			x, ok := node[s]
			if !ok {
				return nil, false
			}
			v = x
		case []any:
			if s == "*" {
				items := make([]any, 0, len(node))
				for _, item := range node {
					x, ok := lookup(item, path[i+1:])
					if !ok {
						return nil, false
					}
					items = append(items, x)
				}
				return items, true
			}
			index, err := strconv.Atoi(s)
			if err != nil || index < 0 || index >= len(node) {
				return nil, false
			}
			v = node[index]
		default:
			return nil, false
		}
	}
	return v, true
}

// value is what a placeholder gives with the values of its sources (the last payload of each).
func (p Placeholder) value(values map[string]any) (any, error) {
	payload, sent := values[p.Source]
	if sent {
		if v, ok := lookup(payload, p.Path); ok {
			return v, nil
		}
	}
	if p.HasDefault {
		return p.Default, nil
	}
	if !sent {
		if p.Source == "payload" {
			return nil, fmt.Errorf("{{%s}}: the message has no payload", p.Text)
		}
		return nil, fmt.Errorf("{{%s}}: %s has sent nothing yet (give a default: {{%s|0}})", p.Text, p.Source, strings.TrimSpace(p.Text))
	}
	return nil, fmt.Errorf("{{%s}}: the last message of %s has no such field (give a default after |)", p.Text, p.Source)
}

// Render writes the FEM JSON with the values of the placeholders and reads it: the model of the job.
func Render(template string, values map[string]any) (map[string]any, error) {
	var out strings.Builder
	inString, escaped, stringStart := false, false, -1
	for i := 0; i < len(template); {
		if strings.HasPrefix(template[i:], "{{") {
			end := strings.Index(template[i+2:], "}}")
			if end < 0 {
				return nil, fmt.Errorf("a {{ without its }}")
			}
			p, err := parsePlaceholder(template[i+2 : i+2+end])
			if err != nil {
				return nil, err
			}
			v, err := p.value(values)
			if err != nil {
				return nil, err
			}
			next := i + 2 + end + 2
			raw, err := json.Marshal(v)
			if err != nil {
				return nil, fmt.Errorf("{{%s}}: %w", p.Text, err)
			}
			switch {
			case !inString: // where a value goes
				out.Write(raw)
			case stringStart == i-1 && next < len(template) && template[next] == '"': // the whole text: the value itself
				s := out.String()
				out.Reset()
				out.WriteString(s[:len(s)-1]) // without its opening quote
				out.Write(raw)
				inString = false
				next++
			default: // inside a text
				text := string(raw)
				if s, ok := v.(string); ok {
					text = s
				}
				quoted, _ := json.Marshal(text)
				out.Write(quoted[1 : len(quoted)-1])
			}
			i = next
			continue
		}
		c := template[i]
		out.WriteByte(c)
		switch {
		case inString && escaped:
			escaped = false
		case inString && c == '\\':
			escaped = true
		case inString && c == '"':
			inString = false
		case !inString && c == '"':
			inString, stringStart = true, i
		}
		i++
	}
	var model map[string]any
	if err := json.Unmarshal([]byte(out.String()), &model); err != nil {
		return nil, fmt.Errorf("the FEM JSON with its values is not a JSON object: %w", err)
	}
	return model, nil
}

// Check checks a FEM JSON before any message: its placeholders, their sources (known tells whether a topic
// reference is of the digital twin) and that it is a JSON object with any values. It gives the topic references used.
func Check(template string, known func(topicRef string) error) ([]string, error) {
	if strings.TrimSpace(template) == "" {
		return nil, fmt.Errorf("the FEM JSON is empty: write the model in its tab")
	}
	placeholders, err := placeholders(template)
	if err != nil {
		return nil, err
	}
	var refs []string
	seen := map[string]bool{"payload": true}
	text := template
	for _, p := range placeholders {
		if !seen[p.Source] {
			seen[p.Source] = true
			if err := known(p.Source); err != nil {
				return nil, fmt.Errorf("{{%s}}: %w", p.Text, err)
			}
			refs = append(refs, p.Source)
		}
		if !p.HasDefault { // any value will do to see that it is JSON
			text = strings.Replace(text, "{{"+p.Text+"}}", "{{"+p.Text+"|0}}", 1)
		}
	}
	if _, err := Render(text, map[string]any{}); err != nil {
		return nil, err
	}
	return refs, nil
}
