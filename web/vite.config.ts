/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  build: {
    outDir: "dist",
    // Keep everything same-origin: no inline module preload polyfill fetching anything.
    modulePreload: { polyfill: false },
  },
  server: {
    proxy: { "/api": "http://127.0.0.1:8000" },
  },
  test: {
    environment: "jsdom",
    // Tests read the stylesheet source (`styles.css?raw`) to pin layout rules jsdom cannot compute.
    css: { include: [/styles\.css/] },
    setupFiles: ["./src/setupTests.ts"],
  },
});
