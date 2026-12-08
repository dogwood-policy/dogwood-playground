// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { refuseFraming } from "./ui/frame-guard.ts";
import "./style.css";
import type { EditorView } from "@codemirror/view";
import enginePackage from "@aws/dogwood-wasm/package.json" with { type: "json" };
import { Engine, type EngineState } from "./engine/client.ts";
import type { Analysis, EvaluateResponse, EventOutcome, Problem, Workspace } from "./engine/types.ts";
import { EXAMPLES, exampleById, workspaceFor, type Example } from "./examples/index.ts";
import { debounce, h, icon } from "./ui/dom.ts";
import { createEditor, focusAt, replaceDoc, showProblems, spotlight } from "./ui/editor.ts";
import { ICONS } from "./ui/icons.ts";
import { Insights } from "./ui/insights.ts";
import { createPicker } from "./ui/picker.ts";
import { ProvidersView } from "./ui/providers.ts";
import { decodeWorkspace, encodeWorkspace, isSharedHash } from "./ui/share.ts";
import { announcement, renderSummary } from "./ui/summary.ts";
import { createTabs } from "./ui/tabs.ts";
import { TraceView } from "./ui/trace.ts";

// First statement (imports above have no side effects beyond styles): do not
// run inside another page's frame.
if (refuseFraming()) throw new Error("the Dogwood Playground refuses to run in a frame");

const REPO_URL = "https://github.com/dogwood-policy/dogwood-playground";
const DOGWOOD_URL = "https://github.com/dogwood-policy/dogwood";
const store = {
  get: (k: string) => {
    try {
      return localStorage.getItem(`dogwood-playground.${k}`);
    } catch {
      return null;
    }
  },
  set: (k: string, v: string) => {
    try {
      localStorage.setItem(`dogwood-playground.${k}`, v);
    } catch {
      /* storage unavailable (private mode): preferences just don't persist */
    }
  },
};

// ── State ─────────────────────────────────────────────────────────────────

const ws: Workspace = { schema: "", policy: "", events: [], providers: null, providersFrom: null };
let currentExample: Example | null = null;
let dirty = false;
let revision = 0;
let autoRun = store.get("autorun") !== "false";
let analysis: Analysis | null = null;
let outcomes: EventOutcome[] | null = null;
let outcomesRevision = -1;
let pinnedRule: number | null = null;
let lastWrittenHash = "";

// ── Theme ─────────────────────────────────────────────────────────────────

const root = document.documentElement;
const systemDark = window.matchMedia("(prefers-color-scheme: dark)");
function applyTheme(theme: string | null): void {
  if (theme === "light" || theme === "dark") root.dataset.theme = theme;
  else delete root.dataset.theme;
}
const isDark = () => (root.dataset.theme ? root.dataset.theme === "dark" : systemDark.matches);
applyTheme(store.get("theme"));

// ── Layout ────────────────────────────────────────────────────────────────

const app = document.getElementById("app")!;
const liveRegion = h("div.sr-only", { role: "status", "aria-live": "polite" });
const toastHost = h("div.toasts", { "aria-live": "polite" });

const engineStatus = h("span.engine-status", { role: "status" });
const picker = createPicker((example) => loadExample(example));

const themeButton = h("button.icon-btn.header-btn", {
  type: "button",
  onclick: () => {
    const next = isDark() ? "light" : "dark";
    applyTheme(next);
    store.set("theme", next);
    paintThemeButton();
  },
});
function paintThemeButton(): void {
  themeButton.replaceChildren(icon(isDark() ? ICONS.sun : ICONS.moon));
  themeButton.title = isDark() ? "Switch to light theme" : "Switch to dark theme";
  themeButton.setAttribute("aria-label", themeButton.title);
}
systemDark.addEventListener("change", paintThemeButton);

const shareButton = h("button.btn.btn-ghost", { type: "button", onclick: () => void share() }, [icon(ICONS.share), h("span.hide-sm", {}, ["Share"])]);

app.append(
  h("header.topbar", {}, [
    h("a.brand", { href: "./", "aria-label": "Dogwood Playground home" }, [
      brandMark(),
      h("span.brand-name", {}, ["Dogwood"]),
      h("span.brand-sub", {}, ["Playground"]),
    ]),
    picker.el,
    h("div.topbar-end", {}, [
      engineStatus,
      shareButton,
      h("a.icon-btn.header-btn.hide-sm", { href: DOGWOOD_URL, target: "_blank", rel: "noopener noreferrer", title: "Dogwood language documentation", "aria-label": "Dogwood language documentation" }, [icon(ICONS.book)]),
      h("a.icon-btn.header-btn", { href: REPO_URL, target: "_blank", rel: "noopener noreferrer", title: "Source on GitHub", "aria-label": "Source on GitHub" }, [icon(ICONS.github)]),
      themeButton,
    ]),
  ]),
);
paintThemeButton();

function brandMark(): HTMLImageElement {
  // The dogwood-policy GitHub organization's logo.
  return h("img.brand-mark", { src: "./logo-64.png", alt: "", width: "30", height: "30", decoding: "async" });
}

// Editors
const policyMount = h("div.editor-mount");
const schemaMount = h("div.editor-mount");
const providersView = new ProvidersView();
const statusLeft = h("span.status-left");
const statusRight = h("span.status-right");
const editorTabs = createTabs(
  "Sources",
  [
    { id: "policy", label: "policy.dw", panel: policyMount },
    { id: "schema", label: "schema.cedarschema", panel: schemaMount },
    { id: "providers", label: "providers.json", panel: providersView.el },
  ],
  () => {
    policyView?.requestMeasure();
    schemaView?.requestMeasure();
    providersView.requestMeasure();
  },
);
const editorPanel = h("section.panel.editor-panel", { "aria-label": "Policy and schema" }, [
  editorTabs.bar,
  ...editorTabs.panels,
  h("div.statusbar", {}, [statusLeft, statusRight]),
]);

const insights = new Insights({
  onJump: (p) => jumpTo(p),
  onRuleHover: (r) => hoverRule(r),
  onRuleSelect: (r) => selectRule(r),
  onCopy: (text, what) => void copy(text, `${what} copied`),
});

// Trace panel
const runButton = h("button.btn.btn-primary", { type: "button", title: "Run the trace (Ctrl/⌘ + Enter)", onclick: () => evaluate(true) }, [
  icon(ICONS.play),
  "Run",
]);
const autoToggle = h("input", { type: "checkbox", role: "switch", checked: autoRun });
autoToggle.addEventListener("change", () => {
  autoRun = autoToggle.checked;
  store.set("autorun", String(autoRun));
  if (autoRun) evaluate(true);
});
const resetButton = h("button.btn.btn-ghost.btn-sm", { type: "button", title: "Restore the example to its original state", onclick: () => currentExample && loadExample(currentExample, true) }, [icon(ICONS.reset), "Reset"]);
const summaryEl = h("div.summary", { hidden: true });
const alertEl = h("div.alert", { hidden: true, role: "alert" });
const traceScroll = h("div.trace-scroll.scroll");
const blurbEl = h("p.trace-blurb");

const trace = new TraceView(traceScroll, {
  onEdit: () => changed("trace"),
  onStructure: () => changed("trace"),
  onRemove: (ev, index) =>
    toast(`Deleted event ${index + 1}`, { label: "Undo", run: () => trace.restore(ev, index) }),
  onRuleHover: (r) => hoverRule(r),
  onRuleSelect: (r) => selectRule(r),
});

const tracePanel = h("section.panel.trace-panel", { "aria-labelledby": "trace-title" }, [
  h("div.trace-header", {}, [
    h("div.trace-title-wrap", {}, [h("h2#trace-title.panel-title", {}, ["Trace"]), resetButton]),
    h("div.trace-controls", {}, [
      h("label.switch", { title: "Re-run automatically after every edit" }, [autoToggle, h("span.switch-track", { "aria-hidden": "true" }), "Auto-run"]),
      runButton,
    ]),
  ]),
  blurbEl,
  summaryEl,
  alertEl,
  traceScroll,
]);

const splitter = h("div.splitter", {
  role: "separator",
  tabindex: "0",
  "aria-orientation": "vertical",
  "aria-label": "Resize panels",
  "aria-valuemin": "25",
  "aria-valuemax": "75",
});

const main = h("main.workspace", {}, [h("div.left-col", {}, [editorPanel, insights.el]), splitter, tracePanel]);
app.append(main, liveRegion, toastHost);

let policyView: EditorView | undefined;
let schemaView: EditorView | undefined;
policyView = createEditor(policyMount, {
  doc: "",
  label: "Dogwood policy",
  onRun: () => evaluate(true),
  onChange: (v) => {
    ws.policy = v;
    changed("policy");
  },
});
schemaView = createEditor(schemaMount, {
  doc: "",
  label: "Cedar action schema",
  onRun: () => evaluate(true),
  onChange: (v) => {
    ws.schema = v;
    changed("schema");
  },
});

// ── Splitter ──────────────────────────────────────────────────────────────

function setSplit(pct: number): void {
  const v = Math.min(75, Math.max(25, pct));
  main.style.setProperty("--split", `${v}%`);
  splitter.setAttribute("aria-valuenow", String(Math.round(v)));
  store.set("split", String(v));
}
setSplit(Number(store.get("split")) || 52);
splitter.addEventListener("pointerdown", (e) => {
  splitter.setPointerCapture(e.pointerId);
  main.classList.add("resizing");
  const rect = main.getBoundingClientRect();
  const move = (ev: PointerEvent) => setSplit(((ev.clientX - rect.left) / rect.width) * 100);
  const up = () => {
    main.classList.remove("resizing");
    splitter.removeEventListener("pointermove", move);
    splitter.removeEventListener("pointerup", up);
  };
  splitter.addEventListener("pointermove", move);
  splitter.addEventListener("pointerup", up);
});
splitter.addEventListener("keydown", (e) => {
  const now = Number(splitter.getAttribute("aria-valuenow"));
  if (e.key === "ArrowLeft") setSplit(now - 2);
  else if (e.key === "ArrowRight") setSplit(now + 2);
  else return;
  e.preventDefault();
});

// ── Engine ────────────────────────────────────────────────────────────────

const ENGINE_LABEL = `@aws/dogwood-wasm ${enginePackage.version}`;
const engine = new Engine(paintEngineState);

function paintEngineState(state: EngineState, detail?: string): void {
  engineStatus.dataset.state = state;
  const text: Record<EngineState, string> = {
    loading: "Loading engine…",
    ready: "Engine ready",
    busy: "Evaluating…",
    failed: "Engine error",
  };
  engineStatus.replaceChildren(h("span.engine-dot"), h("span.hide-sm", {}, [text[state]]));
  engineStatus.title = `${ENGINE_LABEL}${detail ? ` — ${detail}` : ""}`;
  runButton.toggleAttribute("aria-busy", state === "busy");
}

type Change = "policy" | "schema" | "trace";

function changed(what: Change): void {
  dirty = true;
  revision++;
  if (what !== "trace" && pinnedRule !== null) {
    pinnedRule = null;
    if (policyView) spotlight(policyView, null);
  }
  trace.markStale();
  scheduleEvaluate();
}

const scheduleEvaluate = debounce(() => evaluate(false), 220);

async function evaluate(force: boolean): Promise<void> {
  const rev = revision;
  const run = autoRun || force;
  let response: EvaluateResponse | null;
  try {
    response = await engine.evaluate({ schema: ws.schema, policy: ws.policy, providers: ws.providers, events: ws.events, run });
  } catch (error) {
    if (rev !== revision) return;
    showAlert("error", "The engine stopped", String((error as Error).message ?? error), true);
    return;
  }
  if (!response || rev !== revision) return; // superseded by a newer edit
  apply(response, rev);
}

function apply({ analysis: a, run }: EvaluateResponse, rev: number): void {
  analysis = a;
  const policyProblems = a.problems.filter((p) => p.source === "policy");
  const schemaProblems = a.problems.filter((p) => p.source === "schema");
  if (policyView) showProblems(policyView, policyProblems);
  if (schemaView) showProblems(schemaView, schemaProblems);
  const badge = (ps: Problem[]) => {
    const errors = ps.filter((p) => p.severity === "error").length;
    return [ps.length ? String(ps.length) : "", errors ? "error" : "warning"] as const;
  };
  editorTabs.setBadge("policy", ...badge(policyProblems));
  editorTabs.setBadge("schema", ...badge(schemaProblems));
  paintStatus(a);

  if (run) {
    outcomes = run.outcomes;
    outcomesRevision = rev;
  } else if (!a.valid) {
    outcomes = null;
  }
  trace.setAnalysis(a);
  trace.setOutcomes(outcomes, outcomesRevision !== rev);
  renderSummary(summaryEl, ws.events, outcomesRevision === rev ? outcomes : null, (i) => trace.focusEvent(i));
  insights.update(a, outcomesRevision === rev ? outcomes : null);

  if (!a.valid) {
    const first = a.problems.find((p) => p.severity === "error");
    showAlert(
      "warn",
      "Nothing was evaluated",
      `Dogwood fails closed: fix the ${first?.source === "schema" ? "schema" : "policy"} before the trace can run.${first ? ` ${first.message}` : ""}`,
    );
    liveRegion.textContent = "The policy has errors. Nothing was evaluated.";
  } else if (run) {
    hideAlert();
    liveRegion.textContent = announcement(run.outcomes);
  } else {
    hideAlert();
  }
}

function paintStatus(a: Analysis): void {
  const errors = a.problems.filter((p) => p.severity === "error").length;
  const warnings = a.problems.length - errors;
  const button = (text: string, cls: string) =>
    h(`button.status-pill.${cls}`, { type: "button", onclick: () => insights.showProblems() }, [text]);
  statusLeft.replaceChildren(
    errors
      ? button(`${errors} error${errors > 1 ? "s" : ""}${warnings ? `, ${warnings} warning${warnings > 1 ? "s" : ""}` : ""}`, "bad")
      : warnings
        ? button(`Valid, ${warnings} warning${warnings > 1 ? "s" : ""}`, "warn")
        : h("span.status-pill.good", {}, [icon(ICONS.check), "Valid"]),
    a.ruleCount ? h("span.status-meta", {}, [`${a.ruleCount} rule${a.ruleCount > 1 ? "s" : ""}`]) : "",
    a.providerCalls.length
      ? h("button.status-meta.status-link", { type: "button", title: "Show the information providers", onclick: () => editorTabs.select("providers") }, [
          `calls ${a.providerCalls.join(", ")}`,
        ])
      : "",
  );
  statusRight.replaceChildren(
    a.selfContained === null
      ? ""
      : h(
          "span.status-meta",
          {
            title: a.selfContained
              ? "Reproducible by plain Cedar"
              : "Needs Dogwood at authorization time, for its temporal conditions or information providers",
          },
          [a.selfContained ? "pure Cedar" : "needs Dogwood runtime"],
        ),
    h("a.status-meta.status-link", { href: "./THIRD-PARTY-NOTICES.txt", target: "_blank", rel: "noopener", title: "Engine version and third-party licenses" }, [ENGINE_LABEL]),
  );
}

function showAlert(tone: "warn" | "error", title: string, message: string, retry = false): void {
  alertEl.hidden = false;
  alertEl.className = `alert alert-${tone}`;
  alertEl.replaceChildren(
    icon(ICONS.alert),
    h("div.alert-text", {}, [h("strong", {}, [title]), h("span", {}, [message])]),
    retry ? h("button.btn.btn-sm", { type: "button", onclick: () => evaluate(true) }, ["Retry"]) : "",
  );
}
function hideAlert(): void {
  alertEl.hidden = true;
}

// ── Rule spotlight & navigation ─────────────────────────────────────────────

function ruleSpan(rule: number) {
  return analysis?.rules.find((r) => r.index === rule)?.span ?? null;
}

function hoverRule(rule: number | null): void {
  if (!policyView) return;
  spotlight(policyView, rule === null ? (pinnedRule === null ? null : ruleSpan(pinnedRule)) : ruleSpan(rule));
}

function selectRule(rule: number): void {
  if (!policyView) return;
  pinnedRule = rule;
  editorTabs.select("policy");
  spotlight(policyView, ruleSpan(rule), true);
}

function jumpTo(p: Problem): void {
  const view = p.source === "schema" ? schemaView : policyView;
  if (!view || !p.ranges.length) return;
  editorTabs.select(p.source === "schema" ? "schema" : "policy");
  focusAt(view, p.ranges[0].from);
}

// ── Loading workspaces ────────────────────────────────────────────────────

function load(next: Workspace, example: Example | null): void {
  ws.schema = next.schema;
  ws.policy = next.policy;
  ws.events = next.events;
  ws.providers = next.providers;
  ws.providersFrom = next.providersFrom;
  providersView.set(ws.providers);
  editorTabs.setHidden("providers", ws.providers === null);
  currentExample = example;
  dirty = false;
  pinnedRule = null;
  outcomes = null;
  revision++;
  if (policyView) replaceDoc(policyView, ws.policy);
  if (schemaView) replaceDoc(schemaView, ws.schema);
  // replaceDoc fires onChange; the workspace is pristine nonetheless.
  dirty = false;
  picker.setCurrent(example);
  blurbEl.textContent = example?.blurb ?? "Opened from a shared link.";
  resetButton.hidden = !example;
  trace.setEvents(ws.events);
  renderSummary(summaryEl, ws.events, null, () => {});
  editorTabs.select("policy");
  evaluate(true);
}

function writeHash(hash: string): void {
  lastWrittenHash = hash;
  history.replaceState(null, "", hash ? `#${hash}` : location.pathname + location.search);
}

function loadExample(example: Example, reset = false): void {
  const question = reset ? "Discard your changes to this example?" : `Discard your changes and load “${example.name}”?`;
  if (dirty && !confirm(question)) return;
  load(workspaceFor(example), example);
  writeHash(example.id);
}

async function loadFromHash(): Promise<void> {
  const hash = location.hash.replace(/^#/, "");
  if (isSharedHash(hash)) {
    try {
      load(await decodeWorkspace(hash), null);
      lastWrittenHash = hash;
      return;
    } catch {
      toast("That link could not be opened: it is damaged or not a playground link.");
    }
  }
  let id = "";
  try {
    id = decodeURIComponent(hash);
  } catch {
    /* malformed escape: treat as unknown */
  }
  const example = exampleById(id) ?? EXAMPLES[0];
  load(workspaceFor(example), example);
  writeHash(example.id);
}

window.addEventListener("hashchange", () => {
  const hash = location.hash.replace(/^#/, "");
  if (hash === lastWrittenHash) return;
  if (dirty && !confirm("Discard your changes and open the linked workspace?")) {
    writeHash(lastWrittenHash);
    return;
  }
  void loadFromHash();
});

// ── Sharing & clipboard ───────────────────────────────────────────────────

async function share(): Promise<void> {
  try {
    const hash = await encodeWorkspace(ws);
    writeHash(hash);
    const url = location.href;
    await copy(url, url.length > 8000 ? "Link copied (it is long: some apps may truncate it)" : "Link copied to clipboard");
  } catch {
    toast("Could not create a link in this browser.");
  }
}

async function copy(text: string, message: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast(message);
  } catch {
    toast("Copy failed: your browser blocked clipboard access.");
  }
}

function toast(message: string, action?: { label: string; run: () => void }): void {
  const el = h("div.toast", {}, [h("span", {}, [message])]);
  const close = () => {
    el.classList.add("leaving");
    setTimeout(() => el.remove(), 200);
  };
  if (action) {
    el.append(
      h("button.btn-link", { type: "button", onclick: () => { action.run(); close(); } }, [action.label]),
    );
  }
  toastHost.append(el);
  setTimeout(close, action ? 6000 : 3200);
}

// ── Keyboard ──────────────────────────────────────────────────────────────

window.addEventListener("keydown", (e) => {
  if (e.defaultPrevented) return; // handled by an editor
  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
    e.preventDefault();
    evaluate(true);
  } else if (e.key === "Escape" && pinnedRule !== null && policyView) {
    pinnedRule = null;
    spotlight(policyView, null);
  }
});

window.addEventListener("beforeunload", (e) => {
  if (dirty) e.preventDefault();
});

// ── Start ─────────────────────────────────────────────────────────────────

engine.warmUp();
void loadFromHash();

