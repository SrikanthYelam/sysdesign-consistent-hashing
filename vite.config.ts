import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  build: { target: 'es2022' },
  plugins: [react(), tailwindcss()],
  // Lets the Live cluster mode reach backend/docker-compose.yml from the dev server.
  server: { port: 5180, proxy: { '/api': 'http://localhost:8093' } },
  preview: { port: 5180 },
});
