package function_library

import (
	"github.com/dop251/goja"

	"pipelines/common"
	"pipelines/logger"
)

// GetJSFunctions are the globals of the scripts of a node. viewTab: the name of its tab, if it is of class View, whose
// scripts have a library with limits (view_tab.go); "" in an Operate tab.
func GetJSFunctions(vm *goja.Runtime, node common.Node, fm common.Manager, log *logger.Logger, viewTab string) []common.JSFunction {
	if viewTab != "" {
		library := viewLibrary(vm, newGolang(node, fm, log), viewTab)
		return []common.JSFunction{{Name: "Go", Func: func() *goja.Object { return library }}}
	}
	return []common.JSFunction{
		{
			Name: "Go",
			Func: func() *Golang {
				return newGolang(node, fm, log)
			},
		},
	}
}

type Golang struct {
	node common.Node
	log  *logger.Logger
	fm   common.Manager
}

func newGolang(node common.Node, fm common.Manager, log *logger.Logger) *Golang {
	return &Golang{
		node: node,
		log:  log,
		fm:   fm,
	}
}

func (g *Golang) Logger() *NodeLogger {
	return newLogger(g.node)
}

func (g *Golang) Time() *Time {
	return NewTime(g.node)
}

func (g *Golang) KvStore() *KvStore {
	return NewKvStore(g.node, g.fm, g.log)
}

func (g *Golang) TabStore() *TabStore {
	return NewTabStore(g.node, g.fm, g.log)
}

func (g *Golang) Http() *Http {
	return NewHttp(g.node, g.fm, g.log)
}

func (g *Golang) Image() *Image {
	return NewImage(g.node)
}

func (g *Golang) Utils() *Utils {
	return NewUtils(g.node, g.fm)
}

func (g *Golang) Yolo() *Yolo {
	return NewYolo(g.node, g.log)
}

func (g *Golang) Dsp() *Dsp {
	return NewDsp(g.node, g.log)
}

func (g *Golang) Color() *Color {
	return NewColor(g.node)
}

func (g *Golang) Fem() *Fem {
	return NewFem(g.node, g.fm)
}

func (g *Golang) Geo() *Geo {
	return NewGeo(g.node, g.fm)
}

func (g *Golang) All() map[string]interface{} {
	utils := NewUtils(g.node, g.fm)
	log := newLogger(g.node)
	time := NewTime(g.node)
	kvStore := NewKvStore(g.node, g.fm, g.log)
	tabStore := NewTabStore(g.node, g.fm, g.log)
	image := NewImage(g.node)
	http := NewHttp(g.node, g.fm, g.log)
	dsp := NewDsp(g.node, g.log)
	yolo := NewYolo(g.node, g.log)
	fem := NewFem(g.node, g.fm)
	color := NewColor(g.node)
	geo := NewGeo(g.node, g.fm)
	instanceMap := map[string]interface{}{
		"log":      log,
		"utils":    utils,
		"time":     time,
		"kvStore":  kvStore,
		"tabStore": tabStore,
		"image":    image,
		"http":     http,
		"dsp":      dsp,
		"yolo":     yolo,
		"fem":      fem,
		"color":    color,
		"geo":      geo,
	}
	return instanceMap
}
