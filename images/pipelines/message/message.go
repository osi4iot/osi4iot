package message

import (
	"bytes"
	"fmt"
	"image"
	"image/gif"
	"image/jpeg"
	"image/png"
	"maps"
	"pipelines/common"
	"strings"
)

type Message struct {
	Topic         string               `json:"topic"`
	Payload       map[string]any       `json:"payload"`
	State         map[string]any       `json:"state"`
	ContentType   string               `json:"content_type,omitempty"`
	JsonStructure string               `json:"json_structure,omitempty"`
	File          *common.File         `json:"file,omitempty"`
	ReplySubject  string               `json:"reply_subject,omitempty"`
	ReplyContext  *common.ReplyContext `json:"reply_context,omitempty"`
	// Sender is who sent it (common.Sender): never from the payload.
	Sender *common.Sender `json:"-"`
	// Run is the action it is part of (nil: of none).
	Run *common.ActionRun `json:"-"`
}

const (
	DefaultContentType   = "application/json"
	DefaultJsonStructure = "object"
)

func NewMessage(topic string, payload map[string]any, state map[string]any, contentType string, file *common.File) *Message {
	if contentType == "" {
		contentType = DefaultContentType
	}
	return &Message{
		Topic:         topic,
		Payload:       payload,
		State:         state,
		ContentType:   contentType,
		JsonStructure: DefaultJsonStructure,
		File:          file,
	}
}

func NewMessageFromPayload(payload map[string]any) *Message {
	return &Message{
		Payload:       payload,
		ContentType:   DefaultContentType,
		JsonStructure: DefaultJsonStructure,
	}
}

// GetTopic returns the topic of the message
func (m *Message) GetTopic() string {
	return m.Topic
}

// GetPayload returns the payload of the message
func (m *Message) GetPayload() map[string]any {
	return m.Payload
}

// GetState returns the state of the message
func (m *Message) GetState() map[string]any {
	return m.State
}

// GetContentType returns the content type of the attached file
func (m *Message) GetContentType() string {
	contentType := m.ContentType
	if contentType == "" {
		contentType = DefaultContentType
	}
	return contentType
}

// GetFile returns the attached file of the message
func (m *Message) GetFile() *common.File {
	return m.File
}

// GetFieldFromPayload retrieves a specific field from the payload
func (m *Message) GetFieldFromPayload(field string) (any, bool) {
	value, exists := m.Payload[field]
	return value, exists
}

// GetStringFromPayload retrieves a string field from the payload
func (m *Message) GetStringFromPayload(field string) (string, bool) {
	value, exists := m.Payload[field]
	if !exists {
		return "", false
	}
	str, ok := value.(string)
	return str, ok
}

// GetMapFromPayload retrieves a map[string]any field from the payload
func (m *Message) GetMapFromPayload(field string) (map[string]any, bool) {
	value, exists := m.Payload[field]
	if !exists {
		return nil, false
	}
	result, ok := value.(map[string]any)
	return result, ok
}

// SetImage attaches an image.Image to the message
func (m *Message) SetImage(img image.Image, name string, contentType string) error {
	buf := new(bytes.Buffer)
	switch contentType {
	case "image/png":
		if err := png.Encode(buf, img); err != nil {
			return fmt.Errorf("error encoding PNG: %w", err)
		}
	case "image/jpeg", "image/jpg":
		if err := jpeg.Encode(buf, img, nil); err != nil {
			return fmt.Errorf("error encoding JPEG: %w", err)
		}
	case "image/gif":
		if err := gif.Encode(buf, img, nil); err != nil {
			return fmt.Errorf("error encoding GIF: %w", err)
		}
	default:
		return fmt.Errorf("unsupported content type: %s", contentType)
	}

	m.File = &common.File{
		Name:        name,
		ContentType: contentType,
		Data:        buf.Bytes(),
		Image:       img,
	}
	return nil
}

// AttachAudio attaches raw audio bytes to the message.
// contentType should be a valid audio MIME type (e.g. "audio/mpeg", "audio/wav").
func (m *Message) AttachAudio(data []byte, name string, contentType string) error {
	if len(data) == 0 {
		return fmt.Errorf("audio data is empty")
	}
	m.File = &common.File{
		Name:        name,
		ContentType: contentType,
		Data:        data,
	}
	return nil
}

// GetImage gets the image.Image from the message
func (m *Message) GetImage() (image.Image, error) {
	if m.File == nil {
		return nil, fmt.Errorf("message has no file attached")
	}
	// Si ya está cacheada, devuelve directamente
	if m.File.Image != nil {
		return m.File.Image, nil
	}
	// Solo decodifica si viene de NATS (bytes crudos sin cache)
	img, _, err := image.Decode(bytes.NewReader(m.File.Data))
	if err != nil {
		return nil, fmt.Errorf("error decoding image: %w", err)
	}
	m.File.Image = img // cachea para llamadas futuras
	return img, nil
}

// HasFile checks if the message has an attached file
func (m *Message) HasFile() bool {
	return m.File != nil
}

// IsImage checks if the attached file is an image
func (m *Message) IsImage() bool {
	if m.File == nil {
		return false
	}
	switch m.File.ContentType {
	case "image/png", "image/jpeg", "image/jpg", "image/gif":
		return true
	}
	return false
}

// IsAudio checks if the attached file is an audio file
func (m *Message) IsAudio() bool {
	if m.File == nil {
		return false
	}
	// "audio/webm;codecs=opus" -> "audio/webm": the parameters do not change the type
	switch MediaType(m.File.ContentType) {
	case "audio/wav", "audio/wave", "audio/x-wav",
		"audio/mp3", "audio/mpeg",
		"audio/ogg", "audio/flac",
		"audio/aac", "audio/pcm",
		// recorded by browsers (MediaRecorder): Chrome/Firefox webm, Safari mp4
		"audio/webm", "audio/mp4", "audio/x-m4a":
		return true
	}
	return false
}

// MediaType returns a content type without its parameters, in lower case
// ("audio/webm; codecs=opus" -> "audio/webm").
func MediaType(contentType string) string {
	if i := strings.Index(contentType, ";"); i >= 0 {
		contentType = contentType[:i]
	}
	return strings.ToLower(strings.TrimSpace(contentType))
}

// GetJsonStructure returns the JSON structure of the message
func (m *Message) GetJsonStructure() string {
	jsonStructure := m.JsonStructure
	if jsonStructure == "" {
		jsonStructure = DefaultJsonStructure
	}
	return jsonStructure
}

// deepCopyValue copies the maps and lists of a payload (as JSON decodes them and as nodes build them), so that
// two nodes never share one: a node that changes its copy while another one reads or marshals its own would
// make Go stop the whole process ("concurrent map read and map write"). Other values are kept as they are
// (numbers, strings, and images and tensors, which nodes do not change once sent).
func deepCopyValue(v any) any {
	switch t := v.(type) {
	case map[string]any:
		return deepCopyMap(t)
	case []any:
		if t == nil {
			return t
		}
		out := make([]any, len(t))
		for i, item := range t {
			out[i] = deepCopyValue(item)
		}
		return out
	case []map[string]any:
		if t == nil {
			return t
		}
		out := make([]map[string]any, len(t))
		for i, item := range t {
			out[i] = deepCopyMap(item)
		}
		return out
	case map[string]string:
		if t == nil {
			return t
		}
		out := make(map[string]string, len(t))
		maps.Copy(out, t)
		return out
	case []string:
		if t == nil {
			return t
		}
		return append([]string(nil), t...)
	case []float64:
		if t == nil {
			return t
		}
		return append([]float64(nil), t...)
	case []float32:
		if t == nil {
			return t
		}
		return append([]float32(nil), t...)
	case []int:
		if t == nil {
			return t
		}
		return append([]int(nil), t...)
	case []byte:
		if t == nil {
			return t
		}
		return append([]byte(nil), t...)
	}
	return v
}

func deepCopyMap(m map[string]any) map[string]any {
	if m == nil {
		return nil
	}
	out := make(map[string]any, len(m))
	for k, v := range m {
		out[k] = deepCopyValue(v)
	}
	return out
}

// Clone creates a deep copy of the message (payload and state included: see deepCopyValue)
func (m *Message) Clone() common.Message {
	newPayload := deepCopyMap(m.Payload)
	if newPayload == nil {
		newPayload = map[string]any{}
	}

	var fileCopy *common.File
	if m.File != nil {
		dataCopy := make([]byte, len(m.File.Data))
		copy(dataCopy, m.File.Data)
		fileCopy = &common.File{
			Name:        m.File.Name,
			ContentType: m.File.ContentType,
			Data:        dataCopy,
			Image:       m.File.Image, // image.Image es inmutable, compartir la referencia es seguro
		}
	}

	return &Message{
		Topic:         m.Topic,
		Payload:       newPayload,
		State:         deepCopyMap(m.State),
		ContentType:   m.ContentType,
		JsonStructure: m.JsonStructure,
		File:          fileCopy,
		ReplyContext:  m.ReplyContext,
		Sender:        m.Sender,
		Run:           m.Run,
	}
}

func (m *Message) ClearFile() {
	m.File = nil
}

func (m *Message) SetReplySubject(subject string) {
	m.ReplySubject = subject
}

func (m *Message) IsRequest() bool {
	return m.ReplyContext != nil && m.ReplyContext.Subject != ""
}

func (m *Message) GetReplyContext() *common.ReplyContext {
	return m.ReplyContext
}

func (m *Message) SetReplyContext(ctx *common.ReplyContext) {
	m.ReplyContext = ctx
}

func (m *Message) GetSender() *common.Sender {
	return m.Sender
}

// GetRun returns the action the message is part of (nil: of none)
func (m *Message) GetRun() *common.ActionRun {
	return m.Run
}

// SetRun makes the message part of an action
func (m *Message) SetRun(run *common.ActionRun) {
	m.Run = run
}

func (m *Message) SetSender(sender *common.Sender) {
	m.Sender = sender
}