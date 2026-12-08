// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// Lets the browser load the published `@aws/dogwood-wasm` package unchanged.
//
// The npm package is a wasm-pack `--target nodejs` build: CommonJS `exports`,
// and a loader that reads the `.wasm` next to it with `require('fs')`. Neither
// exists in a browser. Rather than rebuilding the bindings from source (and
// drifting from what npm ships), this rewrites only that glue at bundle time:
//
//   * the synchronous `fs` read becomes an async `fetch` + compile of the very
//     same `dogwood_wasm_bg.wasm`, from the absolute URL (or promise of
//     one) the host puts in `globalThis.__DOGWOOD_WASM_URL__` before the
//     module runs (the worker runs from a blob: URL, so a module-relative URL
//     cannot work); and
//   * `exports.X = X;` lines become one ES `export { … }` statement.
//
// The generated binding code itself (every wasm-bindgen shim) is untouched.
// The rewrite is strict: if a future release changes the glue shape, the build
// fails loudly instead of shipping a half-converted module.

import type { Plugin } from "vite";

/** Matches the package's entry module, wherever npm installed it. */
const ENTRY = /[\\/]@aws[\\/]dogwood-wasm[\\/]dogwood_wasm\.js$/;

const NODE_LOADER =
  /const wasmPath = `\$\{__dirname\}\/dogwood_wasm_bg\.wasm`;\r?\nconst wasmBytes = require\('fs'\)\.readFileSync\(wasmPath\);\r?\nconst wasmModule = new WebAssembly\.Module\(wasmBytes\);/;

const EXPORT_LINE = /^exports\.([A-Za-z_$][\w$]*) = ([A-Za-z_$][\w$]*);[ \t]*$/gm;

/** Exports the playground relies on; their absence means the glue changed. */
const REQUIRED_EXPORTS = ["DogwoodAuthorizer", "validate", "explain", "lower", "checkActionSchema", "checkParse"];

const BROWSER_LOADER = `const wasmModule = await (async () => {
  const url = await globalThis.__DOGWOOD_WASM_URL__;
  if (typeof url !== "string") throw new Error("Dogwood engine URL not configured");
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(\`could not download the Dogwood engine (HTTP \${response.status})\`);
  }
  const type = response.headers.get("content-type") ?? "";
  if (typeof WebAssembly.compileStreaming === "function" && type.startsWith("application/wasm")) {
    return WebAssembly.compileStreaming(response);
  }
  return WebAssembly.compile(await response.arrayBuffer());
})();`;

/** Rewrite the nodejs-target glue into a browser ES module. Pure; throws on an unexpected shape. */
export function toBrowserModule(source: string): string {
  if (!NODE_LOADER.test(source)) {
    throw new Error(
      "dogwood-wasm-browser: the @aws/dogwood-wasm loader no longer matches the expected " +
        "wasm-pack nodejs shape; update build-tools/dogwood-wasm-browser.ts for this release.",
    );
  }
  let code = source.replace(NODE_LOADER, BROWSER_LOADER);

  const exported: string[] = [];
  code = code.replace(EXPORT_LINE, (_line, name: string, local: string) => {
    exported.push(name === local ? name : `${local} as ${name}`);
    return "";
  });
  const names = new Set(exported.map((e) => e.split(" as ").pop()));
  const missing = REQUIRED_EXPORTS.filter((n) => !names.has(n));
  if (missing.length > 0) {
    throw new Error(`dogwood-wasm-browser: expected exports not found: ${missing.join(", ")}`);
  }

  // Anything Node-specific left over would fail at runtime in the browser.
  const leftovers = [/\brequire\s*\(/, /\b__dirname\b/, /\bmodule\.exports\b/, /^\s*exports\./m];
  for (const pattern of leftovers) {
    if (pattern.test(code)) {
      throw new Error(`dogwood-wasm-browser: unconverted Node construct ${pattern} in @aws/dogwood-wasm`);
    }
  }

  return `${code}\nexport { ${exported.join(", ")} };\n`;
}

/** Vite plugin applying {@link toBrowserModule} to the package entry. */
export function dogwoodWasmBrowser(): Plugin {
  return {
    name: "dogwood-wasm-browser",
    enforce: "pre",
    transform(code, id) {
      if (!ENTRY.test(id.split("?")[0])) return null;
      return { code: toBrowserModule(code), map: null };
    },
  };
}
