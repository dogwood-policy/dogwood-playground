# Runbook: availability and abuse

What to do when the playground is unavailable, throttled or abused. The site
is static files on GitHub Pages: there is no server, state or data to protect,
so every response below is about keeping the files reachable and correct.

## Signals

| Signal | Where it arrives | Covers |
| --- | --- | --- |
| `canary` workflow failed: certificate check | GitHub workflow-failure notification to the repository's maintainers | TLS endpoint answers; certificate valid for at least 21 days; TLS 1.2 or 1.3 |
| `canary` or `pages` workflow failed: smoke test | Same | Page, exact Content-Security-Policy, bundle and engine are served (once Pages is public) |
| Email from GitHub about Pages bandwidth or usage limits | The organization's and repository's owners | Throttling (soft limit of 100 GB per month) |
| Issue or report from a user | GitHub issues | Anything a user sees |
| [githubstatus.com](https://www.githubstatus.com/) | Public status page | GitHub Pages incidents |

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
   it. If it succeeded but the site is broken, revert the last merged pull
   request: the revert's push to `main` redeploys the previous version.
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
  [SECURITY.md](SECURITY.md)): fix it with a test that reproduces it, and the
  merge redeploys.
- **Excessive automated traffic.** There is no server to overload; it costs
  only bandwidth. Handle it as throttling above.
- **A look-alike copy of the playground.** Report it to the host (GitHub:
  "Report abuse" on the repository or site) and keep linking only the
  official URL.

## Certificate check failed

GitHub issues and renews the Pages certificates. If the canary reports a
certificate that expires in fewer than 21 days, or one that does not verify,
check [githubstatus.com](https://www.githubstatus.com/), check that the Pages
settings still show "Enforce HTTPS", and open a GitHub support ticket. If it
is not fixed within a week, move to the fallback hosting.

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
