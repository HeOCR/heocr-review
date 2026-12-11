// Bundle the frontend (src/web) into public/app.js.
import { copyFile } from "node:fs/promises";
import { build } from "esbuild";

await build({
  entryPoints: ["src/web/main.ts"],
  outfile: "public/app.js",
  bundle: true,
  minify: true,
  sourcemap: "linked",
  format: "iife",
  target: ["es2020", "safari15", "chrome100", "firefox100"],
  legalComments: "none",
  logLevel: "info",
});

// New request paths bypass cached copies of these assets, including caches that ignore query strings.
await Promise.all([
  copyFile("public/app.js", "public/app-v2.js"),
  copyFile("public/css/app.css", "public/css/app-v2.css"),
  copyFile("public/fonts/NotoSerifHebrew-400.woff2", "public/fonts/NotoSerifHebrew-400-v2.woff2"),
]);
