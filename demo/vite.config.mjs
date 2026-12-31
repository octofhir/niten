import { existsSync, readFileSync } from 'node:fs'
import solid from '@solidjs/vite-plugin'

const preview = 'demo/preview.json'
export default {
  define: { __NITEN_PREVIEW__: existsSync(preview) ? readFileSync(preview, 'utf8') : 'null' },
  root: 'demo',
  base: './',
  publicDir: false,
  plugins: [solid()],
  build: { modulePreload: false, outDir: 'dist', emptyOutDir: true },
}
