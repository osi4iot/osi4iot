import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import type { Plugin } from 'vite'

// Decodificadores de geometría/texturas comprimidas (Draco, KTX2/Basis) que usa GLTFLoader.
// Se sirven desde node_modules/three (en desarrollo) y se copian a dist/libs (en build), así siempre
// coinciden con la versión instalada de three.
const threeDecoderDirs: Record<string, string> = {
  'libs/draco/': './node_modules/three/examples/jsm/libs/draco/gltf/',
  'libs/basis/': './node_modules/three/examples/jsm/libs/basis/',
}
function threeDecoders(): Plugin {
  const files = Object.entries(threeDecoderDirs).flatMap(([publicDir, srcDir]) => {
    const dir = fileURLToPath(new URL(srcDir, import.meta.url))
    return readdirSync(dir)
      .filter((name) => name.endsWith('.js') || name.endsWith('.wasm'))
      .map((name) => ({ publicPath: publicDir + name, absPath: dir + name }))
  })
  return {
    name: 'three-decoders',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = (req.url || '').split('?')[0].replace(/^\//, '')
        const file = files.find((f) => f.publicPath === url)
        if (!file) return next()
        res.setHeader('Content-Type', file.publicPath.endsWith('.wasm') ? 'application/wasm' : 'text/javascript')
        res.end(readFileSync(file.absPath))
      })
    },
    generateBundle() {
      for (const f of files) this.emitFile({ type: 'asset', fileName: f.publicPath, source: readFileSync(f.absPath) })
    },
  }
}

// Las fuentes de Excalidraw (paneles Canvas del Viewer) se sirven desde la propia plataforma, no desde un CDN
// (instalaciones sin Internet): de node_modules en desarrollo y copiadas a dist/excalidraw-assets en build. Sin
// Xiaolai (13 MB, solo para chino): esos textos usan la fuente del sistema. El cliente apunta a ellas con
// window.EXCALIDRAW_ASSET_PATH = "/excalidraw-assets/".
const excalidrawFontsDir = fileURLToPath(new URL('./node_modules/@excalidraw/excalidraw/dist/prod/fonts/', import.meta.url))
function excalidrawFonts(): Plugin {
  const files = readdirSync(excalidrawFontsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name !== 'Xiaolai')
    .flatMap((d) =>
      readdirSync(excalidrawFontsDir + d.name)
        .filter((name) => name.endsWith('.woff2'))
        .map((name) => ({ publicPath: `excalidraw-assets/fonts/${d.name}/${name}`, absPath: `${excalidrawFontsDir}${d.name}/${name}` })),
    )
  return {
    name: 'excalidraw-fonts',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = (req.url || '').split('?')[0].replace(/^\//, '')
        const file = files.find((f) => f.publicPath === url)
        if (!file) return next()
        res.setHeader('Content-Type', 'font/woff2')
        res.end(readFileSync(file.absPath))
      })
    },
    generateBundle() {
      for (const f of files) this.emitFile({ type: 'asset', fileName: f.publicPath, source: readFileSync(f.absPath) })
    },
  }
}

// MathLive (the visual editor of formulas) loads its fonts from MathfieldElement.fontsDirectory: they are served at
// /mathlive-assets/fonts/ (canvas/MathFieldEditor.tsx), as Excalidraw's above
const mathliveFontsDir = fileURLToPath(new URL('./node_modules/mathlive/fonts/', import.meta.url))
function mathliveFonts(): Plugin {
  const files = readdirSync(mathliveFontsDir)
    .filter((name) => name.endsWith('.woff2'))
    .map((name) => ({ publicPath: `mathlive-assets/fonts/${name}`, absPath: `${mathliveFontsDir}${name}` }))
  return {
    name: 'mathlive-fonts',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = (req.url || '').split('?')[0].replace(/^\//, '')
        const file = files.find((f) => f.publicPath === url)
        if (!file) return next()
        res.setHeader('Content-Type', 'font/woff2')
        res.end(readFileSync(file.absPath))
      })
    },
    generateBundle() {
      for (const f of files) this.emitFile({ type: 'asset', fileName: f.publicPath, source: readFileSync(f.absPath) })
    },
  }
}

// Vosk (background mode of the chat: ChatAssitant/voskListener.ts): its worker and its WebAssembly, served at /vosk/
// from node_modules, as the decoders above. Its models are in public/vosk/models (fetch_vosk_models.sh).
const voskDir = fileURLToPath(new URL('./node_modules/@lichess-org/vosk-browser/dist/', import.meta.url))
function voskAssets(): Plugin {
  const files = ['vosk.worker.js', 'vosk.wasm'].map((name) => ({ publicPath: `vosk/${name}`, absPath: voskDir + name }))
  return {
    name: 'vosk-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = (req.url || '').split('?')[0].replace(/^\//, '')
        // the models as they are: Vite would send a .tar.gz with "Content-Encoding: gzip" and the browser would
        // uncompress it before the worker extracts it
        const model = url.match(/^vosk\/models\/([\w.-]+\.tar\.gz)$/)
        if (model) {
          const path = fileURLToPath(new URL(`./public/vosk/models/${model[1]}`, import.meta.url))
          if (!existsSync(path)) return next()
          res.setHeader('Content-Type', 'application/octet-stream')
          res.end(readFileSync(path))
          return
        }
        const file = files.find((f) => f.publicPath === url)
        if (!file) return next()
        res.setHeader('Content-Type', file.publicPath.endsWith('.wasm') ? 'application/wasm' : 'text/javascript')
        res.end(readFileSync(file.absPath))
      })
    },
    generateBundle() {
      for (const f of files) this.emitFile({ type: 'asset', fileName: f.publicPath, source: readFileSync(f.absPath) })
    },
  }
}

export default defineConfig({
  plugins: [react(), threeDecoders(), excalidrawFonts(), mathliveFonts(), voskAssets()],
  resolve: {
    alias: [
      // ECharts GL (paneles 3D Surface) importa archivos internos de ECharts y zrender sin ".js"
      // ("echarts/lib/echarts"), y sus exports ("./*": "./*") ya no lo permiten: se les añade la extensión.
      { find: /^(echarts|zrender)\/lib\/(.+?)(?<!\.js)$/, replacement: '$1/lib/$2.js' },
    ],
  },
  define: {
    'process.env': '{}',
    'process.browser': true,
    global: 'globalThis',
  },
})