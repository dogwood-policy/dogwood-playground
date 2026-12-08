# AGENTS.md — working agreement for the Dogwood Playground

Guidance for automated agents and human contributors working in this repository.

## Do not reimplement Dogwood

All policy parsing, validation, lowering, explanation and decisions come from
`@aws/dogwood-wasm`. Its only call sites are in `src/engine/core.ts`. The UI may
marshal values and show clearly labelled hints (for example, the field-type
badges derived from the lowered schema). It must never compute or
second-guess a verdict, or reimplement temporal semantics. Do not fork or
rebuild the bindings either. If the published package lacks something, fix it
upstream in `dogwood-policy/dogwood-wasm`.

## Invariants every change keeps

- **Fail closed.** A policy that does not validate is never run. A deny that
  carries errors is shown as an evaluation failure. An event the authorizer
  rejects is shown as rejected (not recorded), never as a verdict.
- **No stale or mixed results.** Requests snapshot schema, policy and trace
  atomically (`postMessage`). Results are published only for the latest input
  revision.
- **Responsive and recoverable.** The engine runs in a worker. A trap,
  unexpected error or timeout discards the worker, and the next request starts
  a fresh one.
- **Untrusted input.** User and shared content is rendered as text, never as
  HTML. Share links are size-capped and shape-checked.
- **No user-supplied code.** Information providers come only from the bundled
  examples. They are never editable, never accepted from a share link (links
  carry an example id) and never fetched. Keep it that way.
- **Accessible.** Keyboard operable, visible focus, screen-reader labels and
  live announcements, `prefers-reduced-motion` respected, both themes legible.
- **Static and private.** No backend, no analytics, no third-party requests.
  The production CSP stays as strict as `vite.config.ts` sets it.
- **Reproducible.** Dependencies are pinned exactly and `package-lock.json` is
  committed. CI actions are pinned by SHA.
- **Publishable.** Tracked files contain no credentials, personal data,
  confidential material, or references to private infrastructure or tooling.

## Checks

`npm run verify` (typecheck, tests, production build, end-to-end tests) must pass. When you change
the engine version or examples, every bundled example must still produce its
`expected` verdict stream, and its `features` tags must match what it uses.
When you change UI behaviour, also check it in a browser (`npm run dev`), in
both themes and at a narrow width.

## Change discipline

- Keep commits self-contained and validated. Do not push, rewrite history or
  publish unless asked.
- Never commit `node_modules/` or `dist/`.
- Every source, test and script file starts with the license header from
  [CONTRIBUTING.md](CONTRIBUTING.md).
