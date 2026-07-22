/// <reference types="vitest" />
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Ben Richardson — https://benrichardson.dev
// Additional terms under AGPL-3.0 section 7(b) apply; see ADDITIONAL-TERMS.md.
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  base: '/',
  plugins: [
    VitePWA({
      registerType: 'autoUpdate',
      // An external registration script, so the CSP never needs 'unsafe-inline'
      // in script-src.
      injectRegister: 'script-defer',
      includeAssets: ['favicon.svg', 'robots.txt'],
      manifest: {
        name: 'Meshprep — 3D model inspector',
        short_name: 'Meshprep',
        description:
          'Check a 3D model before you print it — size, volume, holes and non-manifold edges — without uploading the file.',
        theme_color: '#0c0e12',
        background_color: '#0c0e12',
        display: 'standalone',
        start_url: '/',
        icons: [{ src: 'favicon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,ico,woff2}'],
        // Big meshes are user data, never cached; the shell is small.
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
        cleanupOutdatedCaches: true,
      },
    }),
  ],
  build: {
    target: 'es2022',
    sourcemap: true,
  },
  worker: {
    format: 'es',
  },
  test: {
    environment: 'jsdom',
    globals: true,
    include: ['tests/**/*.test.ts'],
  },
});
