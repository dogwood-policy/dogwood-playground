// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { readFileSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { defineConfig, type Plugin } from "vite";
import { dogwoodWasmBrowser } from "./build-tools/dogwood-wasm-browser.ts";

// GitHub Pages cannot set response headers, so the production page carries its
// own Content-Security-Policy. It is added at build time only: the dev server
// injects inline scripts for hot reload. CodeMirror injects <style> elements,
// hence 'unsafe-inline' for styles (no script is ever inline).
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self'",
  "connect-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

function contentSecurityPolicy(): Plugin {
  return {
    name: "content-security-policy",
    apply: "build",
    transformIndexHtml: () => [
      { tag: "meta", attrs: { "http-equiv": "Content-Security-Policy", content: CSP }, injectTo: "head-prepend" },
    ],
  };
}

// The site redistributes its runtime npm dependencies (the Dogwood engine and
// CodeMirror). Ship their licenses and notices alongside it, read from the
// lockfile's non-dev packages so the list cannot drift from what is bundled.
function thirdPartyNotices(): Plugin {
  return {
    name: "third-party-notices",
    apply: "build",
    generateBundle() {
      const lock = JSON.parse(readFileSync("package-lock.json", "utf8")) as {
        packages: Record<string, { version?: string; license?: string; dev?: boolean }>;
      };
      const sections: string[] = [];
      for (const [path, info] of Object.entries(lock.packages)) {
        if (!path.startsWith("node_modules/") || info.dev) continue;
        const files = readdirSync(path).filter((f) => /^(licen[cs]e|notice|third-party-notices)/i.test(f)).sort();
        if (files.length === 0) throw new Error(`third-party-notices: no license file in ${path}`);
        const body = files.map((f) => readFileSync(join(path, f), "utf8").trim()).join("\n\n");
        sections.push(`${path.slice("node_modules/".length)}@${info.version} (${info.license ?? "see below"})\n\n${body}`);
      }
      if (!existsSync("node_modules/@aws/dogwood-wasm/THIRD-PARTY-NOTICES")) {
        throw new Error("third-party-notices: @aws/dogwood-wasm notices missing");
      }
      const rule = `\n\n${"=".repeat(78)}\n\n`;
      this.emitFile({
        type: "asset",
        fileName: "THIRD-PARTY-NOTICES.txt",
        source: `Dogwood Playground bundles the following packages.${rule}${sections.join(rule)}\n`,
      });
    },
  };
}

export default defineConfig({
  // Relative asset URLs, so the site works under any path (e.g. /dogwood-playground/).
  base: "./",
  plugins: [dogwoodWasmBrowser(), contentSecurityPolicy(), thirdPartyNotices()],
  worker: {
    format: "es",
    plugins: () => [dogwoodWasmBrowser()],
  },
  // The bindings' glue is rewritten by the plugin above; pre-bundling would
  // bypass it.
  optimizeDeps: { exclude: ["@aws/dogwood-wasm"] },
  build: {
    target: "es2022",
    // The engine is one ~10 MB module by nature; don't warn about it.
    chunkSizeWarningLimit: 12_000,
    assetsInlineLimit: (file) => (file.endsWith(".wasm") ? false : undefined),
  },
  // Local development only: loopback, never the network.
  server: { host: "127.0.0.1", port: 5173, strictPort: false },
  preview: { host: "127.0.0.1", port: 4173 },
});
