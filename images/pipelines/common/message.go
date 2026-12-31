package common

import (
	"encoding/base64"
	"image"
	"strings"
	"time"
)

type File struct {
	Name        string      `json:"name"`
	ContentType string      `json:"content_type"`
	Data        []byte      `json:"data"`
	Image       image.Image `json:"-"`
}

type ReplyContext struct {
	Subject   string
	ExpiresAt time.Time
}

func (r *ReplyContext) IsExpired() bool {
	return time.Now().After(r.ExpiresAt)
}

// Sender is who sent a message, as pipelines knows it (not a payload
// field, which whoever publishes can write): a platform user, from the
// per-user NATS subject it published to (utils.UserChatSubject), or a
// Telegram chat. The AI Agent node keeps each sender's conversation.
type Sender struct {
	User   string
	Source string    // SenderSourceNats or SenderSourceTelegram
	At     time.Time // when the message arrived; zero: unknown

	// Simulation: it moves the simulator of the Viewer for itself ("Only me"), and what it gets is only for it
	// (docs/pestanas_pipeline.md §6.1). Window is that of its browser, at random: the same user may simulate in two. It
	// gives no permission. Seq is the number of its message in the window; 0 for what a node sends later on (Delay…).
	Simulation bool
	Window     string
	Seq        int64
}

const (
	SenderSourceNats     = "nats"
	SenderSourceTelegram = "telegram"
)

// IsPlatformUser says whether the sender is a platform user connected to
// NATS (the web chat), whose answers go to its own inbox.
func (s *Sender) IsPlatformUser() bool {
	return s != nil && s.Source == SenderSourceNats && s.User != ""
}

// Person is who simulates, a user in a window of its browser, as part of a KV key; "" for any other sender. What a View
// tab remembers of a person is kept apart with it.
func (s *Sender) Person() string {
	if s == nil || !s.Simulation || s.User == "" {
		return ""
	}
	return base64.RawURLEncoding.EncodeToString([]byte(s.User + "\x00" + s.Window))
}

// SenderOfPerson is the sender of a Person key (nil if it is none).
func SenderOfPerson(person string) *Sender {
	raw, err := base64.RawURLEncoding.DecodeString(person)
	if err != nil {
		return nil
	}
	user, window, ok := strings.Cut(string(raw), "\x00")
	if !ok || user == "" {
		return nil
	}
	return &Sender{User: user, Source: SenderSourceNats, At: time.Now(), Simulation: true, Window: window}
}

// Later is the sender for what a node sends apart from the message it got, after a while: not an answer that a newer one
// makes old.
func (s *Sender) Later() *Sender {
	if s == nil || s.Seq == 0 {
		return s
	}
	later := *s
	later.Seq = 0
	return &later
}

type Message interface {
	GetTopic() string
	GetPayload() map[string]any
	GetFieldFromPayload(field string) (any, bool)
	GetStringFromPayload(field string) (string, bool)
	GetMapFromPayload(field string) (map[string]any, bool)
	GetContentType() string
	GetJsonStructure() string
	GetState() map[string]any
	ClearFile()
	Clone() Message
	GetFile() *File
	GetImage() (image.Image, error)
	SetImage(img image.Image, name string, contentType string) error
	AttachAudio(data []byte, name string, contentType string) error
	HasFile() bool
	IsImage() bool
	IsAudio() bool
	GetReplyContext() *ReplyContext
	SetReplyContext(ctx *ReplyContext)
	IsRequest() bool
	GetSender() *Sender
	SetSender(sender *Sender)
	GetRun() *ActionRun
	SetRun(run *ActionRun)
}

// InheritSender gives out the sender of in, when out (a message a node
// made from in) has none, and the action that in is part of.
func InheritSender(in, out Message) {
	if in == nil || out == nil {
		return
	}
	if out.GetRun() == nil {
		out.SetRun(in.GetRun())
	}
	if out.GetSender() == nil {
		out.SetSender(in.GetSender())
	}
}
