// Build of the portal: static files only (no Node in production, DD-102).
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const root = dirname(fileURLToPath(import.meta.url))

// Which modules the bundle actually contains, written next to dist (not into it: it is not delivered). The licence
// scan (scripts/licenses.mjs) decides from this list which packages are distributed with the product -- by what the
// bundler put in, not by dependencies versus devDependencies (DD-102 note). A module counts when code from it was
// rendered into a chunk, or when it is a stylesheet (their text goes to the CSS file, not into the chunk).
function bundleModules() {
  return {
    name: 'oss911-bundle-modules',
    generateBundle(_options, bundle) {
      const ids = new Set()
      for (const item of Object.values(bundle)) {
        if (item.type !== 'chunk') continue
        for (const [id, info] of Object.entries(item.modules)) {
          if (info.renderedLength > 0 || /\.css($|\?)/.test(id)) ids.add(id)
        }
      }
      const out = join(root, 'build/bundle-modules.json')
      mkdirSync(dirname(out), { recursive: true })
      writeFileSync(out, JSON.stringify([...ids].sort(), null, 1) + '\n')
    },
  }
}

export default defineConfig({
  plugins: [react(), bundleModules()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // No inline script anywhere: the module preload polyfill would be one (script-src 'self')
    modulePreload: { polyfill: false },
    // Fonts and icons as files, never data: URIs (img-src and font-src are 'self' only)
    assetsInlineLimit: 0,
    sourcemap: false,
    chunkSizeWarningLimit: 2048,
  },
})
