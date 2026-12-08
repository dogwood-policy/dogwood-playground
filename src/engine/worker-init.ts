// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// Imported by the worker before the bindings: publishes a promise of the
// engine's .wasm URL, resolved by the host's first ("init") message. The
// bindings' loader awaits it (see build-tools/dogwood-wasm-browser.ts), so the
// worker can run from a blob: URL, where module-relative URLs do not resolve.

const scope = self as unknown as {
  addEventListener(type: "message", listener: (event: MessageEvent<unknown>) => void): void;
  removeEventListener(type: "message", listener: (event: MessageEvent<unknown>) => void): void;
};

(globalThis as { __DOGWOOD_WASM_URL__?: Promise<string> }).__DOGWOOD_WASM_URL__ = new Promise((resolve) => {
  const onInit = (event: MessageEvent<unknown>) => {
    const data = event.data as { type?: unknown; wasmUrl?: unknown } | null;
    if (data?.type !== "init" || typeof data.wasmUrl !== "string") return;
    // Same-origin only: the CSP's connect-src would refuse anything else anyway.
    const url = new URL(data.wasmUrl);
    if (url.protocol !== "https:" && url.hostname !== "127.0.0.1" && url.hostname !== "localhost") return;
    scope.removeEventListener("message", onInit);
    resolve(url.href);
  };
  scope.addEventListener("message", onInit);
});
