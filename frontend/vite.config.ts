/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The backend (FastAPI) runs on 127.0.0.1:8000; the dev server proxies /api to it.
// FACTORYFLOW_API and FACTORYFLOW_WEB_PORT override both, e.g. when a second dev setup runs beside the first.
const env = (globalThis as unknown as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};

export default defineConfig({
  plugins: [react()],
  server: {
    port: Number(env.FACTORYFLOW_WEB_PORT ?? 5173),
    strictPort: true,
    proxy: { "/factoryflow-v1": env.FACTORYFLOW_API ?? "http://127.0.0.1:8000", "/api": env.FACTORYFLOW_API ?? "http://127.0.0.1:8000" },
  },
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}"],
  },
});
