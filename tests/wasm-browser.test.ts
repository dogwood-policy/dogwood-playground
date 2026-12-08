// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// The browser rewrite of the installed @aws/dogwood-wasm glue must convert
// cleanly, and the converted module must actually work: here it is executed
// as an ES module with `fetch` served from the package's own .wasm file.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { toBrowserModule } from "../build-tools/dogwood-wasm-browser.ts";

const entry = createRequire(import.meta.url).resolve("@aws/dogwood-wasm");

test("the published glue converts to a browser ES module", async () => {
  const out = toBrowserModule(await readFile(entry, "utf8"));
  assert.doesNotMatch(out, /require\(|__dirname|^exports\./m);
  assert.match(out, /globalThis\.__DOGWOOD_WASM_URL__/);
  assert.match(out, /export \{[^}]*\bDogwoodAuthorizer\b[^}]*\};\s*$/);
});

test("the converted module loads the wasm via fetch and evaluates", async () => {
  const dir = await mkdtemp(join(tmpdir(), "dw-browser-"));
  const wasmPath = join(dirname(entry), "dogwood_wasm_bg.wasm");
  const realFetch = globalThis.fetch;
  try {
    const code = toBrowserModule(await readFile(entry, "utf8"));
    (globalThis as { __DOGWOOD_WASM_URL__?: string }).__DOGWOOD_WASM_URL__ = pathToFileURL(wasmPath).href;
    const file = join(dir, "dogwood.mjs");
    await writeFile(file, code);
    globalThis.fetch = (async (url: string | URL) => {
      assert.equal(String(url), pathToFileURL(wasmPath).href);
      return new Response(await readFile(wasmPath), { headers: { "content-type": "application/wasm" } });
    }) as typeof fetch;
    const dw = (await import(pathToFileURL(file).href)) as typeof import("@aws/dogwood-wasm");
    const schema = `namespace N { entity U; entity G; action "A" appliesTo { principal: [U], resource: [G] }; }`;
    const policy = `permit(principal, action == N::Action::"A", resource);`;
    assert.equal(dw.validate(policy, schema).passed, true);
    const auth = new dw.DogwoodAuthorizer(policy, schema);
    try {
      const d = auth.isAuthorized({
        action: "N::Action::A",
        kind: "request",
        timestamp: 1,
        principal: { type: "N::U", id: "u" },
        resource: { type: "N::G", id: "g" },
      });
      assert.equal(d?.allowed, true);
    } finally {
      auth.free();
    }
  } finally {
    globalThis.fetch = realFetch;
    await rm(dir, { recursive: true, force: true });
  }
});

test("the Content-Security-Policy is strict", async () => {
  const { CSP_DIRECTIVES } = await import("../build-tools/csp.ts");
  const map = new Map(CSP_DIRECTIVES.map(([name, ...values]) => [name, values]));
  assert.deepEqual(map.get("default-src"), ["'none'"]);
  assert.deepEqual(map.get("object-src"), ["'none'"]);
  assert.deepEqual(map.get("base-uri"), ["'none'"]);
  assert.deepEqual(map.get("form-action"), ["'none'"]);
  assert.ok(map.has("upgrade-insecure-requests"));
  for (const [name, ...values] of CSP_DIRECTIVES) {
    assert.ok(!values.includes("'unsafe-eval'"), `${name}: no 'unsafe-eval'`);
    assert.ok(!values.includes("'strict-dynamic'"), `${name}: no 'strict-dynamic'`);
    if (name !== "style-src") assert.ok(!values.includes("'unsafe-inline'"), `${name}: 'unsafe-inline' only in style-src`);
    for (const v of values) {
      assert.ok(!v.includes("*"), `${name}: no wildcards`);
      assert.ok(!/^http:/.test(v), `${name}: no plain-http sources`);
    }
  }
  for (const v of map.get("script-src") ?? []) assert.ok(!["data:", "blob:"].includes(v), "script-src: no data:/blob:");
  // Only first-party sources (no third-party domains).
  for (const [, ...values] of CSP_DIRECTIVES) for (const v of values) assert.match(v, /^('[a-z-]+'|data:|blob:)$/);
});
