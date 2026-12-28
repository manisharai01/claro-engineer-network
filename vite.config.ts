import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, proxy: { '/api': { target: 'http://localhost:3400', changeOrigin: false } } },
  build: { target: 'es2022' },
  test: { include: ['tests/**/*.test.ts'], testTimeout: 20_000, pool: 'threads' },
})
