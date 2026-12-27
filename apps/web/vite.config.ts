import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const texturesDir = resolve(__dirname, 'public/textures');

function detectBundledTextureUrl(baseName: string): string | false {
  for (const ext of ['webp', 'jpg', 'png']) {
    if (existsSync(resolve(texturesDir, `${baseName}.${ext}`))) {
      return `/textures/${baseName}.${ext}`;
    }
  }
  return false;
}

const availableTextures = {
  day: detectBundledTextureUrl('earth_day_4k'),
  night: detectBundledTextureUrl('earth_night_4k'),
  clouds: detectBundledTextureUrl('earth_clouds_4k'),
};

function resolveProxyTargets(): { http: string; ws: string } {
  const defaultHttp = 'http://127.0.0.1:3001';
  const defaultWs = 'ws://127.0.0.1:3001';
  const raw = process.env.MERIDIAN_API_UPSTREAM?.trim();
  if (!raw) {
    return { http: defaultHttp, ws: defaultWs };
  }
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { http: defaultHttp, ws: defaultWs };
    }
    const wsProtocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
    return {
      http: parsed.origin,
      ws: `${wsProtocol}//${parsed.host}`,
    };
  } catch {
    return { http: defaultHttp, ws: defaultWs };
  }
}

const proxyTargets = resolveProxyTargets();

export default defineConfig({
  plugins: [react()],
  define: {
    __MERIDIAN_TEXTURES__: JSON.stringify(availableTextures),
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/three/examples/')) return 'vendor-three-addons';
          if (id.includes('node_modules/three/')) return 'vendor-three';
          if (id.includes('node_modules/react/') || id.includes('node_modules/react-dom/')) {
            return 'vendor-react';
          }
          return undefined;
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: proxyTargets.http,
        changeOrigin: true,
      },
      '/ws': {
        target: proxyTargets.ws,
        changeOrigin: true,
        ws: true,
      },
    },
  },
  preview: {
    port: 4173,
    proxy: {
      '/api': {
        target: proxyTargets.http,
        changeOrigin: true,
      },
      '/ws': {
        target: proxyTargets.ws,
        changeOrigin: true,
        ws: true,
      },
    },
  },
});
