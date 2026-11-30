// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// Shareable links: the whole workspace, deflated and base64url-encoded into
// the URL fragment (`#s=…`). Fragments never reach the server, so a shared
// policy stays between the people who exchange the link. Incoming links are
// untrusted: size-capped while inflating and strictly shape-checked.
//
// Information providers are code, so a link never carries them: it names the
// bundled example whose providers the workspace uses, and opening the link
// loads that example's declarations. A link cannot make anyone run code.

import { exampleById, fromRawEvent, providersOf, toRawEvent, type RawEvent } from "../examples/index.ts";
import type { Workspace } from "../engine/types.ts";

const PREFIX = "s=";
const MAX_INFLATED_BYTES = 2 * 1024 * 1024;
const MAX_EVENTS = 2000;

interface Shared {
  v: 1;
  schema: string;
  policy: string;
  events: RawEvent[];
  /** Id of the bundled example whose information providers are in use. */
  providers?: string;
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): Uint8Array {
  const b64 = text.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function pipe(bytes: Uint8Array, stream: CompressionStream | DecompressionStream, limit = Infinity): Promise<Uint8Array> {
  const reader = new Blob([bytes as BlobPart]).stream().pipeThrough(stream).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limit) {
      await reader.cancel();
      throw new Error("shared workspace is too large");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

export async function encodeWorkspace(ws: Workspace): Promise<string> {
  const payload: Shared = { v: 1, schema: ws.schema, policy: ws.policy, events: ws.events.map(toRawEvent) };
  if (ws.providersFrom) payload.providers = ws.providersFrom;
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  return PREFIX + toBase64Url(await pipe(bytes, new CompressionStream("deflate-raw")));
}

const isString = (v: unknown): v is string => typeof v === "string";
const isStringRecord = (v: unknown): v is Record<string, string> =>
  typeof v === "object" && v !== null && !Array.isArray(v) && Object.values(v).every(isString);

function checkEvent(e: unknown): RawEvent {
  if (typeof e !== "object" || e === null) throw new Error("bad event");
  const r = e as Record<string, unknown>;
  if (!isString(r.action) || !isString(r.kind) || !Number.isSafeInteger(r.timestamp)) throw new Error("bad event");
  for (const k of ["principal", "resource"] as const) if (r[k] !== undefined && !isString(r[k])) throw new Error("bad event");
  for (const k of ["input", "output"] as const) if (r[k] !== undefined && !isStringRecord(r[k])) throw new Error("bad event");
  return {
    action: r.action,
    kind: r.kind,
    timestamp: r.timestamp as number,
    principal: r.principal as string | undefined,
    resource: r.resource as string | undefined,
    input: r.input as Record<string, string> | undefined,
    output: r.output as Record<string, string> | undefined,
  };
}

export function isSharedHash(hash: string): boolean {
  return hash.replace(/^#/, "").startsWith(PREFIX);
}

/** Decode a `#s=…` fragment. Throws on anything malformed. */
export async function decodeWorkspace(hash: string): Promise<Workspace> {
  const encoded = hash.replace(/^#/, "").slice(PREFIX.length);
  const inflated = await pipe(fromBase64Url(encoded), new DecompressionStream("deflate-raw"), MAX_INFLATED_BYTES);
  const data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(inflated)) as Partial<Shared>;
  if (data.v !== 1 || !isString(data.schema) || !isString(data.policy) || !Array.isArray(data.events)) {
    throw new Error("not a playground link");
  }
  if (data.events.length > MAX_EVENTS) throw new Error("too many events");
  let providers = providersOf(undefined);
  if (data.providers !== undefined) {
    const example = isString(data.providers) ? exampleById(data.providers) : undefined;
    if (!example?.providers) throw new Error("unknown information providers");
    providers = providersOf(example);
  }
  return {
    schema: data.schema,
    policy: data.policy,
    events: data.events.map(checkEvent).map(fromRawEvent),
    ...providers,
  };
}
