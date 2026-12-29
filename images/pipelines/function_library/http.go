package function_library

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/dop251/goja"

	"pipelines/common"
	"pipelines/logger"
	"pipelines/safehttp"
	"pipelines/utils"
)

// Http is go.http of the Function nodes: JSON requests to the internet.
//
// Requests go through the platform's client for user code (package
// safehttp, fm.GetFunctionHttpClient): the platform's internal addresses
// (its services, the Swarm networks, loopback, cloud metadata) cannot be
// reached unless config.yaml allows them (functionHttp). A request ends
// after httpRequestTimeout, when the function that processes a message runs
// out of time, and when the node stops; an answer of more than maxHttpResponseBytes is
// refused. On an error the methods log it and return null, as before.
type Http struct {
	node   common.Node
	fm     common.Manager
	log    *logger.Logger
	client *http.Client
}

const (
	httpRequestTimeout   = 15 * time.Second
	maxHttpResponseBytes = 10 << 20
)

func NewHttp(node common.Node, fm common.Manager, log *logger.Logger) *Http {
	var client *http.Client
	if fm != nil {
		client = fm.GetFunctionHttpClient()
	}
	if client == nil {
		// No client from the manager: the safe one with no exceptions.
		client, _ = safehttp.NewClient(safehttp.Policy{}, httpRequestTimeout)
	}
	return &Http{node: node, fm: fm, log: log, client: client}
}

// do sends a request (body as JSON when not nil) and returns the answer's
// bytes; only a 2xx answer is a success.
func (h *Http) do(ctx context.Context, method, url string, body interface{}, token string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, httpRequestTimeout)
	defer cancel()

	var reader io.Reader
	if body != nil || method == http.MethodPost || method == http.MethodPatch {
		data := []byte("{}")
		if body != nil {
			var err error
			if data, err = json.Marshal(body); err != nil {
				return nil, fmt.Errorf("failed to marshal data: %v", err)
			}
		}
		reader = bytes.NewReader(data)
	}
	req, err := http.NewRequestWithContext(ctx, method, url, reader)
	if err != nil {
		return nil, fmt.Errorf("error creating request: %w", err)
	}
	if reader != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	req.Header.Set("Accept", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}

	resp, err := h.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("unexpected status code: %d %s", resp.StatusCode, resp.Status)
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxHttpResponseBytes+1))
	if err != nil {
		return nil, fmt.Errorf("error reading response: %w", err)
	}
	if len(data) > maxHttpResponseBytes {
		return nil, fmt.Errorf("the response is larger than %d MB", maxHttpResponseBytes>>20)
	}
	return data, nil
}

// request runs a request for a script: the answer decoded from JSON, or
// nil (logged) on an error.
func (h *Http) request(ctx context.Context, what, method, url string, body interface{}, token string) interface{} {
	response, err := h.do(ctx, method, url, body, token)
	return h.answer(what, method, url, response, err)
}

// answer is what a script receives of a request
func (h *Http) answer(what, method, url string, response []byte, err error) interface{} {
	if err != nil {
		if safehttp.IsBlocked(err) {
			h.log.Errorf("Function node HTTP %s %s refused: %v (internal addresses are not reachable from the pipelines; see functionHttp in the configuration)", method, url, err)
		} else {
			h.log.Errorf("Failed to %s: %v", what, err)
		}
		return nil
	}
	if len(bytes.TrimSpace(response)) == 0 {
		return nil
	}
	var responseData interface{}
	if err := utils.UnmarshalData(response, &responseData); err != nil {
		h.log.Errorf("Failed to unmarshal the response to %s: %v", what, err)
	}
	return responseData
}

// RunContext is the context of what a script is doing: that of its node, with
// the time that the function has left when it processes a message.
type RunContext interface {
	GetRunContext() context.Context
}

func (h *Http) context() context.Context {
	var ctx context.Context
	if run, ok := h.node.(RunContext); ok {
		ctx = run.GetRunContext()
	} else if h.node != nil {
		ctx = h.node.GetNodeContext()
	}
	if ctx == nil {
		return context.Background()
	}
	return ctx
}

func (h *Http) Get(url string) interface{} {
	return h.request(h.context(), "get HTTP response", http.MethodGet, url, nil, "")
}

func (h *Http) Post(url string, body interface{}) interface{} {
	return h.request(h.context(), "post HTTP request", http.MethodPost, url, body, "")
}

func (h *Http) Patch(url string, body interface{}) interface{} {
	return h.request(h.context(), "patch HTTP request", http.MethodPatch, url, body, "")
}

func (h *Http) Delete(url string) interface{} {
	return h.request(h.context(), "delete HTTP request", http.MethodDelete, url, nil, "")
}

// withJwt runs a request with a token: (url, token), or (url, body, token).
// The first argument used to be a Go context, which the scripts could only give
// as null: that null is still accepted.
func (h *Http) withJwt(call goja.FunctionCall, vm *goja.Runtime, method string, hasBody bool) goja.Value {
	args := call.Arguments
	if len(args) > 0 && (goja.IsNull(args[0]) || goja.IsUndefined(args[0])) {
		args = args[1:]
	}
	arg := func(i int) goja.Value {
		if i < len(args) && !goja.IsUndefined(args[i]) && !goja.IsNull(args[i]) {
			return args[i]
		}
		return nil
	}
	token := 1
	var body interface{}
	if hasBody {
		token = 2
		if v := arg(1); v != nil {
			body = v.Export()
		}
	}
	url, jwt := arg(0), arg(token)
	if url == nil || jwt == nil {
		panic(vm.NewTypeError("%sWithJwt needs the url and the token", method[:1]+strings.ToLower(method[1:])))
	}
	what := strings.ToLower(method) + " HTTP request with JWT"
	return vm.ToValue(h.request(h.context(), what, method, url.String(), body, jwt.String()))
}

// GetWithJwt is http.GetWithJwt(url, token).
func (h *Http) GetWithJwt(call goja.FunctionCall, vm *goja.Runtime) goja.Value {
	return h.withJwt(call, vm, http.MethodGet, false)
}

// PostWithJwt is http.PostWithJwt(url, body, token).
func (h *Http) PostWithJwt(call goja.FunctionCall, vm *goja.Runtime) goja.Value {
	return h.withJwt(call, vm, http.MethodPost, true)
}

// PatchWithJwt is http.PatchWithJwt(url, body, token).
func (h *Http) PatchWithJwt(call goja.FunctionCall, vm *goja.Runtime) goja.Value {
	return h.withJwt(call, vm, http.MethodPatch, true)
}

// DeleteWithJwt is http.DeleteWithJwt(url, token).
func (h *Http) DeleteWithJwt(call goja.FunctionCall, vm *goja.Runtime) goja.Value {
	return h.withJwt(call, vm, http.MethodDelete, false)
}
