package common

import (
	"fmt"
	"os"
	"runtime/debug"

	"pipelines/logger"
)

// PanicError is a panic recovered inside the service: a fault of the program, turned into an error of the message or
// the call that met it, so that it does not end the process (and with it every flow of the replica).
type PanicError struct {
	Value any
	Stack []byte
}

func (e *PanicError) Error() string {
	return fmt.Sprintf("internal error (a fault of the program, please report it): %v", e.Value)
}

// Recovered is deferred, as it is, by a function that must not let a panic out: the panic becomes a *PanicError in
// *err, and its stack goes to the log (log may be nil: the standard error).
func Recovered(err *error, log *logger.Logger, what string) {
	x := recover()
	if x == nil {
		return
	}
	*err = report(x, log, what)
}

// Survive is deferred, as it is, at the top of a goroutine: a panic is written to the log and the goroutine ends,
// instead of the process.
func Survive(log *logger.Logger, what string) {
	if x := recover(); x != nil {
		report(x, log, what)
	}
}

// Go runs f in a goroutine whose panic only ends it (Survive).
func Go(log *logger.Logger, what string, f func()) {
	go func() {
		defer Survive(log, what)
		f()
	}()
}

func report(x any, log *logger.Logger, what string) *PanicError {
	e := &PanicError{Value: x, Stack: debug.Stack()}
	if log != nil {
		log.Errorf("panic in %s: %v\n%s", what, x, e.Stack)
	} else {
		fmt.Fprintf(os.Stderr, "panic in %s: %v\n%s\n", what, x, e.Stack)
	}
	return e
}
