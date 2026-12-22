package geotiff

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync"
)

// RangeReader reads a file over https by byte ranges (io.ReaderAt): the small reads of the header and the IFDs in
// blocks that are kept, the tiles as they are. A server that does not give ranges sends the whole file, which is kept
// (up to the limit).
type RangeReader struct {
	ctx    context.Context
	client *http.Client
	url    string
	header map[string]string
	limit  int64
	mu     sync.Mutex
	blocks map[int64][]byte
	whole  *bytes.Reader
	// the bytes read
	read int64
	size int64
}

const (
	blockSize = 64 << 10
	maxBlocks = 256
)

// ErrNotFound is the answer 404 of a file
var ErrNotFound = errors.New("the file is not there (404)")

// NewRangeReader opens a file: the first block (and with it, whether the server gives ranges and the size)
func NewRangeReader(ctx context.Context, client *http.Client, url string, header map[string]string, limit int64) (*RangeReader, error) {
	r := &RangeReader{ctx: ctx, client: client, url: url, header: header, limit: limit, blocks: map[int64][]byte{}}
	if _, err := r.block(0); err != nil {
		return nil, err
	}
	return r, nil
}

// Read is the bytes read from the server
func (r *RangeReader) Read() int64 {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.read
}

func (r *RangeReader) get(from, to int64) ([]byte, error) {
	req, err := http.NewRequestWithContext(r.ctx, http.MethodGet, r.url, nil)
	if err != nil {
		return nil, err
	}
	for k, v := range r.header {
		req.Header.Set(k, v)
	}
	req.Header.Set("Range", fmt.Sprintf("bytes=%d-%d", from, to))
	res, err := r.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	switch res.StatusCode {
	case http.StatusPartialContent:
		if total := contentRangeSize(res.Header.Get("Content-Range")); total > 0 {
			r.size = total
		}
		data, err := io.ReadAll(io.LimitReader(res.Body, to-from+2))
		if err != nil {
			return nil, err
		}
		r.read += int64(len(data))
		if r.limit > 0 && r.read > r.limit {
			return nil, fmt.Errorf("more than %d MB read from %s", r.limit>>20, host(r.url))
		}
		return data, nil
	case http.StatusOK:
		// the whole file
		data, err := io.ReadAll(io.LimitReader(res.Body, r.limit+1))
		if err != nil {
			return nil, err
		}
		if int64(len(data)) > r.limit {
			return nil, fmt.Errorf("%s does not give byte ranges and the file is larger than %d MB", host(r.url), r.limit>>20)
		}
		r.read += int64(len(data))
		r.whole, r.size = bytes.NewReader(data), int64(len(data))
		return nil, nil
	case http.StatusRequestedRangeNotSatisfiable:
		return nil, io.EOF
	case http.StatusNotFound:
		return nil, ErrNotFound
	default:
		return nil, fmt.Errorf("%s answered %d", host(r.url), res.StatusCode)
	}
}

func contentRangeSize(v string) int64 {
	i := strings.LastIndexByte(v, '/')
	if i < 0 {
		return 0
	}
	n, _ := strconv.ParseInt(v[i+1:], 10, 64)
	return n
}

func host(u string) string {
	u = strings.TrimPrefix(strings.TrimPrefix(u, "https://"), "http://")
	if i := strings.IndexByte(u, '/'); i >= 0 {
		return u[:i]
	}
	return u
}

// block is the block of an offset (read once); nil when the whole file is kept
func (r *RangeReader) block(n int64) ([]byte, error) {
	if b, ok := r.blocks[n]; ok {
		return b, nil
	}
	if r.whole != nil {
		return nil, nil
	}
	data, err := r.get(n*blockSize, (n+1)*blockSize-1)
	if err != nil {
		return nil, err
	}
	if r.whole != nil {
		return nil, nil
	}
	if len(r.blocks) >= maxBlocks {
		clear(r.blocks)
	}
	r.blocks[n] = data
	return data, nil
}

// ReadAt reads len(p) bytes at an offset
func (r *RangeReader) ReadAt(p []byte, off int64) (int, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.whole != nil {
		return r.whole.ReadAt(p, off)
	}
	if len(p) > blockSize {
		data, err := r.get(off, off+int64(len(p))-1)
		if err != nil {
			return 0, err
		}
		if r.whole != nil {
			return r.whole.ReadAt(p, off)
		}
		n := copy(p, data)
		if n < len(p) {
			return n, io.ErrUnexpectedEOF
		}
		return n, nil
	}
	done := 0
	for done < len(p) {
		at := off + int64(done)
		b, err := r.block(at / blockSize)
		if err != nil {
			return done, err
		}
		if r.whole != nil {
			n, err := r.whole.ReadAt(p[done:], at)
			return done + n, err
		}
		in := int(at % blockSize)
		if in >= len(b) {
			return done, io.EOF
		}
		done += copy(p[done:], b[in:])
	}
	return done, nil
}
