# Runbook: availability, abuse and vulnerable dependencies

What to do when the playground is unavailable, throttled or abused, or when a
dependency has a known vulnerability. The site is static files on GitHub
Pages: there is no server, state or data to protect, so every response below
is about keeping the files reachable and correct.

## Signals

| Signal | Where it arrives | Covers |
| --- | --- | --- |
| `canary` workflow failed: certificate check | GitHub workflow-failure notification to the repository's maintainers | TLS endpoint answers; certificate valid for at least 21 days; TLS 1.2 or 1.3 |
| `canary` or `pages` workflow failed: smoke test | Same | Page, exact Content-Security-Policy, bundle and engine are served (once Pages is public) |
| Email from GitHub about Pages bandwidth or usage limits | The organization's and repository's owners | Throttling (soft limit of 100 GB per month) |
| Issue or report from a user | GitHub issues | Anything a user sees |
| [githubstatus.com](https://www.githubstatus.com/) | Public status page | GitHub Pages incidents |
| Dependabot alert or security pull request | GitHub notification to the repository's maintainers | A known vulnerability in a dependency in `package-lock.json` or a GitHub Action |
| `ci` workflow failed at `npm audit` (every pull request, push and weekly) | GitHub workflow-failure notification | Same, from the npm advisory database |

GitHub Pages provides no traffic metrics or alarms, so the canary and GitHub's
usage emails are the only automated signals.

## Bandwidth budget

A first visit downloads about 3.4 MB compressed: the engine (about 3.2 MB),
the bundle (about 150 KB) and the page, stylesheet and icons. The asset names
are content-hashed and GitHub's CDN serves them with `Cache-Control:
max-age=600` and an `ETag`, so a returning visitor revalidates and downloads
again only after a deployment. The soft limit of 100 GB per month is about
29,000 first visits per month, or about 950 a day.

## Site unavailable

1. Check [githubstatus.com](https://www.githubstatus.com/). If Pages has an
   incident, wait for GitHub's resolution, then re-run the `canary` workflow
   (Actions → canary → Run workflow) to confirm recovery.
2. Otherwise, open the latest `pages` run. If the deployment failed, re-run
   it. If it succeeded but the site is broken, redeploy the previous release:
   `gh workflow run pages.yml --ref <previous tag>`. Then fix `main` and
   publish a new release.
3. If the outage lasts longer than a day, or recurs, move to the fallback
   hosting below.

## Throttled or over the bandwidth limit

1. Confirm with GitHub's email or a support ticket: which limit, since when,
   and whether GitHub expects action.
2. Move to the fallback hosting below. Keep Pages running until the fallback
   serves the same build and passes the smoke test.

## Abuse

- **A crafted share link.** It can only affect the tab of the person who
  opens it: share links are size-capped and shape-checked, providers never
  come from a link, and an evaluation is stopped after 15 s. If a link
  defeats one of these limits, treat it as a vulnerability (see
  [SECURITY.md](SECURITY.md)): fix it with a test that reproduces it, and
  publish a release with the fix (see "Releasing" below).
- **Excessive automated traffic.** There is no server to overload; it costs
  only bandwidth. Handle it as throttling above.
- **A look-alike copy of the playground.** Report it to the host (GitHub:
  "Report abuse" on the repository or site) and keep linking only the
  official URL.

## A dependency has a known vulnerability

The deadlines are the AWS patching deadlines from the day the advisory is
published: 30 days for Critical or High, 60 for Medium, 120 for Low.

1. **Identify** the package, the vulnerable and fixed versions, and the
   severity from the Dependabot alert or the `npm audit` output. Run
   `npm ls <package>` to see which direct dependency pulls it in.
2. **Decide whether it ships.** `npm ls --omit=dev <package>` shows whether it
   is part of the site (the Dogwood engine and CodeMirror) or only of the
   build and tests. A build-only package cannot reach visitors, but it still
   runs in CI, so it gets the same deadline.
3. **Assess exploitability** for the site: the shipped code runs only in the
   visitor's browser, under the Content-Security-Policy, with no server,
   credentials or stored data. Record the assessment in the pull request.
4. **Fix.** Merge the Dependabot security pull request if there is one.
   Otherwise update the package:
   `npm install --save-exact <direct dependency>@<fixed version>`, or for a
   transitive dependency, add an `overrides` entry in `package.json`. Run
   `npm run verify` and `npm audit`, open a pull request and get it reviewed.
   Then publish a release (see "Releasing" below); visitors get the fix on
   their next page load.
5. **The Dogwood engine.** If the vulnerability is in `@aws/dogwood-wasm`,
   fix it in `dogwood-policy/dogwood-wasm`, publish a new version, then bump
   it here (see "Updating Dogwood" in the README).
6. **No fix available.** Report it to the project's security reviewers before
   the deadline, and consider removing or replacing the package. If the
   vulnerable code is reachable from the site, consider taking the site
   offline (disable GitHub Pages in the repository settings) until it is
   fixed.
7. **A vulnerable GitHub Action** is handled the same way: Dependabot
   proposes the new commit SHA; check the release before merging. gitleaks,
   pinned in `ci.yml`, is not updated by Dependabot: update its version and
   SHA-256 together from the release's `checksums.txt`.

## Certificate check failed

GitHub issues and renews the Pages certificates. If the canary reports a
certificate that expires in fewer than 21 days, or one that does not verify,
check [githubstatus.com](https://www.githubstatus.com/), check that the Pages
settings still show "Enforce HTTPS", and open a GitHub support ticket. If it
is not fixed within a week, move to the fallback hosting.

## Releasing

The site is deployed only from releases (`.github/workflows/pages.yml`):

1. Merge the changes to `main` (each pull request is reviewed and passes
   `verify` and `secret-scan`). To try a pull request before it is released,
   download its `site-pr-<number>` build from the CI run's summary and serve
   it locally, for example with `npx vite preview --outDir <dir>`. To try
   `main`, run `npm run build && npm run preview`.
2. Publish a release from `main` with a new `v*` tag, for example
   `gh release create v0.2.0 --target main --generate-notes`. Only the
   dogwood-dev team can create `v*` tags, and they can never be moved or
   deleted.
3. The `pages` workflow checks that the tag is on `main`, builds and tests it,
   deploys it and smoke-tests the published site.

A pre-release (`--prerelease`) is built and tested but not deployed. To roll
back, redeploy an earlier release: `gh workflow run pages.yml --ref <tag>`.

## Fallback hosting

The site uses only relative URLs and carries its own Content-Security-Policy,
so the same build runs unchanged on any static host. The fallback serves it
from Amazon S3 behind Amazon CloudFront:

1. Build: `npm ci && npm run verify`. The output is `dist/`.
2. Upload `dist/` to a private S3 bucket (Block Public Access on, no website
   hosting) with each file's content type (`.wasm` as `application/wasm`).
3. Serve it with a CloudFront distribution: origin access control to the
   bucket, an ACM certificate for the site's domain, the `TLSv1.2_2021`
   security policy, HTTP redirected to HTTPS, and a response headers policy
   with HSTS, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY` and
   `Content-Security-Policy: frame-ancestors 'none'`. AWS Shield Standard is
   included; add AWS WAF rate-based rules if traffic is abusive.
4. Run the smoke and certificate checks against it:
   `node build-tools/smoke.ts <url>` and `node build-tools/certificate.ts <url>`.
5. Point the published links (README, documentation) to the new URL, and
   update the `canary` workflow to check it.

Moving the site is a change to how it is exposed: get the configuration
reviewed by the project's security reviewers before switching links.
