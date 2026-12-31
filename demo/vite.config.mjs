import solid from '@solidjs/vite-plugin'

export default {
  root: 'demo',
  base: './',
  publicDir: false,
  plugins: [solid()],
  build: { modulePreload: false, outDir: 'dist', emptyOutDir: true },
}
