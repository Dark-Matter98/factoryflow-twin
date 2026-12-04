import { cpSync } from "node:fs";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  base: "./",
  publicDir: false,
  build: { outDir: "../studio", emptyOutDir: true, license: { fileName: "licenses.md" } },
  plugins: [react(), {
    name: "portfolio-edition",
    transformIndexHtml: {
      order: "pre",
      handler: html => html.replace(/\r\n/g, "\n").replace("/src/main.tsx", "/src/portfolio/main.tsx"),
    },
    closeBundle() {
      cpSync("public/studio-images", "../studio/studio-images", { recursive: true });
      cpSync("public/ramp-review", "../demo", { recursive: true });
    },
  }],
});
