package function_library

import (
	"fmt"

	"github.com/dop251/goja"

	"pipelines/common"
)

// viewLibrary is the library of the scripts of a View tab (docs/pestanas_pipeline.md §4.2): the same packages, whose
// functions that calculate a model, write or spend the quota of the account throw an error that names them and the tab. It
// is checked when they are called: what a script does cannot be known from its text.
func viewLibrary(vm *goja.Runtime, g *Golang, tabName string) *goja.Object {
	packages := map[string]*goja.Object{}
	all := vm.NewObject()
	for pkg, instance := range g.All() {
		packages[pkg] = viewPackage(vm, pkg, instance, tabName)
		_ = all.Set(pkg, packages[pkg])
	}
	library := vm.NewObject()
	_ = library.Set("All", func() *goja.Object { return all })
	for pkg, accessor := range packageAccessors {
		_ = library.Set(accessor, func() *goja.Object { return packages[pkg] })
	}
	return library
}

// packageAccessors are the methods of Go() that give each package of Go().All().
var packageAccessors = map[string]string{
	"log": "Logger", "time": "Time", "kvStore": "KvStore", "tabStore": "TabStore", "http": "Http", "image": "Image",
	"utils": "Utils", "yolo": "Yolo", "dsp": "Dsp", "color": "Color", "fem": "Fem", "geo": "Geo",
}

func viewPackage(vm *goja.Runtime, pkg string, instance any, tabName string) *goja.Object {
	original := vm.ToValue(instance).ToObject(vm)
	limited := vm.NewObject()
	for _, name := range original.Keys() {
		value := original.Get(name)
		if _, isFunction := goja.AssertFunction(value); isFunction && !common.ViewFunctionAllowed(pkg, name) {
			_ = limited.Set(name, func(goja.FunctionCall) goja.Value {
				panic(vm.NewTypeError("%s", notInView(pkg, name, tabName)))
			})
			continue
		}
		_ = limited.Set(name, value)
	}
	return limited
}

func notInView(pkg, function, tabName string) string {
	instead := "do it in an Operate tab"
	switch {
	case pkg == "kvStore":
		instead = "use tabStore, the memory of the tab, or write it in an Operate tab"
	case pkg == "fem":
		instead = "a View tab does not calculate: calculate in an Operate tab, and here choose among the results"
	}
	return fmt.Sprintf("%s.%s is not allowed in the View tab %q: %s", pkg, function, tabName, instead)
}
