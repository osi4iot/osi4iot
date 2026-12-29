package rag

import (
	"encoding/binary"
	"fmt"
	"io"
	"os"
)

// onnxNames reads the names of the inputs and outputs of an ONNX model
// from its file, without its weights. ort.GetInputOutputInfo opens a
// whole session to tell them: with the float32 model that is another
// 470 MB loaded, on the CPU, just before the session that stays.
//
// An ONNX file is a protobuf message: ModelProto.graph is its field 7
// and, in GraphProto, initializer is 5 (the weights), input 11 and output
// 12, all with their name in a field of their own. Every other field is
// jumped over, not read.
func onnxNames(path string) (inputs, outputs []string, err error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, nil, err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return nil, nil, err
	}

	weights := map[string]bool{}
	name := func(field protoField, number int) (string, error) {
		var s string
		err := protoFields(f, field.start, field.end, func(sub protoField) error {
			if sub.number != number || sub.wire != 2 {
				return nil
			}
			if sub.end-sub.start > 1<<16 {
				return fmt.Errorf("a name of %d bytes", sub.end-sub.start)
			}
			b := make([]byte, sub.end-sub.start)
			if _, err := io.ReadFull(io.NewSectionReader(f, sub.start, int64(len(b))), b); err != nil {
				return err
			}
			s = string(b)
			return nil
		})
		return s, err
	}
	err = protoFields(f, 0, st.Size(), func(field protoField) error {
		if field.number != 7 || field.wire != 2 {
			return nil
		}
		return protoFields(f, field.start, field.end, func(g protoField) error {
			if g.wire != 2 {
				return nil
			}
			switch g.number {
			case 5: // TensorProto.name is its field 8
				n, err := name(g, 8)
				weights[n] = true
				return err
			case 11: // ValueInfoProto.name is its field 1
				n, err := name(g, 1)
				inputs = append(inputs, n)
				return err
			case 12:
				n, err := name(g, 1)
				outputs = append(outputs, n)
				return err
			}
			return nil
		})
	})
	if err != nil {
		return nil, nil, fmt.Errorf("not a valid ONNX model: %w", err)
	}
	// Old exports list their weights among the inputs too.
	own := inputs[:0]
	for _, n := range inputs {
		if !weights[n] {
			own = append(own, n)
		}
	}
	if len(own) == 0 || len(outputs) == 0 {
		return nil, nil, fmt.Errorf("not a valid ONNX model: it has no inputs or outputs")
	}
	return own, outputs, nil
}

// protoField is a field of a protobuf message: where its value is in the
// file.
type protoField struct {
	number, wire int
	start, end   int64
}

// protoFields calls visit for each field of the message between start and
// end.
func protoFields(r io.ReaderAt, start, end int64, visit func(protoField) error) error {
	varint := func(at int64) (uint64, int64, error) {
		var buf [binary.MaxVarintLen64]byte
		n, err := r.ReadAt(buf[:min(int64(len(buf)), max(end-at, 0))], at)
		if err != nil && err != io.EOF {
			return 0, 0, err
		}
		v, size := binary.Uvarint(buf[:n])
		if size <= 0 {
			return 0, 0, io.ErrUnexpectedEOF
		}
		return v, at + int64(size), nil
	}
	for at := start; at < end; {
		tag, next, err := varint(at)
		if err != nil {
			return err
		}
		f := protoField{number: int(tag >> 3), wire: int(tag & 7), start: next}
		switch f.wire {
		case 0:
			if _, f.end, err = varint(next); err != nil {
				return err
			}
		case 1:
			f.end = next + 8
		case 2:
			size, data, err := varint(next)
			if err != nil {
				return err
			}
			if size > uint64(end-data) {
				return io.ErrUnexpectedEOF
			}
			f.start, f.end = data, data+int64(size)
		case 5:
			f.end = next + 4
		default:
			return fmt.Errorf("unknown wire type %d", f.wire)
		}
		if f.end > end {
			return io.ErrUnexpectedEOF
		}
		if err := visit(f); err != nil {
			return err
		}
		at = f.end
	}
	return nil
}
