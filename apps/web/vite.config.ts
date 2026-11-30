import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const API = 'http://localhost:3001'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    // In dev the browser only talks to Vite (:5173); Vite forwards these to the Fastify server.
    // Same origin = cookies just work, no CORS setup needed.
    proxy: {
      '/api': API,
      '/auth': API,
      '/ws': { target: API, ws: true },
    },
  },
})
