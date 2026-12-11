package nodes

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/rand/v2"
	"net"
	"pipelines/common"
	"strconv"
	"sync"
	"time"

	"pipelines/llmagent"
	"pipelines/logger"
)

// The Blender of a node is held only during a turn (the answer to one prompt), and the scene is that of the user's
// conversation. blender-mcp does not reach the Blender service directly: it is pointed (BLENDER_MCP_HOST/PORT) at
// blenderTurns, a proxy of the node on 127.0.0.1. At the first call of a turn the proxy opens a turn in a replica of
// the service (begin, with the conversation's scene from the bucket); it passes the calls of the turn with its token;
// at the end of the turn it gets the scene back (end) and stores it. The service starts a new Blender for each turn
// (images/blender/supervisor.py), so nothing of a turn reaches another conversation. A replica serves one turn at a
// time: the proxy tries them in random order and, if all are busy, waits. Before the end of a turn in which Blender
// was used, beforeEnd runs (the scene of a conversation linked to a slide is saved in it: aiAgentBlenderLink.go).

const (
	// blenderBusyWait: how long a turn waits for a free Blender
	blenderBusyWait = 3 * time.Minute
	// blenderPingEvery keeps the turn open while the LLM thinks (the service ends a turn after 120 s without requests)
	blenderPingEvery = 30 * time.Second
	// blenderMaxRequest bounds a request of blender-mcp (code) and an answer of Blender or a scene (base64)
	blenderMaxRequest = 16 << 20
	blenderMaxAnswer  = 256 << 20
	// blenderCallTimeout: a call of the agent (blender-mcp waits 300 s)
	blenderCallTimeout = 6 * time.Minute
)

// blenderScenes stores the scene (.blend) of each user's conversation; load gives nil when there is none.
type blenderScenes struct {
	load func(ctx context.Context, user string) ([]byte, error)
	save func(ctx context.Context, user string, blend []byte) error
}

type blenderTurns struct {
	replicas func(ctx context.Context) []string // the addresses of the service's replicas (host:port)
	scenes   blenderScenes
	log      *logger.Logger
	ln       net.Listener
	wg       sync.WaitGroup
	// beforeEnd runs at the end of a turn that opened Blender, while it is still open; nil: nothing
	beforeEnd func(ctx context.Context, t *blenderTurn, run blenderRun)

	mu  sync.Mutex
	cur *blenderTurn // the turn being answered; nil: none (the calls are refused)
}

// blenderRun runs code in the Blender of a turn and gives its result
type blenderRun func(ctx context.Context, code string) (map[string]any, error)

type blenderTurn struct {
	ctx   context.Context
	user  string
	slide string // the slide the prompt comes from (llmagent.Prompt.Slide)

	mu    sync.Mutex // opening the turn in a replica
	addr  string
	token string
	stop  chan struct{} // ends the pings
}

// blenderReplicas: the tasks of the Swarm service (tasks.<host>), one address per replica; the host itself when it
// has no tasks (local mode, a single Blender).
func blenderReplicas(host, port string) func(ctx context.Context) []string {
	return func(ctx context.Context) []string {
		ips, err := net.DefaultResolver.LookupHost(ctx, "tasks."+host)
		if err != nil || len(ips) == 0 {
			return []string{net.JoinHostPort(host, port)}
		}
		out := make([]string, len(ips))
		for i, ip := range ips {
			out[i] = net.JoinHostPort(ip, port)
		}
		return out
	}
}

func newBlenderTurns(replicas func(ctx context.Context) []string, scenes blenderScenes, log *logger.Logger) (*blenderTurns, error) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, fmt.Errorf("the proxy of Blender: %w", err)
	}
	b := &blenderTurns{replicas: replicas, scenes: scenes, log: log, ln: ln}
	b.wg.Add(1)
	go b.serve()
	return b, nil
}

// env points blender-mcp at the proxy
func (b *blenderTurns) env() []string {
	port := b.ln.Addr().(*net.TCPAddr).Port
	return []string{"BLENDER_MCP_HOST=127.0.0.1", "BLENDER_MCP_PORT=" + strconv.Itoa(port)}
}

func (b *blenderTurns) close() {
	_ = b.ln.Close()
	b.wg.Wait()
}

// turn is llmagent.Config.Turn: the calls of blender-mcp are passed from now until end
func (b *blenderTurns) turn(ctx context.Context, p llmagent.Prompt) func() {
	t := &blenderTurn{ctx: ctx, user: p.UserName, slide: p.Slide}
	b.mu.Lock()
	b.cur = t
	b.mu.Unlock()
	return func() {
		b.mu.Lock()
		if b.cur == t {
			b.cur = nil
		}
		b.mu.Unlock()
		b.finish(t)
	}
}

// finish ends the turn in its replica and stores the scene. With a context of its own: the turn's may have ended
// (timeout, stopped by the user), and what the agent did is kept all the same.
func (b *blenderTurns) finish(t *blenderTurn) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.token == "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(t.ctx), 2*time.Minute)
	defer cancel()
	if b.beforeEnd != nil {
		addr, token := t.addr, t.token
		b.beforeEnd(ctx, t, func(ctx context.Context, code string) (map[string]any, error) {
			return blenderExecute(ctx, addr, token, code)
		})
	}
	close(t.stop)
	var out struct {
		Status  string `json:"status"`
		Message string `json:"message"`
		Blend   string `json:"blend"`
	}
	err := blenderRequest(ctx, t.addr, map[string]any{"type": "end", "token": t.token, "save": true}, &out)
	t.token = ""
	if err == nil && out.Status != "ok" {
		err = errors.New(out.Message)
	}
	if err != nil {
		b.log.Warnf("Blender: the scene of %s's conversation was not kept: %v", t.user, err)
		return
	}
	blend, err := base64.StdEncoding.DecodeString(out.Blend)
	if err == nil && len(blend) > 0 {
		err = b.scenes.save(ctx, t.user, blend)
	}
	if err != nil {
		b.log.Warnf("Blender: the scene of %s's conversation was not stored: %v", t.user, err)
	}
}

// open opens the turn in a free replica, with the conversation's scene
func (b *blenderTurns) open(t *blenderTurn) error {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.token != "" {
		return nil
	}
	blend, err := b.scenes.load(t.ctx, t.user)
	if err != nil {
		return fmt.Errorf("the scene of this conversation could not be read: %w", err)
	}
	req := map[string]any{"type": "begin", "blend": base64.StdEncoding.EncodeToString(blend)}
	deadline := time.Now().Add(blenderBusyWait)
	var lastErr error
	for {
		addrs := b.replicas(t.ctx)
		rand.Shuffle(len(addrs), func(i, j int) { addrs[i], addrs[j] = addrs[j], addrs[i] })
		for _, addr := range addrs {
			var out struct {
				Status  string `json:"status"`
				Message string `json:"message"`
				Token   string `json:"token"`
			}
			if err := blenderRequest(t.ctx, addr, req, &out); err != nil {
				lastErr = err
				continue
			}
			switch out.Status {
			case "ok":
				t.addr, t.token, t.stop = addr, out.Token, make(chan struct{})
				go b.ping(t.ctx, addr, out.Token, t.stop)
				return nil
			case "busy":
			default:
				lastErr = errors.New(out.Message)
			}
		}
		if lastErr != nil {
			return fmt.Errorf("the Blender service did not answer: %w", lastErr)
		}
		if time.Now().After(deadline) {
			return fmt.Errorf("every Blender of the platform has been busy with other conversations for %s; try again later", blenderBusyWait)
		}
		select {
		case <-t.ctx.Done():
			return t.ctx.Err()
		case <-time.After(2 * time.Second):
		}
	}
}

func (b *blenderTurns) ping(ctx context.Context, addr, token string, stop <-chan struct{}) {
	defer common.Survive(b.log, "Blender turns")
	tick := time.NewTicker(blenderPingEvery)
	defer tick.Stop()
	for {
		select {
		case <-stop:
			return
		case <-tick.C:
			var out map[string]any
			if err := blenderRequest(context.WithoutCancel(ctx), addr, map[string]any{"type": "ping", "token": token}, &out); err != nil {
				b.log.Warnf("Blender: ping: %v", err)
			}
		}
	}
}

func (b *blenderTurns) serve() {
	defer common.Survive(b.log, "Blender turns")
	defer b.wg.Done()
	for {
		conn, err := b.ln.Accept()
		if err != nil {
			return
		}
		b.wg.Go(func() {
			defer common.Survive(b.log, "Blender turns")
			defer conn.Close()
			_ = conn.SetDeadline(time.Now().Add(blenderCallTimeout))
			_, _ = conn.Write(append(b.handle(conn), 0))
		})
	}
}

// handle passes one call of blender-mcp to the Blender of the turn; the answer, without the zero byte
func (b *blenderTurns) handle(conn net.Conn) []byte {
	raw, err := readBlenderMessage(bufio.NewReader(conn), blenderMaxRequest)
	if err != nil {
		return blenderError("bad request: " + err.Error())
	}
	var req map[string]any
	if err := json.Unmarshal(raw, &req); err != nil {
		return blenderError("bad request: " + err.Error())
	}
	b.mu.Lock()
	t := b.cur
	b.mu.Unlock()
	if t == nil {
		return blenderError("Blender is only available while answering a question")
	}
	if err := b.open(t); err != nil {
		return blenderError(err.Error())
	}
	t.mu.Lock()
	addr, token := t.addr, t.token
	t.mu.Unlock()
	if token == "" {
		return blenderError("the turn of Blender has ended")
	}
	req["token"] = token
	var answer json.RawMessage
	if err := blenderRequest(t.ctx, addr, req, &answer); err != nil {
		return blenderError("Blender did not answer: " + err.Error())
	}
	return answer
}

// current is the turn being answered; nil: none
func (b *blenderTurns) current() *blenderTurn {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.cur
}

// execute runs code in the Blender of the turn (opening it if the agent has not called Blender yet) and returns its
// result: for the node's own tools (aiAgentBlenderScene.go)
func (b *blenderTurns) execute(ctx context.Context, t *blenderTurn, code string) (map[string]any, error) {
	if err := b.open(t); err != nil {
		return nil, err
	}
	t.mu.Lock()
	addr, token := t.addr, t.token
	t.mu.Unlock()
	if token == "" {
		return nil, errors.New("the turn of Blender has ended")
	}
	return blenderExecute(ctx, addr, token, code)
}

// run is execute as a blenderRun
func (b *blenderTurns) run(t *blenderTurn) blenderRun {
	return func(ctx context.Context, code string) (map[string]any, error) { return b.execute(ctx, t, code) }
}

func blenderExecute(ctx context.Context, addr, token, code string) (map[string]any, error) {
	var out struct {
		Status  string         `json:"status"`
		Message string         `json:"message"`
		Result  map[string]any `json:"result"`
	}
	if err := blenderRequest(ctx, addr, map[string]any{"type": "execute", "token": token, "code": code, "strict_json": true}, &out); err != nil {
		return nil, fmt.Errorf("Blender did not answer: %w", err)
	}
	if out.Status != "ok" {
		return nil, fmt.Errorf("Blender: %s", out.Message)
	}
	return out.Result, nil
}

func blenderError(msg string) []byte {
	out, _ := json.Marshal(map[string]string{"status": "error", "message": msg})
	return out
}

// blenderRequest sends one request to a replica of the service and decodes its answer into out
func blenderRequest(ctx context.Context, addr string, req any, out any) error {
	body, err := json.Marshal(req)
	if err != nil {
		return err
	}
	d := net.Dialer{Timeout: 10 * time.Second}
	conn, err := d.DialContext(ctx, "tcp", addr)
	if err != nil {
		return err
	}
	defer conn.Close()
	deadline := time.Now().Add(blenderCallTimeout)
	if dl, ok := ctx.Deadline(); ok && dl.Before(deadline) {
		deadline = dl
	}
	_ = conn.SetDeadline(deadline)
	stop := context.AfterFunc(ctx, func() { _ = conn.SetDeadline(time.Now()) })
	defer stop()
	if _, err := conn.Write(append(body, 0)); err != nil {
		return err
	}
	raw, err := readBlenderMessage(bufio.NewReader(conn), blenderMaxAnswer)
	if err != nil {
		return err
	}
	return json.Unmarshal(raw, out)
}

// readBlenderMessage reads up to the zero byte that ends a message of the add-on's protocol
func readBlenderMessage(r *bufio.Reader, limit int) ([]byte, error) {
	var buf bytes.Buffer
	for {
		chunk, err := r.ReadSlice(0)
		buf.Write(chunk)
		if buf.Len() > limit {
			return nil, fmt.Errorf("message larger than %d MB", limit>>20)
		}
		switch {
		case err == nil:
			return bytes.TrimSuffix(buf.Bytes(), []byte{0}), nil
		case errors.Is(err, bufio.ErrBufferFull):
			continue
		case errors.Is(err, io.EOF) && buf.Len() > 0:
			return buf.Bytes(), nil
		default:
			return nil, err
		}
	}
}
