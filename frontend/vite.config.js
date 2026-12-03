import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const backendProxyTarget = process.env.AGRIRENT_BACKEND_ORIGIN || 'http://127.0.0.1:8000'
const frontendHost = process.env.AGRIRENT_FRONTEND_BIND_HOST || '0.0.0.0'
const frontendPort = Number(process.env.AGRIRENT_FRONTEND_PORT || 5173)

export default defineConfig({
  plugins: [react()],
  server: {
    host: frontendHost,
    port: frontendPort,
    strictPort: true,
    // Keep Vite's DNS-rebinding protections; allow the Arena preview host suffix.
    allowedHosts: ['.e2b.app'],
    proxy: {
      '/api': {
        target: backendProxyTarget,
        changeOrigin: true
      }
    }
  }
})
