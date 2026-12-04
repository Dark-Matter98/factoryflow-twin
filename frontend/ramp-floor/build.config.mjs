import { readFileSync } from "node:fs";

const license = readFileSync(new URL("../node_modules/three/LICENSE", import.meta.url), "utf8");

export default {
  input: "ramp-floor/view.js",
  output: {
    file: "public/ramp-review/floor.bundle.js",
    format: "iife",
    name: "RampFloor",
    minify: true,
    banner: "/*! Bundled Three.js\n" + license + "\n*/",
  },
};
