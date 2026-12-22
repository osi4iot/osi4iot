package grib

// The GRIB messages are decoded by ecCodes (ECMWF, Apache 2.0), which the runtime image installs (libeccodes0). It is
// opened with dlopen the first time a message is read, not linked: the image is built for two architectures with a
// cross compiler, and linking would need the ecCodes of each one (and its Fortran) in the builder. Without the library
// the GRIB functions give an error and the rest of pipelines works the same.

/*
#cgo LDFLAGS: -ldl
#include <dlfcn.h>
#include <stdlib.h>
#include <string.h>

typedef void* (*new_from_message_copy_t)(void*, const void*, size_t);
typedef void* (*new_from_samples_t)(void*, const char*);
typedef int (*handle_delete_t)(void*);
typedef int (*get_long_t)(const void*, const char*, long*);
typedef int (*get_double_t)(const void*, const char*, double*);
typedef int (*get_size_t)(const void*, const char*, size_t*);
typedef int (*get_double_array_t)(const void*, const char*, double*, size_t*);
typedef int (*get_string_t)(const void*, const char*, char*, size_t*);
typedef int (*set_long_t)(void*, const char*, long);
typedef int (*set_double_t)(void*, const char*, double);
typedef int (*set_double_array_t)(void*, const char*, const double*, size_t);
typedef int (*get_message_t)(const void*, const void**, size_t*);
typedef const char* (*error_message_t)(int);

static void* lib = NULL;
static new_from_message_copy_t p_new_from_message_copy;
static new_from_samples_t p_new_from_samples;
static handle_delete_t p_handle_delete;
static get_long_t p_get_long;
static get_double_t p_get_double;
static get_size_t p_get_size;
static get_double_array_t p_get_double_array;
static get_string_t p_get_string;
static set_long_t p_set_long;
static set_double_t p_set_double;
static set_double_array_t p_set_double_array;
static get_message_t p_get_message;
static error_message_t p_error_message;

// 0: loaded; 1: the library is not there; 2: a function is missing
static int ec_open(const char* name) {
	if (lib) return 0;
	void* l = dlopen(name, RTLD_NOW | RTLD_LOCAL);
	if (!l) return 1;
	p_new_from_message_copy = (new_from_message_copy_t)dlsym(l, "codes_handle_new_from_message_copy");
	p_new_from_samples = (new_from_samples_t)dlsym(l, "codes_grib_handle_new_from_samples");
	p_handle_delete = (handle_delete_t)dlsym(l, "codes_handle_delete");
	p_get_long = (get_long_t)dlsym(l, "codes_get_long");
	p_get_double = (get_double_t)dlsym(l, "codes_get_double");
	p_get_size = (get_size_t)dlsym(l, "codes_get_size");
	p_get_double_array = (get_double_array_t)dlsym(l, "codes_get_double_array");
	p_get_string = (get_string_t)dlsym(l, "codes_get_string");
	p_set_long = (set_long_t)dlsym(l, "codes_set_long");
	p_set_double = (set_double_t)dlsym(l, "codes_set_double");
	p_set_double_array = (set_double_array_t)dlsym(l, "codes_set_double_array");
	p_get_message = (get_message_t)dlsym(l, "codes_get_message");
	p_error_message = (error_message_t)dlsym(l, "codes_get_error_message");
	if (!p_new_from_message_copy || !p_new_from_samples || !p_handle_delete || !p_get_long || !p_get_double ||
		!p_get_size || !p_get_double_array || !p_get_string || !p_set_long || !p_set_double || !p_set_double_array ||
		!p_get_message || !p_error_message) {
		dlclose(l);
		return 2;
	}
	lib = l;
	return 0;
}

static void* ec_new(const void* data, size_t len) { return p_new_from_message_copy(NULL, data, len); }
static void* ec_sample(const char* name) { return p_new_from_samples(NULL, name); }
static int ec_delete(void* h) { return p_handle_delete(h); }
static int ec_get_long(void* h, const char* k, long* v) { return p_get_long(h, k, v); }
static int ec_get_double(void* h, const char* k, double* v) { return p_get_double(h, k, v); }
static int ec_get_size(void* h, const char* k, size_t* v) { return p_get_size(h, k, v); }
static int ec_get_doubles(void* h, const char* k, double* v, size_t* n) { return p_get_double_array(h, k, v, n); }
static int ec_get_string(void* h, const char* k, char* v, size_t* n) { return p_get_string(h, k, v, n); }
static int ec_set_long(void* h, const char* k, long v) { return p_set_long(h, k, v); }
static int ec_set_double(void* h, const char* k, double v) { return p_set_double(h, k, v); }
static int ec_set_doubles(void* h, const char* k, const double* v, size_t n) { return p_set_double_array(h, k, v, n); }
static int ec_get_message(void* h, const void** m, size_t* n) { return p_get_message(h, m, n); }
static const char* ec_error(int code) { return p_error_message(code); }
*/
import "C"

import (
	"errors"
	"fmt"
	"sync"
	"unsafe"
)

// the names of the library: that of Debian's package, and the development link
var libraryNames = []string{"libeccodes.so.0", "libeccodes.so"}

var (
	openOnce  sync.Once
	openError error
	// ecCodes is thread safe, but its handles are not shared; the calls of a handle go one after another
)

// Available says whether ecCodes is there (and loads it).
func Available() error {
	openOnce.Do(func() {
		openError = errors.New("ecCodes is not installed (libeccodes0): GRIB files cannot be read")
		for _, name := range libraryNames {
			cname := C.CString(name)
			code := C.ec_open(cname)
			C.free(unsafe.Pointer(cname))
			switch code {
			case 0:
				openError = nil
				return
			case 2:
				openError = fmt.Errorf("%s has not the functions of ecCodes 2", name)
				return
			}
		}
	})
	return openError
}

func codeError(code C.int, what string) error {
	if code == 0 {
		return nil
	}
	return fmt.Errorf("ecCodes, %s: %s", what, C.GoString(C.ec_error(code)))
}

// handle is a message of ecCodes
type handle struct{ h unsafe.Pointer }

func newHandle(message []byte) (*handle, error) {
	if err := Available(); err != nil {
		return nil, err
	}
	if len(message) == 0 {
		return nil, errors.New("an empty GRIB message")
	}
	h := C.ec_new(unsafe.Pointer(&message[0]), C.size_t(len(message)))
	if h == nil {
		return nil, errors.New("ecCodes could not read the GRIB message")
	}
	return &handle{h: h}, nil
}

func sampleHandle(name string) (*handle, error) {
	if err := Available(); err != nil {
		return nil, err
	}
	cname := C.CString(name)
	defer C.free(unsafe.Pointer(cname))
	h := C.ec_sample(cname)
	if h == nil {
		return nil, fmt.Errorf("ecCodes has no sample %s", name)
	}
	return &handle{h: h}, nil
}

func (h *handle) close() {
	if h.h != nil {
		C.ec_delete(h.h)
		h.h = nil
	}
}

func (h *handle) long(key string) (int64, error) {
	ckey := C.CString(key)
	defer C.free(unsafe.Pointer(ckey))
	var v C.long
	if err := codeError(C.ec_get_long(h.h, ckey, &v), key); err != nil {
		return 0, err
	}
	return int64(v), nil
}

func (h *handle) double(key string) (float64, error) {
	ckey := C.CString(key)
	defer C.free(unsafe.Pointer(ckey))
	var v C.double
	if err := codeError(C.ec_get_double(h.h, ckey, &v), key); err != nil {
		return 0, err
	}
	return float64(v), nil
}

func (h *handle) str(key string) (string, error) {
	ckey := C.CString(key)
	defer C.free(unsafe.Pointer(ckey))
	buf := make([]byte, 1024)
	n := C.size_t(len(buf))
	if err := codeError(C.ec_get_string(h.h, ckey, (*C.char)(unsafe.Pointer(&buf[0])), &n), key); err != nil {
		return "", err
	}
	s := buf[:n]
	for i, b := range s {
		if b == 0 {
			s = s[:i]
			break
		}
	}
	return string(s), nil
}

// doubles reads an array (the values: in C memory, so that a large one is not a Go pointer passed to C for long)
func (h *handle) doubles(key string) ([]float64, error) {
	ckey := C.CString(key)
	defer C.free(unsafe.Pointer(ckey))
	var n C.size_t
	if err := codeError(C.ec_get_size(h.h, ckey, &n), key); err != nil {
		return nil, err
	}
	if n == 0 {
		return nil, nil
	}
	if n > 1<<28 {
		return nil, fmt.Errorf("the GRIB field has %d values", n)
	}
	buf := (*C.double)(C.malloc(C.size_t(n) * C.size_t(unsafe.Sizeof(C.double(0)))))
	if buf == nil {
		return nil, errors.New("no memory for the GRIB values")
	}
	defer C.free(unsafe.Pointer(buf))
	got := n
	if err := codeError(C.ec_get_doubles(h.h, ckey, buf, &got), key); err != nil {
		return nil, err
	}
	src := unsafe.Slice((*float64)(unsafe.Pointer(buf)), int(got))
	out := make([]float64, len(src))
	copy(out, src)
	return out, nil
}

func (h *handle) setLong(key string, v int64) error {
	ckey := C.CString(key)
	defer C.free(unsafe.Pointer(ckey))
	return codeError(C.ec_set_long(h.h, ckey, C.long(v)), key)
}

func (h *handle) setDouble(key string, v float64) error {
	ckey := C.CString(key)
	defer C.free(unsafe.Pointer(ckey))
	return codeError(C.ec_set_double(h.h, ckey, C.double(v)), key)
}

func (h *handle) setDoubles(key string, values []float64) error {
	if len(values) == 0 {
		return errors.New("no values")
	}
	ckey := C.CString(key)
	defer C.free(unsafe.Pointer(ckey))
	buf := (*C.double)(C.malloc(C.size_t(len(values)) * C.size_t(unsafe.Sizeof(C.double(0)))))
	if buf == nil {
		return errors.New("no memory for the GRIB values")
	}
	defer C.free(unsafe.Pointer(buf))
	copy(unsafe.Slice((*float64)(unsafe.Pointer(buf)), len(values)), values)
	return codeError(C.ec_set_doubles(h.h, ckey, buf, C.size_t(len(values))), key)
}

func (h *handle) message() ([]byte, error) {
	var p unsafe.Pointer
	var n C.size_t
	if err := codeError(C.ec_get_message(h.h, &p, &n), "message"); err != nil {
		return nil, err
	}
	return C.GoBytes(p, C.int(n)), nil
}
