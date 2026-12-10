# Dogwood Playground

An interactive, fully client-side playground for
[Dogwood](https://github.com/dogwood-policy/dogwood), the Cedar-derived policy
language for AI agents (Cedar plus temporal conditions). Write a policy and an
action schema, build a trace of agent events, and see Dogwood's decision for
every one of them, explained.

**Try it: <https://dogwood-policy.github.io/dogwood-playground/>**

Everything runs in your browser. Dogwood itself, compiled to WebAssembly and
published as [`@aws/dogwood-wasm`](https://www.npmjs.com/package/@aws/dogwood-wasm),
parses, validates, lowers and decides. The playground only turns the trace you
author into the bindings' event shape and displays what comes back. There is
no backend, and your policies never leave the page (share links keep them in
the URL fragment, which browsers do not send to the server).

## Features

- **Live evaluation.** Every edit re-validates the policy and re-runs the
  trace in a Web Worker, so the page stays responsive. Auto-run can be turned
  off; <kbd>Ctrl</kbd>/<kbd>⌘</kbd> + <kbd>Enter</kbd> runs on demand.
- **Inline diagnostics.** Dogwood's errors and warnings are underlined at the
  exact source location, with its help text, in both the policy and the schema.
- **Explain.** Each rule as Dogwood's plain-language informalization. Hover a
  rule, or the "Rule N" chip on a verdict, to highlight it in the policy.
- **Trace editor.** Actions, kinds, principals, resources and field names are
  suggested from the schema. Field values are typed from the schema's declared
  types, with a badge that flags mismatches.
- **Honest verdicts.** *Allow*, *Deny*, *Observed* (history-only events) and
  *Rejected* (events the authorizer refused and did not record, such as an
  out-of-order timestamp). Evaluation errors fail closed and are shown on the
  event. An invalid policy is never run.
- **Examples, by theme and by language feature.** Fourteen scenarios, from a
  first temporal look-back to rate limits, spending caps, information barriers
  and information providers. The picker filters them by feature (plain Cedar,
  `formerly`, `since`, aggregations, `bind`, responses, providers, enums,
  `guardrails`). **Share** copies a link to the whole workspace.
- **Information providers.** The provider examples call providers (Rhai code
  that Dogwood runs at authorization time) from the policy. You can edit the
  policy, schema and trace around them, and see each provider's signature and
  script in a read-only `providers.json` tab.
- Light and dark themes, keyboard accessible, respects reduced motion, works
  on mobile.

## How the trace is sent to Dogwood

Each event goes to a single `DogwoodAuthorizer` (one history per run), in
order, as an `EventInput`:

| Trace field | Sent as |
|---|---|
| action | `action`, fully qualified (`Ns::Action::Name`) |
| kind | `kind`; only decision kinds (`request` by default) produce a verdict |
| t | `timestamp`, in **seconds** |
| principal / resource | `{ type, id }`, parsed from a Cedar literal `Ns::Type::"id"` |
| input fields | `logged.input` **and** `context.input` |
| output fields | `logged.output` only |

Field values follow the schema's declared type when there is one (`Long`,
`Bool`, `String`, `decimal`, entity types). Otherwise they are auto-typed:
`true`/`false`, integers, decimals, `Ns::Type::"id"` entity literals, or text.
JSON (`"quoted"`, `[…]`, `{…}`) is always taken literally, for sets and records.

### Why providers are read-only

A provider is code. The playground runs only the declarations bundled with its
examples (`src/examples/examples.json`), and never lets them be edited or
loaded from elsewhere. A share link names the example whose providers it uses,
never the providers themselves, and opening it loads that example's
declarations. So a link cannot make someone else's browser run code that its
author wrote. A policy can call only the providers its workspace declares,
with arguments from the policy and the trace. Scripts run inside the engine's
sandboxed WebAssembly worker, under the 15 s evaluation limit.

## Development

Requires Node.js 22.18 or later (see `.nvmrc`). No Rust toolchain is needed:
the engine comes prebuilt from npm.

```bash
npm ci
npx playwright-core install --only-shell chromium   # once: browser for test:e2e
npm run dev       # http://127.0.0.1:5173
npm run verify    # typecheck + tests + production build (dist/) + test:e2e
npm run preview   # serve dist/ at http://127.0.0.1:4173
```

`npm test` runs every bundled example through the real `@aws/dogwood-wasm`
and compares the full verdict stream with the one it records. It also checks
each example's feature tags against what Dogwood reports the policy uses. It also checks
the diagnostic, span and value mapping, and executes the browser build of the
bindings. `tests/security.test.ts` checks the security properties that need no
browser: share links are size-capped (including decompression bombs),
count-capped and shape-checked, an invalid policy is never run, and no source
file turns a string into HTML.

`npm run test:e2e` runs the production build in headless Chromium. It checks
that the page enforces exactly the site's Content-Security-Policy, makes no
request to another origin, refuses to run in another site's frame, shows
hostile shared text as text, and stops an evaluation at the time limit and
restarts the engine.

### Using the npm package in the browser

`@aws/dogwood-wasm` ships a wasm-pack `--target nodejs` build: CommonJS, with
the `.wasm` read through `require('fs')`. [`build-tools/dogwood-wasm-browser.ts`](build-tools/dogwood-wasm-browser.ts)
is a small Vite plugin that rewrites only that loader at bundle time (into a
`fetch` of the same `.wasm`, emitted as a hashed asset) and the `exports.X`
lines into ES exports. The binding code itself is used unchanged. The rewrite
is strict: if a future release changes the glue, the build fails instead of
shipping a half-converted module.

### Layout

| Path | Purpose |
|---|---|
| `src/engine/core.ts` | The only code that talks to Dogwood: trace → `EventInput`, reports → UI summaries |
| `src/engine/worker.ts`, `client.ts` | Engine Web Worker, plus a latest-wins client with timeout and restart |
| `src/ui/` | Editors (CodeMirror 6), trace editor, insights, picker, sharing |
| `src/examples/examples.json` | Bundled scenarios with their expected verdicts |
| `build-tools/` | The bindings' browser loader rewrite, the CSP, the smoke test of a published site |
| `tests/`, `tests/e2e/` | `node --test` suites; end-to-end tests in headless Chromium |

### Updating Dogwood

Bump `@aws/dogwood-wasm` in `package.json` (`npm install --save-exact
@aws/dogwood-wasm@X.Y.Z`), then run `npm run verify`. A changed verdict in a
bundled example fails the suite. Decide whether the example or the engine is
right before updating its `expected` stream.

## Deployment

`.github/workflows/ci.yml` runs `npm run verify` and `npm audit` on every pull
request and push, and scans the whole git history for committed credentials
with [gitleaks](https://github.com/gitleaks/gitleaks), pinned by version and
SHA-256. `.github/workflows/pages.yml` deploys only releases: when a maintainer
publishes a `v*` release from `main`, it builds and verifies the site,
publishes `dist/` to GitHub Pages and then smoke-tests the published
site anonymously (`build-tools/smoke.ts`: the page, its exact
Content-Security-Policy, the bundle and the engine). `canary.yml` runs the same
smoke test daily, and also checks the site's TLS certificate
(`build-tools/certificate.ts`: valid for the host, TLS 1.2 or 1.3, at least 21
days before it expires). The certificate check needs only a TLS handshake, so
it runs even while the site requires sign-in. [RUNBOOK.md](RUNBOOK.md) says what to do when the site is
unavailable, throttled or abused, or a dependency has a known
vulnerability, how to release, try and roll back a version, and the fallback
hosting. The site uses relative URLs, so it
works under any path. Because Pages cannot set response headers, the page
carries its own Content-Security-Policy.

## Limitations

- Dogwood is a reference interpreter, not for production, and so is this
  playground. Do not use it as a policy decision point.
- The engine download is about 3 MB compressed (10 MB uncompressed).
- Evaluations that run longer than 15 s are stopped (the worker is restarted).
- Event schemas and macros use Dogwood's defaults. Information providers are
  limited to the bundled ones. Entities with attributes are not editable yet,
  so providers that read entity attributes (`principal.id`) are not shown.

## Contributing, security and license

See [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
To report a security issue, follow [SECURITY.md](SECURITY.md) rather than
opening a public issue. Licensed under [Apache-2.0](LICENSE); see
[NOTICE](NOTICE). The published site includes `THIRD-PARTY-NOTICES.txt` for
the packages it bundles.
