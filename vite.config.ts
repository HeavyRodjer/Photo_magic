import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { VitePWA } from 'vite-plugin-pwa';

// `--mode lan` (npm run dev:lan / preview:lan) serves over self-signed HTTPS on the local network:
// phones only allow the camera and motion sensors on a secure origin.
// BASE_PATH: sub-path the site is served from (GitHub Pages: "/<repo>/"); "/" locally.
const base = (process.env.BASE_PATH || '/').replace(/\/?$/, '/');

// Production CSP. 'wasm-unsafe-eval': MediaPipe + HEIC decoder. connect-src https: is for the optional AI mode
// (the user may enter any endpoint of their own); nothing else in the app makes external requests (see noTelemetry).
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  "img-src 'self' data: blob:",
  "media-src 'self' blob: mediastream:",
  "connect-src 'self' https: http://localhost:* data: blob:",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
].join('; ');

/** The WASM runtime comes from the installed package, so its version always matches the JS API. */
const mediapipeRuntime = (): Plugin => ({
  name: 'mediapipe-runtime',
  configResolved() {
    mkdirSync('public/mediapipe', { recursive: true });
    for (const f of ['vision_wasm_internal.js', 'vision_wasm_internal.wasm']) {
      const from = `node_modules/@mediapipe/tasks-vision/wasm/${f}`, to = `public/mediapipe/${f}`;
      if (!existsSync(to) || statSync(to).size !== statSync(from).size) copyFileSync(from, to);
    }
  },
});

/** public/licenses.txt: licence texts of everything that is shipped to the browser. */
const licenses = (): Plugin => ({
  name: 'licenses',
  configResolved() {
    const parts = ['react', 'react-dom', 'lucide-react', 'idb-keyval', 'workbox-window', '@fontsource-variable/inter', '@fontsource-variable/jetbrains-mono', 'heic-to', '@mediapipe/tasks-vision'].map((n) => {
      const dir = `node_modules/${n}`, p = JSON.parse(readFileSync(`${dir}/package.json`, 'utf8')) as { version: string; license: string };
      const file = ['LICENSE', 'LICENCE'].map((f) => `${dir}/${f}`).find(existsSync)!;
      return `${n} ${p.version} (${p.license})\nhttps://www.npmjs.com/package/${n}/v/${p.version}\n\n${readFileSync(file, 'utf8').trim()}`;
    });
    parts.unshift(`OpticLab: third-party software

Models in /models (Google MediaPipe, Apache License 2.0, https://storage.googleapis.com/mediapipe-models):
  face.tflite        face_detector/blaze_face_short_range/float16
  objects.tflite     object_detector/efficientdet_lite0/int8
  person-seg.tflite  image_segmenter/selfie_segmenter/float16

heic-to contains libheif and libde265 (LGPL 3.0). It is a separate file (/assets/heic-to-*.js) that can be replaced.

The usage-statistics call of @mediapipe/tasks-vision is removed at build time; full notices are in its npm package (NOTICE).`);
    writeFileSync('public/licenses.txt', parts.join(`\n\n${'-'.repeat(80)}\n\n`) + '\n');
  },
});

/** MediaPipe posts usage counters to Google every minute. This app promises that nothing leaves the device, so that call is cut out. */
const noTelemetry = (): Plugin => ({
  name: 'no-mediapipe-telemetry',
  enforce: 'pre',
  load(id) {
    if (!/tasks-vision[\\/]vision_bundle/.test(id)) return;
    const code = readFileSync(id.split('?')[0], 'utf8').replace(/\/\/# sourceMappingURL.*/, ''); // the package ships no map
    const out = code.replace(/this\.\w+\.send\(\{url:"https:\/\/odml\.pa\.googleapis\.com[^"]*"/, '(()=>{})({url:""');
    if (/odml\.pa\.googleapis|https:\/\/play\.googleapis/.test(out) || out === code) this.error('MediaPipe changed its telemetry code: update noTelemetry in vite.config.ts');
    return { code: out, map: null };
  },
});

export default defineConfig(({ mode }) => ({
  base,
  define: { __APP_VERSION__: JSON.stringify(process.env.npm_package_version ?? '1.0.0'), __BUILD_TIME__: Date.now() },
  plugins: [
    mediapipeRuntime(),
    licenses(),
    noTelemetry(),
    react(),
    {
      name: 'csp',
      apply: 'build',
      transformIndexHtml: () => [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: CSP }, injectTo: 'head-prepend' as const }],
    },
    tailwindcss(),
    ...(mode === 'lan' ? [basicSsl()] : []),
    VitePWA({
      // A new version takes over at once (skipWaiting), so the next start always runs it; the open page is reloaded
      // by PwaPrompt.tsx only when nothing can be lost ('autoUpdate' would reload in the middle of an edit).
      registerType: 'prompt',
      injectRegister: false,
      includeAssets: ['favicon.svg', 'apple-touch-icon-180x180.png'],
      manifest: {
        id: base,
        name: 'OpticLab — Pro Camera',
        short_name: 'OpticLab',
        description: 'Pro camera and photo lab: removes light streaks and glare, locks faces, G7 X style colour. Works offline.',
        lang: 'uk',
        start_url: base,
        scope: base,
        display: 'standalone',
        orientation: 'any',
        background_color: '#000000',
        theme_color: '#000000',
        categories: ['photo', 'utilities'],
        icons: [
          { src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png' },
          { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png' },
          { src: 'maskable-icon-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
        shortcuts: [{ name: 'Library', url: `${base}#/library` }],
      },
      workbox: {
        skipWaiting: true,
        clientsClaim: true,
        globPatterns: ['**/*.{js,css,html,svg,png,ico,woff2,webmanifest}'],
        globIgnores: ['og-image.png', 'mediapipe/**', 'assets/heic-to*'],
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
        cleanupOutdatedCaches: true,
        // Large on-device models: cached on first use (and warmed up when the app is idle, see faceLock.ts).
        runtimeCaching: [
          {
            urlPattern: ({ url, sameOrigin }) => sameOrigin && /\/(models|mediapipe)\/|\/assets\/heic-to/.test(url.pathname),
            // ignoreVary: MediaPipe loads its script with `crossorigin`, and hosts that answer `Vary: Origin` would miss the cache.
            handler: 'CacheFirst',
            options: { cacheName: 'opticlab-models-v1', expiration: { maxEntries: 12 }, matchOptions: { ignoreVary: true }, cacheableResponse: { statuses: [200] } },
          },
        ],
      },
      devOptions: { enabled: false },
    }),
  ],
  // Found up front: otherwise Vite discovers them on first use and reloads the page in the middle of an edit.
  // MediaPipe is served as it is, or `noTelemetry` would not see it in dev.
  optimizeDeps: { include: ['idb-keyval', 'heic-to/csp'], exclude: ['@mediapipe/tasks-vision'] },
  // dev:lan opens the server to the local network: only the code folders are served, nothing else from the project root.
  server: { port: 5173, strictPort: true, fs: { allow: ['index.html', 'src', 'public', 'tests', 'node_modules'] } },
  // .trycloudflare.com: `cloudflared tunnel` gives a phone an HTTPS address for the build on this computer.
  preview: { port: 4173, strictPort: true, allowedHosts: ['.trycloudflare.com'] },
}));
