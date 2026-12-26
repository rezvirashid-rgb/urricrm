import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

const api = `http://localhost:${process.env.PORT || 4000}`;
export default defineConfig({
  root: 'client',
  plugins: [react()],
  resolve: { alias: { shared: path.resolve('shared') } },
  build: { outDir: '../dist', emptyOutDir: true, chunkSizeWarningLimit: 900 },
  server: { port: 5173, fs: { allow: [path.resolve('.')] }, proxy: Object.fromEntries(['/api', '/img', '/static', '/vendor', '/media', '/site', '/crew/', '/ask/', '/share/', '/terms/', '/recheck/', '/lead/', '/join/', '/gift/', '/by/', '/offer/', '/album/', '/i/', '/pay/', '/kit/', '/f/', '/rate/', '/l/', '/t/', '/calendar/', '/webhooks'].map(p => [p, api])) }
});
