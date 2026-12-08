// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// Main-thread handle on the engine worker.
//
// * Latest wins: at most one evaluation runs and one waits. A newer request
//   replaces the waiting one, which resolves to `null` (superseded), so a
//   stale result can never be published over a newer input revision.
// * `postMessage` structured-clones the request synchronously, so the worker
//   always evaluates one consistent snapshot of schema, policy and trace.
// * A runaway evaluation is cut off by terminating the worker; a trap or any
//   unexpected failure also discards it. The next request starts a fresh one.

import type { EvaluateRequest, EvaluateResponse } from "./types.ts";
import type { WorkerInit, WorkerReply, WorkerRequest } from "./worker.ts";
// Bundled inline and started from a blob: URL, so the worker inherits the
// page's Content-Security-Policy (see build-tools/csp.ts).
import EngineWorker from "./worker.ts?worker&inline";
// Emits the engine's .wasm as a hashed asset; the worker fetches it from here.
import wasmAsset from "@aws/dogwood-wasm/dogwood_wasm_bg.wasm?url";

const WASM_URL = new URL(wasmAsset, document.baseURI).href;

export type EngineState = "loading" | "ready" | "busy" | "failed";

/** Evaluation time limit, excluding the initial engine download. */
const EVALUATION_TIMEOUT_MS = 15_000;

interface Pending {
  request: EvaluateRequest;
  resolve: (value: EvaluateResponse | null) => void;
  reject: (error: Error) => void;
}

interface Job extends Pending {
  id: number;
  timer?: ReturnType<typeof setTimeout>;
}

export class EngineError extends Error {}

export class Engine {
  private worker: Worker | null = null;
  private ready = false;
  private nextId = 1;
  private inflight: Job | null = null;
  private waiting: Pending | null = null;
  private readonly onState: (state: EngineState, detail?: string) => void;

  constructor(onState: (state: EngineState, detail?: string) => void) {
    this.onState = onState;
  }

  /** Start downloading and compiling the engine ahead of the first request. */
  warmUp(): void {
    this.spawn();
  }

  evaluate(request: EvaluateRequest): Promise<EvaluateResponse | null> {
    return new Promise((resolve, reject) => {
      this.waiting?.resolve(null);
      this.waiting = { request, resolve, reject };
      this.pump();
    });
  }

  private spawn(): Worker {
    if (this.worker) return this.worker;
    this.ready = false;
    this.onState("loading");
    const worker = new EngineWorker({ name: "dogwood-engine" });
    worker.addEventListener("message", (e: MessageEvent<WorkerReply>) => this.onMessage(worker, e.data));
    worker.addEventListener("error", (e: ErrorEvent) => {
      e.preventDefault();
      this.discard(worker, `the Dogwood engine failed to load: ${e.message || "unknown error"}`);
    });
    worker.addEventListener("messageerror", () => this.discard(worker, "the Dogwood engine sent an unreadable reply"));
    this.worker = worker;
    worker.postMessage({ type: "init", wasmUrl: WASM_URL } satisfies WorkerInit);
    return worker;
  }

  private pump(): void {
    const worker = this.spawn();
    if (!this.ready || this.inflight || !this.waiting) return;
    const job: Job = { ...this.waiting, id: this.nextId++ };
    this.waiting = null;
    this.inflight = job;
    this.onState("busy");
    job.timer = setTimeout(
      () => this.discard(worker, `evaluation took longer than ${EVALUATION_TIMEOUT_MS / 1000}s and was stopped`),
      EVALUATION_TIMEOUT_MS,
    );
    worker.postMessage({ id: job.id, request: job.request } satisfies WorkerRequest);
  }

  private onMessage(worker: Worker, reply: WorkerReply): void {
    if (worker !== this.worker) return;
    if ("type" in reply) {
      this.ready = true;
      this.onState("ready");
      this.pump();
      return;
    }
    const job = this.inflight;
    if (!job || job.id !== reply.id) return;
    clearTimeout(job.timer);
    this.inflight = null;
    if (reply.ok) {
      job.resolve(reply.response);
      this.onState("ready");
      this.pump();
    } else {
      job.reject(new EngineError(reply.error));
      this.discard(worker, reply.error, false);
    }
  }

  /** Terminate a worker that failed, timed out or may be corrupt. */
  private discard(worker: Worker, reason: string, rejectInflight = true): void {
    if (worker !== this.worker) return;
    worker.terminate();
    this.worker = null;
    this.ready = false;
    const job = this.inflight;
    this.inflight = null;
    if (job) {
      clearTimeout(job.timer);
      if (rejectInflight) job.reject(new EngineError(reason));
    }
    // A load failure would recur immediately; let the next edit or Run retry.
    const waiting = this.waiting;
    this.waiting = null;
    waiting?.reject(new EngineError(reason));
    this.onState("failed", reason);
  }
}
