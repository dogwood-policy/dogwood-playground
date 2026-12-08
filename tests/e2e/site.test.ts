// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// End-to-end security tests of the production build (dist/) in headless
// Chromium. Run with `npm run test:e2e` after `vite build`; `npm run verify`
// runs them. They check what only a browser can show:
//
//   * the page enforces exactly the site's Content-Security-Policy, makes no
//     request to another origin and triggers no policy violation;
//   * it refuses to run inside another site's frame;
//   * hostile text in a shared workspace is shown as text, never as HTML;
//   * an evaluation over the time limit is stopped and the engine restarts.
//
// The browser comes from `npx playwright-core install --only-shell chromium`.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright-core";
import { CSP } from "../../build-tools/csp.ts";
import { smoke } from "../../build-tools/smoke.ts";
import { EXAMPLES } from "../../src/examples/index.ts";

const DIST = fileURLToPath(new URL("../../dist/", import.meta.url));
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".txt": "text/plain; charset=utf-8",
};

/** Serve dist/ like GitHub Pages does (static files, no extra headers), on loopback. */
function serveDist(): Server {
  return createServer(async (req, res) => {
    const path = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
    const file = normalize(join(DIST, path.endsWith("/") ? `${path}index.html` : path));
    if (!file.startsWith(DIST) || file.includes(`${sep}..${sep}`)) {
      res.writeHead(403).end();
      return;
    }
    try {
      const body = await readFile(file);
      res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" }).end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
}

/** Another origin, serving a page that frames the playground. */
function serveFramer(target: string): Server {
  return createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><title>framer</title><iframe id="victim" src="${target}" width="1000" height="700"></iframe>`);
  });
}

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
}

async function shareLink(payload: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  const deflated = await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer();
  return `#s=${Buffer.from(deflated).toString("base64url")}`;
}

const VERDICT = ".pill-allow, .pill-deny, .pill-observed, .pill-rejected";

let site: Server;
let framer: Server;
let origin: string;
let framerUrl: string;
let browser: Browser;

before(async () => {
  site = serveDist();
  origin = await listen(site);
  framer = serveFramer(origin);
  framerUrl = await listen(framer);
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  site?.close();
  framer?.close();
});

interface Watched {
  page: Page;
  requests: string[];
  problems: string[];
}

/** A fresh page that records every request, console error and CSP violation. */
async function watchedPage(): Promise<Watched> {
  const page = await browser.newPage();
  const requests: string[] = [];
  const problems: string[] = [];
  page.on("request", (r) => requests.push(r.url()));
  page.on("pageerror", (e) => problems.push(`page error: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && problems.push(`console: ${m.text()}`));
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (e) => {
      console.error(`CSP violation: ${e.violatedDirective} ${e.blockedURI}`);
    });
  });
  return { page, requests, problems };
}

async function settled(page: Page): Promise<void> {
  await page.waitForSelector(`.engine-status[data-state="ready"]`, { timeout: 60_000 });
  await page.waitForSelector(VERDICT, { timeout: 60_000 });
}

test("the published smoke test passes against the build", async () => {
  await smoke(origin);
});

test("the page enforces the site's CSP, stays on its origin and violates nothing", async () => {
  const { page, requests, problems } = await watchedPage();
  try {
    // A provider example exercises the most code: worker, engine, providers.
    await page.goto(`${origin}#provider-threat-scan`);
    await settled(page);
    // The served HTML has it first in <head> (checked by the smoke test above);
    // at runtime CodeMirror inserts <style> elements before it.
    const policy = await page.evaluate(() => {
      const metas = [...document.querySelectorAll('meta[http-equiv="Content-Security-Policy" i]')];
      const first = metas[0];
      const before = (el: Element) => (first.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
      return {
        count: metas.length,
        content: first?.getAttribute("content") ?? null,
        precedesScripts: !!first && [...document.querySelectorAll("script, link")].every(before),
      };
    });
    assert.equal(policy.count, 1, "exactly one Content-Security-Policy");
    assert.equal(policy.content, CSP, "it is the site's policy");
    assert.ok(policy.precedesScripts, "it precedes every script and stylesheet");
    const foreign = requests.filter((u) => !u.startsWith(origin) && !u.startsWith("blob:") && !u.startsWith("data:"));
    assert.deepEqual(foreign, [], "no request to another origin");
    assert.ok(requests.some((u) => u.startsWith("blob:")), "the engine worker runs from a blob: URL");
    assert.deepEqual(problems, [], "no console error or policy violation");
  } finally {
    await page.close();
  }
});

test("the playground refuses to run inside another site's frame", async () => {
  const page = await browser.newPage();
  try {
    await page.goto(framerUrl);
    const frame = page.frameLocator("#victim");
    await frame.getByText("does not run inside other pages").waitFor({ timeout: 30_000 });
    assert.equal(await frame.locator(".insights, .cm-editor, .engine-status").count(), 0, "no playground UI in the frame");
    const href = await frame.locator("a").getAttribute("href");
    assert.ok(href?.startsWith(origin), "offers a link to open the playground itself");
    assert.equal(await frame.locator("a").getAttribute("target"), "_blank");
  } finally {
    await page.close();
  }
});

test("hostile text in a shared workspace is shown as text, never as HTML", async () => {
  const ex = EXAMPLES.find((e) => e.id === "read-after-login")!;
  const html = `<img src="x" id="xss-img" onerror="window.__xss = 1"><script>window.__xss = 2</script>`;
  const markup = `<b id="xss-b">bold</b>`;
  const link = await shareLink({
    v: 1,
    schema: ex.schema,
    policy: `${ex.policy}\n// ${html}`,
    events: [
      { ...ex.events[0], input: { user: html } },
      { action: markup, kind: "request", timestamp: 10, principal: html, resource: markup },
    ],
  });
  const { page, problems } = await watchedPage();
  try {
    await page.goto(`${origin}${link}`);
    await settled(page);
    const dom = await page.evaluate(() => ({
      xss: (window as { __xss?: number }).__xss,
      injected: document.querySelectorAll("#xss-img, #xss-b, img[src='x']").length,
      inlineScripts: [...document.scripts].filter((s) => !s.src).length,
    }));
    assert.equal(dom.xss, undefined, "no injected script ran");
    assert.equal(dom.injected, 0, "no element was created from the text");
    assert.equal(dom.inlineScripts, 0, "no inline script element exists");
    // The text itself is there, verbatim: in the policy editor and the trace fields.
    assert.ok((await page.locator(".cm-content").first().innerText()).includes(html), "policy shows the text");
    const values = await page.$$eval("input, textarea", (els) => els.map((e) => (e as HTMLInputElement).value));
    assert.ok(values.includes(html), "a trace field holds the text verbatim");
    assert.ok(values.includes(markup), "the action field holds the text verbatim");
    assert.deepEqual(problems, [], "no console error or policy violation");
  } finally {
    await page.close();
  }
});

test("an evaluation over the time limit is stopped and the engine restarts", { timeout: 120_000 }, async () => {
  // Four copies of the rate limit over 2000 events: about a minute of work,
  // far beyond the 15 s limit.
  const ex = EXAMPLES.find((e) => e.id === "rate-limit")!;
  const rule = ex.policy.slice(ex.policy.search(/^forbid/m));
  const link = await shareLink({
    v: 1,
    schema: ex.schema,
    policy: `${ex.policy}\n${rule}\n${rule}\n${rule}`,
    events: Array.from({ length: 2000 }, (_, i) => ({ ...ex.events[0], timestamp: i })),
  });
  const page = await browser.newPage();
  try {
    const started = Date.now();
    await page.goto(`${origin}${link}`);
    await page.getByText(/took longer than 15s and was stopped/).waitFor({ timeout: 60_000 });
    const elapsed = Date.now() - started;
    assert.ok(elapsed >= 15_000, `stopped at the limit, not before (${elapsed} ms)`);
    assert.equal(await page.locator(".engine-status").getAttribute("data-state"), "failed");
    assert.equal(await page.locator(VERDICT).count(), 0, "no verdict from the stopped run");

    // The next workspace gets a fresh engine and is evaluated normally.
    await page.evaluate(() => {
      location.hash = "read-after-login";
    });
    await settled(page);
    assert.ok((await page.locator(".pill-allow").count()) > 0, "the fresh engine decides again");
  } finally {
    await page.close();
  }
});
