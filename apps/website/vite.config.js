import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// The download site shares this repo's React install; output stays outside `dist/`
// so the Electron build never picks it up.
export default defineConfig({
  root: import.meta.dirname,
  base: './',
  plugins: [react()],
  build: {
    outDir: '../../dist-site',
    emptyOutDir: true,
  },
  server: {
    port: 5199,
    fs: { allow: ['../..'] },
  },
})
