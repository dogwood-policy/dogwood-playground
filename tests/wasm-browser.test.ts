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
  assert.match(out, /^import __dogwoodWasmUrl from "\.\/dogwood_wasm_bg\.wasm\?url";/);
  assert.match(out, /export \{[^}]*\bDogwoodAuthorizer\b[^}]*\};\s*$/);
});

test("the converted module loads the wasm via fetch and evaluates", async () => {
  const dir = await mkdtemp(join(tmpdir(), "dw-browser-"));
  const wasmPath = join(dirname(entry), "dogwood_wasm_bg.wasm");
  const realFetch = globalThis.fetch;
  try {
    const code = toBrowserModule(await readFile(entry, "utf8")).replace(
      'import __dogwoodWasmUrl from "./dogwood_wasm_bg.wasm?url";',
      `const __dogwoodWasmUrl = ${JSON.stringify(pathToFileURL(wasmPath).href)};`,
    );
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
