package fem

import (
	"fmt"
	"os"
	"runtime/debug"
)

// InternalError is a panic inside the package, turned into an error by the function the caller called (caught), so
// that a model the solver does not foresee fails its call and not the process. Stack is where it happened; it is also
// written to the standard error, for the logs of the service.
type InternalError struct {
	Value any
	Stack []byte
}

func (e *InternalError) Error() string {
	return fmt.Sprintf("internal error of the solver (a fault of the program, not of the model: please report it): %v", e.Value)
}

// caught is deferred by each exported function that may run the solver: a panic becomes an *InternalError in *err,
// and the memory reserved in its budget's scope is given back (what the call held when it broke off).
func caught(err *error, scope *Budget) {
	x := recover()
	if x == nil {
		return
	}
	scope.drop()
	if e, ok := x.(*InternalError); ok { // from a call inside another
		*err = e
		return
	}
	e := &InternalError{Value: x, Stack: debug.Stack()}
	fmt.Fprintf(os.Stderr, "fem: %v\n%s\n", e, e.Stack)
	*err = e
}
