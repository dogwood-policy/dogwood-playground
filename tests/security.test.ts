// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// Security properties that hold without a browser: share links are bounded
// and strictly shape-checked, an invalid policy is never run, and the source
// never turns a string into HTML. The browser-level properties (framing, text
// rendering, the evaluation time limit, same-origin requests) are covered by
// tests/e2e/.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { evaluate, type DogwoodModule } from "../src/engine/core.ts";
import { EXAMPLES, workspaceFor } from "../src/examples/index.ts";
import { decodeWorkspace } from "../src/ui/share.ts";

const dw = createRequire(import.meta.url)("@aws/dogwood-wasm") as DogwoodModule;

const MAX_INFLATED_BYTES = 2 * 1024 * 1024;
const MAX_EVENTS = 2000;

async function deflate(bytes: Uint8Array): Promise<Buffer> {
  const out = await new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer();
  return Buffer.from(out);
}

/** A `#s=` link carrying exactly these bytes once inflated. */
async function linkOfBytes(bytes: Uint8Array): Promise<string> {
  return `#s=${(await deflate(bytes)).toString("base64url")}`;
}

const linkOf = (payload: unknown) => linkOfBytes(new TextEncoder().encode(JSON.stringify(payload)));

const ex = EXAMPLES[0];
const base = { v: 1, schema: ex.schema, policy: ex.policy, events: [] as unknown[] };
const event = { action: "Drupe::Action::Read", kind: "request", timestamp: 0 };

/** A payload whose JSON is exactly `size` bytes, padded in the policy. */
function payloadOfSize(size: number): object {
  const empty = JSON.stringify({ ...base, policy: "" }).length;
  return { ...base, policy: "x".repeat(size - empty) };
}

// ── Share links: size and count limits ─────────────────────────────────

test("a share link exactly at the inflated size limit is accepted", async () => {
  const payload = payloadOfSize(MAX_INFLATED_BYTES);
  assert.equal(JSON.stringify(payload).length, MAX_INFLATED_BYTES);
  const ws = await decodeWorkspace(await linkOf(payload));
  assert.equal(ws.policy.length, (payload as { policy: string }).policy.length);
});

test("a share link one byte over the inflated size limit is rejected", async () => {
  await assert.rejects(decodeWorkspace(await linkOf(payloadOfSize(MAX_INFLATED_BYTES + 1))), /too large/);
});

test("a decompression bomb is cut off at the size limit", async () => {
  // 256 MB of zeros deflates to about 250 KB; inflating must stop at 2 MB.
  const link = await linkOfBytes(new Uint8Array(256 * 1024 * 1024));
  assert.ok(link.length < 1024 * 1024, "the bomb itself is small");
  const started = performance.now();
  await assert.rejects(decodeWorkspace(link), /too large/);
  assert.ok(performance.now() - started < 5000, "rejected without inflating the whole stream");
});

test(`a share link with exactly ${MAX_EVENTS} events is accepted`, async () => {
  const events = Array.from({ length: MAX_EVENTS }, (_, i) => ({ ...event, timestamp: i }));
  const ws = await decodeWorkspace(await linkOf({ ...base, events }));
  assert.equal(ws.events.length, MAX_EVENTS);
});

test(`a share link with ${MAX_EVENTS + 1} events is rejected`, async () => {
  const events = Array.from({ length: MAX_EVENTS + 1 }, (_, i) => ({ ...event, timestamp: i }));
  await assert.rejects(decodeWorkspace(await linkOf({ ...base, events })), /too many events/);
});

// ── Share links: shape checks ──────────────────────────────────────────

test("a well-formed share link round-trips its fields", async () => {
  const full = { ...event, principal: 'Drupe::OAuthUser::"alice"', resource: 'Drupe::Gateway::"gw1"', input: { user: "alice" }, output: { ok: "true" } };
  const ws = await decodeWorkspace(await linkOf({ ...base, events: [full] }));
  const [e] = ws.events;
  assert.equal(e.action, full.action);
  assert.equal(e.principal, full.principal);
  assert.deepEqual(e.input, [{ key: "user", value: "alice" }]);
  assert.deepEqual(e.output, [{ key: "ok", value: "true" }]);
});

const malformedEvents: [string, unknown][] = [
  ["a non-object event", "Drupe::Action::Read"],
  ["a null event", null],
  ["a missing action", { kind: "request", timestamp: 0 }],
  ["a non-string action", { ...event, action: 42 }],
  ["a missing kind", { action: event.action, timestamp: 0 }],
  ["a fractional timestamp", { ...event, timestamp: 1.5 }],
  ["a string timestamp", { ...event, timestamp: "1" }],
  ["an unsafe-integer timestamp", { ...event, timestamp: 2 ** 53 }],
  ["a non-string principal", { ...event, principal: { type: "User", id: "alice" } }],
  ["a non-string resource", { ...event, resource: 1 }],
  ["an input that is an array", { ...event, input: ["user", "alice"] }],
  ["an input with a non-string value", { ...event, input: { amount: 5 } }],
  ["an output with a nested object", { ...event, output: { result: { ok: true } } }],
];

for (const [what, bad] of malformedEvents) {
  test(`a share link with ${what} is rejected`, async () => {
    await assert.rejects(decodeWorkspace(await linkOf({ ...base, events: [event, bad] })), /bad event/);
  });
}

const malformedPayloads: [string, unknown][] = [
  ["an unknown version", { ...base, v: 2 }],
  ["no version", { schema: base.schema, policy: base.policy, events: [] }],
  ["a non-string schema", { ...base, schema: { namespace: "Drupe" } }],
  ["a non-string policy", { ...base, policy: ["permit(principal, action, resource);"] }],
  ["events that are not an array", { ...base, events: { 0: event } }],
  ["a JSON array", [base]],
  ["a JSON string", "not a workspace"],
];

for (const [what, bad] of malformedPayloads) {
  test(`a share link with ${what} is rejected`, async () => {
    await assert.rejects(decodeWorkspace(await linkOf(bad)));
  });
}

test("a share link that is not valid UTF-8 is rejected", async () => {
  await assert.rejects(decodeWorkspace(await linkOfBytes(Uint8Array.of(0x7b, 0xff, 0xfe, 0x7d))));
});

test("a share link that is not JSON is rejected", async () => {
  await assert.rejects(decodeWorkspace(await linkOfBytes(new TextEncoder().encode("permit(principal, action, resource);"))));
});

test("a share link that is not valid base64url is rejected", async () => {
  await assert.rejects(decodeWorkspace("#s=!!not*base64!!"));
});

test("a share link that is not a deflate stream is rejected", async () => {
  await assert.rejects(decodeWorkspace(`#s=${Buffer.from("just some text").toString("base64url")}`));
});

// ── Fail closed ────────────────────────────────────────────────────────

test("an invalid policy is never run, even when a run is requested", () => {
  const ws = workspaceFor(ex);
  const request = { schema: ws.schema, policy: `${ws.policy}\npermit(`, events: ws.events, providers: ws.providers, run: true };
  const response = evaluate(dw, request);
  assert.equal(response.analysis.valid, false);
  assert.equal(response.run, null);
});

test("an invalid schema means nothing is run", () => {
  const ws = workspaceFor(ex);
  const request = { schema: `${ws.schema}\nnamespace {`, policy: ws.policy, events: ws.events, providers: ws.providers, run: true };
  assert.equal(evaluate(dw, request).run, null);
});

test("a valid policy is run only when a run is requested", () => {
  const ws = workspaceFor(ex);
  const request = { schema: ws.schema, policy: ws.policy, events: ws.events, providers: ws.providers, run: true };
  const ran = evaluate(dw, request);
  assert.equal(ran.analysis.valid, true);
  assert.equal(ran.run?.outcomes.length, ws.events.length);
  assert.equal(evaluate(dw, { ...request, run: false }).run, null);
});

test("a cached analysis that is invalid also prevents the run", () => {
  const ws = workspaceFor(ex);
  const request = { schema: ws.schema, policy: ws.policy, events: ws.events, providers: ws.providers, run: true };
  const invalid = evaluate(dw, { ...request, policy: "permit(" }).analysis;
  assert.equal(evaluate(dw, request, invalid).run, null);
});

// ── No HTML sinks ──────────────────────────────────────────────────────

async function sourceFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await sourceFiles(path)));
    else if (/\.(ts|js)$/.test(entry.name)) out.push(path);
  }
  return out;
}

test("no source file turns a string into HTML", async () => {
  // Every DOM node is built with createElement and text nodes (src/ui/dom.ts).
  const sinks = /\b(innerHTML|outerHTML|insertAdjacentHTML|createContextualFragment|parseFromString|srcdoc)\b|document\.write|\beval\s*\(|new\s+Function\s*\(/;
  const files = await sourceFiles(new URL("../src", import.meta.url).pathname);
  assert.ok(files.length > 10, "found the sources");
  for (const file of files) {
    (await readFile(file, "utf8")).split("\n").forEach((line, i) => {
      assert.doesNotMatch(line, sinks, `${file}:${i + 1}`);
    });
  }
});
