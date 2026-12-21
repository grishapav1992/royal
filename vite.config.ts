import { defineConfig } from 'vite';
import { resolve } from 'node:path';
export default defineConfig({
  build:{rollupOptions:{input:{main:resolve('index.html'),admin:resolve('admin.html'),mail:resolve('mail.html'),legal:resolve('legal.html')}}},
  server: {
    watch:{ignored:['**/module-dist/**','**/module-build/**']},
    proxy: {
      '/api': { target: process.env.ROYAL_DEV_API_URL || 'http://127.0.0.1:2567' },
      '/game-modules': { target: process.env.ROYAL_DEV_API_URL || 'http://127.0.0.1:2567' },
      '/multiplayer': { target: process.env.ROYAL_DEV_API_URL || 'http://127.0.0.1:2567', ws: true, rewrite: path => path.replace(/^\/multiplayer/, '') },
    },
  },
});
