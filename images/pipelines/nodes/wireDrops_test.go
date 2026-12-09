package nodes

import (
	"strings"
	"testing"
	"time"

	"pipelines/common"
)

// The pipeline's logs are told of the first message dropped on a wire at once, and then at most once a minute, with
// how many since the last time; each wire apart.
func TestDropWarningOncePerMinute(t *testing.T) {
	wire := &common.Wire{NodeEndUid: "f", Channel: make(chan common.Message, 10)}
	other := &common.Wire{NodeEndUid: "g", Channel: make(chan common.Message, 10)}
	at := time.Date(2026, 12, 9, 12, 0, 0, 0, time.UTC)

	first := dropWarning(wire, "Sólido 3D", at)
	if !strings.Contains(first, `"Sólido 3D"`) || !strings.Contains(first, "dropped: 1 ") || !strings.Contains(first, "at most 10 wait") {
		t.Fatalf("first warning: %q", first)
	}
	for i := 1; i <= 5; i++ {
		if text := dropWarning(wire, "Sólido 3D", at.Add(time.Duration(i)*time.Second)); text != "" {
			t.Fatalf("warned again within the minute: %q", text)
		}
	}
	if text := dropWarning(other, "Placa", at.Add(2*time.Second)); !strings.Contains(text, `"Placa"`) {
		t.Fatalf("another wire waits for the first: %q", text)
	}
	if text := dropWarning(wire, "Sólido 3D", at.Add(time.Minute)); !strings.Contains(text, "dropped: 6 ") {
		t.Fatalf("after a minute: %q", text)
	}
	if text := dropWarning(wire, "Sólido 3D", at.Add(time.Minute+time.Second)); text != "" {
		t.Fatalf("warned again: %q", text)
	}
}
