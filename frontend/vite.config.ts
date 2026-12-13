import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', '')
  return {
    plugins: [react()],
    // Cloud Run serves the site from the subdomain root, so the default
    // base is '/'. The GitHub Pages preview is a project site under
    // /taxi-booking-app/; its build sets VITE_BASE accordingly
    // (npm run build:pages) or asset URLs 404 on the preview.
    base: env.VITE_BASE ?? '/',
    server: {
      port: 5173,
      proxy: {
        // Local dev: forward API calls to the FastAPI backend on :8000.
        '/api': 'http://localhost:8000',
      },
    },
  }
})
