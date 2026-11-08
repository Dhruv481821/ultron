import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function findApiToken(): string | undefined {
  const candidates = [
    process.env.ULTRON_API_TOKEN_PATH,
    resolve(process.cwd(), 'data/api-token'),
    resolve(process.cwd(), '../data/api-token'),
    resolve(process.cwd(), '../../data/api-token'),
    resolve(process.cwd(), '../api/data/api-token'),
    resolve(process.cwd(), 'apps/api/data/api-token')
  ].filter(Boolean) as string[];

  for (const path of candidates) {
    if (existsSync(path)) {
      try {
        const token = readFileSync(path, 'utf8').trim();
        if (token.length > 0) return token;
      } catch {
        // ignore read failures
      }
    }
  }

  return undefined;
}

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3000',
        changeOrigin: true,
        timeout: 120000,
        rewrite: (path) => path.replace(/^\/api/, ''),
        configure: (proxy) => {
          proxy.on('proxyReq', (proxyReq) => {
            const token = findApiToken();
            const existing = proxyReq.getHeader('authorization') as string | undefined;
            const isEmptyOrMalformed =
              !existing ||
              existing.trim() === '' ||
              /^Bearer\s*$/i.test(existing.trim()) ||
              /^Bearer\s+undefined$/i.test(existing.trim());

            if (token && isEmptyOrMalformed) {
              proxyReq.setHeader('authorization', `Bearer ${token}`);
            }
          });
        }
      }
    }
  },
  test: { environment: 'jsdom', include: ['src/**/*.test.tsx'] }
});
