// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// Dedicated worker hosting the Dogwood engine, so compiling the ~10 MB module
// and evaluating user-authored policies never blocks the page, and a runaway
// or trapped evaluation can be discarded by terminating the worker.

// Must come first: sets up the engine URL the bindings' loader awaits.
import "./worker-init.ts";
import * as dwModule from "@aws/dogwood-wasm";
import { analyze, runTrace, type DogwoodModule } from "./core.ts";
import type { Analysis, EvaluateRequest, EvaluateResponse } from "./types.ts";

/** The first message: where to fetch the engine's .wasm from (absolute URL). */
export type WorkerInit = { type: "init"; wasmUrl: string };
export type WorkerRequest = { id: number; request: EvaluateRequest };
export type WorkerReply =
  | { type: "ready" }
  | { id: number; ok: true; response: EvaluateResponse }
  | { id: number; ok: false; error: string };

const scope = self as unknown as {
  postMessage(message: WorkerReply): void;
  addEventListener(type: "message", listener: (event: MessageEvent<WorkerInit | WorkerRequest>) => void): void;
};


// Analysis depends only on (schema, policy); keep the last one so editing the
// trace re-runs events without re-validating, re-explaining and re-lowering.
let cached: { schema: string; policy: string; providers: string | null; analysis: Analysis } | null = null;

function evaluate(dw: DogwoodModule, { schema, policy, providers, events, run: wantRun }: EvaluateRequest): EvaluateResponse {
  if (!cached || cached.schema !== schema || cached.policy !== policy || cached.providers !== providers) {
    cached = { schema, policy, providers, analysis: analyze(dw, schema, policy, providers) };
  }
  const analysis = cached.analysis;
  // Fail closed: a policy Dogwood did not validate is never run.
  const run = analysis.valid && wantRun ? runTrace(dw, schema, policy, events, analysis.shapes, providers) : null;
  return { analysis, run };
}

const dw: DogwoodModule = dwModule;

scope.addEventListener("message", (event: MessageEvent<WorkerInit | WorkerRequest>) => {
  const data = event.data;
  if ("type" in data) return; // init: consumed by worker-init.ts
  const { id, request } = data;
  try {
    scope.postMessage({ id, ok: true, response: evaluate(dw, request) } satisfies WorkerReply);
  } catch (error) {
    // Not a DogwoodError (those become problems or rejections in core.ts),
    // e.g. a wasm trap: the module may now be in an undefined state, so the
    // host discards this worker and starts a fresh one.
    scope.postMessage({ id, ok: false, error: String(error) } satisfies WorkerReply);
  }
});

// Reached only once the bindings (and their .wasm) have loaded.
scope.postMessage({ type: "ready" } satisfies WorkerReply);
