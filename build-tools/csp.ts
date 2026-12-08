// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// The site's Content-Security-Policy, delivered as the first <meta> of the
// page because GitHub Pages cannot set response headers. Every directive is
// deliberate; the comment above each one gives its rationale.

export const CSP_DIRECTIVES: readonly (readonly [string, ...string[]])[] = [
  // Nothing is allowed unless listed below. Not 'self': on GitHub Pages every
  // repository of the organization shares one origin.
  ["default-src", "'none'"],
  // Only the site's own bundles. 'wasm-unsafe-eval' permits compiling
  // WebAssembly (the Dogwood engine) and nothing else: it does not enable
  // eval(), new Function() or string timers.
  ["script-src", "'self'", "'wasm-unsafe-eval'"],
  // The engine worker is created from a blob: URL so that it inherits this
  // policy (a worker loaded from its own URL takes the CSP of that response,
  // which on GitHub Pages is none).
  ["worker-src", "blob:"],
  // The engine's .wasm, fetched from the site itself.
  ["connect-src", "'self'"],
  // CodeMirror injects <style> elements and sets inline styles; no script is
  // ever inline.
  ["style-src", "'self'", "'unsafe-inline'"],
  // Logo/favicons, and the data: SVG icons of CodeMirror's lint gutter.
  ["img-src", "'self'", "data:"],
  ["object-src", "'none'"],
  ["base-uri", "'none'"],
  ["form-action", "'none'"],
  ["upgrade-insecure-requests"],
  // frame-ancestors is ignored in <meta>; framing is refused in script instead
  // (src/ui/frame-guard.ts).
];

export const CSP = CSP_DIRECTIVES.map((d) => d.join(" ")).join("; ");
