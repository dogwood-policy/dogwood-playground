// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// Smoke test of a published playground, as an anonymous client sees it:
//
//   * the page loads and its first <head> element is exactly the site's
//     Content-Security-Policy (build-tools/csp.ts);
//   * the page's bundle and the Dogwood engine it references are served, the
//     engine as application/wasm.
//
// Run after every deployment and daily (.github/workflows/pages.yml,
// canary.yml), and by the end-to-end tests against the local build. Needs
// only Node.js: no dependencies.
//
//   node build-tools/smoke.ts https://example.github.io/dogwood-playground/

import { CSP } from "./csp.ts";

async function get(url: URL): Promise<Response> {
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response;
}

function decodeAttribute(value: string): string {
  return value
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

/** Throws with a description of the first check that fails. */
export async function smoke(base: string, log: (line: string) => void = () => {}): Promise<void> {
  const root = new URL(base.endsWith("/") ? base : `${base}/`);
  const html = await (await get(root)).text();
  if (!html.includes("<title>Dogwood Playground</title>")) throw new Error("the page is not the Dogwood Playground");
  log(`page: ${root}`);

  const first = /<head>\s*(<[^>]*>)/i.exec(html)?.[1] ?? "";
  const csp = /^<meta http-equiv="Content-Security-Policy" content="([^"]*)"\s*\/?>$/i.exec(first);
  if (!csp) throw new Error(`the first <head> element is not the Content-Security-Policy: ${first.slice(0, 120)}`);
  if (decodeAttribute(csp[1]) !== CSP) throw new Error(`the published Content-Security-Policy differs from build-tools/csp.ts: ${decodeAttribute(csp[1])}`);
  log("content-security-policy: as in build-tools/csp.ts");

  const script = /<script type="module" crossorigin src="([^"]+\.js)"><\/script>/.exec(html)?.[1];
  if (!script) throw new Error("the page references no module script");
  const bundleUrl = new URL(script, root);
  const bundle = await get(bundleUrl);
  if (!/javascript/.test(bundle.headers.get("content-type") ?? "")) throw new Error(`${bundleUrl}: not served as JavaScript`);
  const wasm = /dogwood_wasm_bg-[\w-]+\.wasm/.exec(await bundle.text())?.[0];
  if (!wasm) throw new Error("the bundle references no Dogwood engine");
  log(`bundle: ${bundleUrl}`);

  const wasmUrl = new URL(wasm, bundleUrl);
  const engine = await get(wasmUrl);
  const type = engine.headers.get("content-type") ?? "";
  await engine.body?.cancel();
  if (!/^application\/wasm\b/.test(type)) throw new Error(`${wasmUrl}: served as ${type || "no content type"}, not application/wasm`);
  log(`engine: ${wasmUrl}`);
}

if (import.meta.main) {
  const url = process.argv[2];
  if (!url) {
    console.error("usage: node build-tools/smoke.ts <site URL>");
    process.exit(2);
  }
  try {
    await smoke(url, console.log);
    console.log("smoke test passed");
  } catch (error) {
    console.error(`smoke test failed: ${(error as Error).message}`);
    process.exit(1);
  }
}
