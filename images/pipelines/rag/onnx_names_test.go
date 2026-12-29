package rag

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
)

// pb writes a length-delimited protobuf field (short ones only).
func pb(number int, value []byte) []byte {
	return append([]byte{byte(number<<3 | 2), byte(len(value))}, value...)
}

func TestOnnxNames(t *testing.T) {
	graph := slices.Concat(
		pb(1, pb(1, []byte("node"))),
		pb(5, slices.Concat(pb(8, []byte("weights")), pb(9, make([]byte, 40)))),
		pb(11, pb(1, []byte("input_ids"))),
		pb(11, pb(1, []byte("weights"))), // as old exports do
		pb(11, pb(1, []byte("attention_mask"))),
		pb(12, pb(1, []byte("last_hidden_state"))),
	)
	model := slices.Concat([]byte{1 << 3, 8}, pb(2, []byte("producer")), pb(7, graph))
	path := filepath.Join(t.TempDir(), "model.onnx")
	write := func(b []byte) {
		if err := os.WriteFile(path, b, 0o600); err != nil {
			t.Fatal(err)
		}
	}

	write(model)
	in, out, err := onnxNames(path)
	if err != nil || !slices.Equal(in, []string{"input_ids", "attention_mask"}) || !slices.Equal(out, []string{"last_hidden_state"}) {
		t.Fatalf("inputs %v, outputs %v, %v", in, out, err)
	}

	for what, b := range map[string][]byte{"cut": model[:len(model)-5], "empty": nil, "text": []byte("<html>not a model</html>")} {
		write(b)
		if in, out, err := onnxNames(path); err == nil {
			t.Errorf("%s: inputs %v, outputs %v without an error", what, in, out)
		}
	}
}

// The model of the images, when it is there.
func TestOnnxNamesOfTheModel(t *testing.T) {
	path := "../assets/embeddings/multilingual-e5-small/model_quantized.onnx"
	if _, err := os.Stat(path); err != nil {
		t.Skip("no model")
	}
	in, out, err := onnxNames(path)
	if err != nil || !slices.Equal(in, []string{"input_ids", "attention_mask", "token_type_ids"}) || out[0] != "last_hidden_state" {
		t.Fatalf("inputs %v, outputs %v, %v", in, out, err)
	}
}
