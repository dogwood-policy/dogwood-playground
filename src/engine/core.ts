// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// The playground's whole interface to Dogwood. Every parse, validation,
// lowering and decision is made by @aws/dogwood-wasm; this module only
// marshals the authored trace into the bindings' `EventInput` shape and
// summarises their reports for display. It never decides anything itself.
//
// The bindings are passed in (rather than imported) so the same code runs in
// the browser worker and under `node --test` against the npm package.

import type * as Dogwood from "@aws/dogwood-wasm";
import type {
  DogwoodValue,
  EntityRef,
  EventInput,
  Label,
  Diagnostic,
  DogwoodDiagnostic,
} from "@aws/dogwood-wasm";
import type {
  ActionShape,
  Analysis,
  AttrShape,
  EvaluateRequest,
  EvaluateResponse,
  EventOutcome,
  ExplainedRule,
  Field,
  Problem,
  RunResult,
  TraceEvent,
} from "./types.ts";

export type DogwoodModule = typeof Dogwood;

// ── Offsets ────────────────────────────────────────────────────────────

/**
 * Dogwood labels and spans are UTF-8 byte offsets into the source; editors
 * index UTF-16 code units. Returns a converter for one source string.
 */
export function byteOffsetMapper(source: string): (byte: number) => number {
  // eslint-disable-next-line no-control-regex
  if (/^[\x00-\x7f]*$/.test(source)) {
    return (byte) => Math.max(0, Math.min(byte, source.length));
  }
  // starts[i] = byte offset of UTF-16 index i.
  const starts = new Array<number>(source.length + 1);
  let bytes = 0;
  for (let i = 0; i < source.length; i++) {
    starts[i] = bytes;
    const code = source.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < source.length) {
      // Surrogate pair: 4 bytes for the code point, the low half adds none.
      bytes += 4;
      starts[++i] = bytes;
      continue;
    } else bytes += 3;
  }
  starts[source.length] = bytes;
  return (byte) => {
    let lo = 0;
    let hi = source.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= byte) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
}

// ── Diagnostics ────────────────────────────────────────────────────────

/** A thrown `DogwoodError` (anything else, e.g. a wasm trap, is not one). */
export function isDogwoodError(error: unknown): error is Error & { diagnostic: DogwoodDiagnostic } {
  return (
    error instanceof Error &&
    typeof (error as { diagnostic?: unknown }).diagnostic === "object" &&
    (error as { diagnostic?: unknown }).diagnostic !== null
  );
}

function toProblem(
  diagnostic: Diagnostic | DogwoodDiagnostic,
  source: Problem["source"],
  text: string,
): Problem {
  const map = byteOffsetMapper(text);
  const ranges = (diagnostic.labels ?? []).map((label: Label) => {
    const from = map(label.start);
    const to = Math.max(from, map(label.start + label.len));
    return { from, to, message: label.message };
  });
  const related = "related" in diagnostic ? (diagnostic.related ?? []) : [];
  const help = [diagnostic.help, ...related.map((r) => r.message)].filter(Boolean).join("\n");
  return {
    source,
    severity: diagnostic.severity,
    message: diagnostic.message,
    code: diagnostic.code,
    help: help || undefined,
    ranges,
  };
}

/** Convert a thrown Dogwood error into a problem; rethrow anything else. */
function caught(error: unknown, source: Problem["source"], text: string): Problem {
  if (!isDogwoodError(error)) throw error;
  const problem = toProblem(error.diagnostic, source, text);
  if (/not a declared information provider/.test(problem.message) && !problem.help) {
    problem.help =
      "The playground only runs the information providers bundled with its examples (see the Information providers group).";
  }
  return problem;
}

// ── Schema-derived hints (display only) ──────────────────────────────────

interface JsonType {
  type?: string;
  name?: string;
  element?: JsonType;
  attributes?: Record<string, JsonType & { required?: boolean }>;
}

interface JsonNamespace {
  commonTypes?: Record<string, JsonType>;
  actions?: Record<
    string,
    { appliesTo?: { principalTypes?: string[]; resourceTypes?: string[]; context?: JsonType } }
  >;
}

function qualify(ns: string, name: string): string {
  return name.includes("::") || ns === "" ? name : `${ns}::${name}`;
}

function typeName(t: JsonType | undefined): string {
  if (!t) return "?";
  if (t.type === "Set") return `Set<${typeName(t.element)}>`;
  if (t.type === "Record") return "Record";
  return (t.name ?? t.type ?? "?").replace(/^__cedar::/, "");
}

/**
 * Per-action principal/resource types and `input` / `output` attribute types,
 * read from the Cedar schema JSON that `lower` emits. Used only for editor
 * hints and value typing; the engine still checks every event.
 */
export function actionShapes(schemaJson: string): Record<string, ActionShape> {
  const shapes: Record<string, ActionShape> = {};
  let parsed: Record<string, JsonNamespace>;
  try {
    parsed = JSON.parse(schemaJson) as Record<string, JsonNamespace>;
  } catch {
    return shapes;
  }
  for (const [ns, body] of Object.entries(parsed)) {
    const common = body.commonTypes ?? {};
    const resolve = (t: JsonType | undefined, depth = 0): JsonType | undefined => {
      if (!t || depth > 16) return t;
      if (t.type === "Record") return t;
      const local = t.name?.startsWith(`${ns}::`) ? t.name.slice(ns.length + 2) : t.name;
      if (local && common[local]) return resolve(common[local], depth + 1);
      return t;
    };
    const record = (t: JsonType | undefined): AttrShape => {
      const r = resolve(t);
      const out: AttrShape = {};
      for (const [k, v] of Object.entries(r?.attributes ?? {})) {
        const resolved = resolve(v);
        out[k] = resolved?.type === "Record" ? "Record" : typeName(resolved);
      }
      return out;
    };
    for (const [id, action] of Object.entries(body.actions ?? {})) {
      const applies = action.appliesTo ?? {};
      const context = resolve(applies.context);
      const attrs = context?.attributes ?? {};
      shapes[`${ns === "" ? "" : `${ns}::`}Action::${id}`] = {
        principalTypes: (applies.principalTypes ?? []).map((n) => qualify(ns, n)),
        resourceTypes: (applies.resourceTypes ?? []).map((n) => qualify(ns, n)),
        input: record(attrs.input),
        output: record(attrs.output),
      };
    }
  }
  return shapes;
}

// ── Explain ──────────────────────────────────────────────────────────────

/**
 * Split Dogwood's explanation text into one entry per rule. Each rule's
 * phrase template starts with its title line (`Rule 3`, or `@id("…")` for an
 * annotated rule), which also heads that rule's block in the text.
 */
function splitExplanation(
  text: string,
  rules: { template: string; span?: [number, number] }[],
  policy: string,
): { preamble: string; rules: ExplainedRule[] } {
  const map = byteOffsetMapper(policy);
  const titles = rules.map((r) => r.template.split("\n", 1)[0]);
  const starts: number[] = [];
  let from = 0;
  for (const title of titles) {
    const inner = text.indexOf(`\n${title}\n`, from);
    const at = text.startsWith(`${title}\n`, from) ? from : inner < 0 ? -1 : inner + 1;
    if (at < 0) return { preamble: "", rules: [] };
    starts.push(at);
    from = at + title.length;
  }
  const preamble = rules.length ? text.slice(0, starts[0]).trim() : text.trim();
  return {
    preamble,
    rules: rules.map((rule, index) => {
      const title = titles[index];
      const id = /^@id\("((?:[^"\\]|\\.)*)"\)$/.exec(title);
      const body = text.slice(starts[index] + title.length + 1, starts[index + 1] ?? text.length);
      return {
        index,
        label: id ? id[1] : `Rule ${index + 1}`,
        text: body.trim(),
        span: rule.span ? { from: map(rule.span[0]), to: map(rule.span[1]) } : undefined,
      };
    }),
  };
}

// ── Analysis ─────────────────────────────────────────────────────────────

/**
 * Check the schema, validate the policy against it and, when valid, collect
 * everything the UI shows about it. Never throws a DogwoodError: those become
 * problems. Anything else (a wasm trap) propagates.
 */
export function analyze(dw: DogwoodModule, schema: string, policy: string, providers: string | null = null): Analysis {
  const problems: Problem[] = [];
  const analysis: Analysis = {
    valid: false,
    problems,
    ruleCount: 0,
    providerCalls: [],
    explainPreamble: "",
    rules: [],
    selfContained: null,
    actions: [],
    eventKinds: [],
    decisionKinds: [],
    shapes: {},
  };

  let schemaOk = false;
  try {
    const report = dw.checkActionSchema(schema);
    schemaOk = report.ok;
    // `warnings` is omitted (not empty) when there are none, despite the .d.ts.
    for (const w of report.warnings ?? []) problems.push({ source: "schema", severity: "warning", message: w, ranges: [] });
    if (!report.ok) problems.push({ source: "schema", severity: "error", message: "invalid action schema", ranges: [] });
  } catch (error) {
    problems.push(caught(error, "schema", schema));
  }

  if (providers !== null) {
    try {
      const report = dw.checkProviders(providers);
      for (const w of report.warnings ?? []) problems.push({ source: "providers", severity: "warning", message: w, ranges: [] });
      if (!report.ok) problems.push({ source: "providers", severity: "error", message: "invalid providers.json", ranges: [] });
    } catch (error) {
      problems.push(caught(error, "providers", providers));
    }
  }

  let parsed = false;
  try {
    const report = dw.checkParse(policy, null, providers);
    analysis.ruleCount = report.policy_count;
    analysis.providerCalls = [...new Set(report.policies.flatMap((p) => p.provider_invocations))].sort();
    for (const name of new Set(report.policies.flatMap((p) => p.undeclared_providers))) {
      problems.push({
        source: "policy",
        severity: "error",
        message: `\`${name}\` is not an information provider of this workspace`,
        help: providers === null
          ? "This workspace has no information providers. Open an example from the Information providers group to use some."
          : "Only the providers declared in the providers tab can be called.",
        ranges: [],
      });
    }
    parsed = true;
  } catch (error) {
    problems.push(caught(error, "policy", policy));
  }

  if (schemaOk && parsed) {
    try {
      const report = dw.validate(policy, schema, null, providers);
      for (const d of report.errors ?? []) problems.push(toProblem(d, "policy", policy));
      for (const d of report.warnings ?? []) problems.push(toProblem(d, "policy", policy));
      analysis.valid = report.passed;
    } catch (error) {
      problems.push(caught(error, "policy", policy));
    }
  }

  if (parsed) {
    try {
      const report = dw.explain(policy, schemaOk ? schema : null, null, providers);
      const { preamble, rules } = splitExplanation(report.text, report.informalization.rules, policy);
      analysis.explainPreamble = preamble;
      analysis.rules = rules;
    } catch (error) {
      if (!isDogwoodError(error)) throw error;
      // Explanation is a convenience; its failure is already covered by validation.
    }
  }

  if (analysis.valid) {
    try {
      const art = dw.lower(policy, schema, null, providers);
      analysis.selfContained = art.self_contained;
      analysis.shapes = actionShapes(art.cedar_schema_json);
    } catch (error) {
      problems.push(caught(error, "policy", policy));
      analysis.valid = false;
    }
  }

  if (analysis.valid) {
    let auth: Dogwood.DogwoodAuthorizer | undefined;
    try {
      auth = new dw.DogwoodAuthorizer(policy, schema, null, providers);
      analysis.actions = auth.actions;
      analysis.eventKinds = auth.eventKinds;
      analysis.decisionKinds = auth.decisionKinds;
    } catch (error) {
      problems.push(caught(error, "policy", policy));
      analysis.valid = false;
    } finally {
      auth?.free();
    }
  }

  analysis.problems = mergeSimilar(problems);
  return analysis;
}

/**
 * Cedar validates a rule once per action it could apply to, so one mistake
 * can yield the same diagnostic for every action. Keep the first of each
 * group of diagnostics at the same place with the same code and help.
 */
function mergeSimilar(problems: Problem[]): Problem[] {
  const out: Problem[] = [];
  const seen = new Map<string, Problem>();
  for (const p of problems) {
    if (!p.ranges.length) {
      out.push(p);
      continue;
    }
    const key = JSON.stringify([p.source, p.severity, p.code, p.help, p.ranges.map((r) => [r.from, r.to])]);
    const first = seen.get(key);
    if (first) first.similar = (first.similar ?? 1) + 1;
    else {
      seen.set(key, p);
      out.push(p);
    }
  }
  return out;
}

// ── Trace marshalling ──────────────────────────────────────────────────────

/** A trace field the playground could not turn into an event value. */
export class TraceInputError extends Error {}

const ENTITY_LITERAL = /^((?:[A-Za-z_][A-Za-z0-9_]*::)*[A-Za-z_][A-Za-z0-9_]*)::"((?:[^"\\]|\\.)*)"$/;

/** Parse a Cedar entity literal `Ns::Type::"id"` into a structured reference. */
export function parseEntityLiteral(text: string): EntityRef | null {
  const m = ENTITY_LITERAL.exec(text.trim());
  if (!m) return null;
  try {
    return { type: m[1], id: JSON.parse(`"${m[2]}"`) as string };
  } catch {
    return null;
  }
}

function fromJson(value: unknown): DogwoodValue {
  if (value === null || typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number") {
    return Number.isSafeInteger(value) ? value : { __decimal: String(value) };
  }
  if (Array.isArray(value)) return value.map(fromJson);
  const out: Record<string, DogwoodValue> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = fromJson(v);
  return out as DogwoodValue;
}

const INTEGER = /^-?\d+$/;
const DECIMAL = /^-?\d+\.\d+$/;

/**
 * Turn the text typed for a field into a Dogwood value. When the schema
 * declares the field's type it is honoured (so `"007"` stays a String where a
 * String is expected); otherwise the text is auto-typed. JSON (a quoted
 * string, array or object) is always taken literally.
 */
export function toValue(raw: string, declared?: string): DogwoodValue {
  const text = raw.trim();
  if (/^["[{]/.test(text)) {
    try {
      return fromJson(JSON.parse(text));
    } catch {
      // Not JSON after all: fall through and treat it as text.
    }
  }
  const integer = (): DogwoodValue | undefined => {
    if (!INTEGER.test(text)) return undefined;
    const n = Number(text);
    // Beyond 2^53 a JS number would round silently; leave such digits as
    // text so the engine reports the type mismatch instead.
    return Number.isSafeInteger(n) ? n : undefined;
  };
  switch (declared) {
    case "String":
      return raw;
    case "Long":
      return integer() ?? raw;
    case "Bool":
      return text === "true" ? true : text === "false" ? false : raw;
    case "decimal":
      return { __decimal: text };
    case undefined:
    case "?":
      break;
    default: {
      const entity = parseEntityLiteral(text);
      if (entity) return { __entity: entity };
      return raw;
    }
  }
  if (text === "true") return true;
  if (text === "false") return false;
  const n = integer();
  if (n !== undefined) return n;
  if (DECIMAL.test(text)) return { __decimal: text };
  const entity = parseEntityLiteral(text);
  if (entity) return { __entity: entity };
  return raw;
}

/** The Cedar-ish type a value will be sent as, for the trace editor badges. */
export function describeValue(value: DogwoodValue): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return "Bool";
  if (typeof value === "number") return "Long";
  if (typeof value === "string") return "String";
  if (Array.isArray(value)) return "Set";
  if ("__entity" in value && Object.keys(value).length === 1) return "Entity";
  if ("__decimal" in value && Object.keys(value).length === 1) return "decimal";
  return "Record";
}

function record(fields: Field[], declared: AttrShape | undefined): Record<string, DogwoodValue> {
  const out: Record<string, DogwoodValue> = {};
  for (const f of fields) {
    const key = f.key.trim();
    if (key === "") continue;
    out[key] = toValue(f.value, declared?.[key]);
  }
  return out;
}

function entityRef(text: string, role: string): EntityRef | undefined {
  if (text.trim() === "") return undefined;
  const ref = parseEntityLiteral(text);
  if (!ref) throw new TraceInputError(`${role} \`${text.trim()}\` is not an entity literal like Ns::Type::"id"`);
  return ref;
}

/**
 * The authored event as the bindings' `EventInput`. `input` fields are
 * supplied both to the logged temporal record and to the Cedar request
 * context (the two are distinct in Dogwood); `output` fields are logged only.
 */
export function toEventInput(ev: TraceEvent, shape?: ActionShape): EventInput {
  const input = record(ev.input, shape?.input);
  const output = record(ev.output, shape?.output);
  const out: EventInput = {
    action: ev.action.trim(),
    kind: ev.kind,
    timestamp: ev.timestamp,
  };
  const principal = entityRef(ev.principal, "principal");
  const resource = entityRef(ev.resource, "resource");
  if (principal) out.principal = principal;
  if (resource) out.resource = resource;
  const logged: Record<string, Record<string, DogwoodValue>> = {};
  if (Object.keys(input).length) logged.input = input;
  if (Object.keys(output).length) logged.output = output;
  if (Object.keys(logged).length) out.logged = logged;
  if (Object.keys(input).length) out.context = { input };
  return out;
}

// ── Running a trace ───────────────────────────────────────────────────────

/**
 * Feed the trace, in order, to one fresh `DogwoodAuthorizer` (one history).
 * An event the authorizer refuses is reported as rejected and, exactly as the
 * bindings specify, is not recorded into history; later events still run.
 */
export function runTrace(
  dw: DogwoodModule,
  schema: string,
  policy: string,
  events: TraceEvent[],
  shapes: Record<string, ActionShape> = {},
  providers: string | null = null,
): RunResult {
  const auth = new dw.DogwoodAuthorizer(policy, schema, null, providers);
  try {
    const outcomes: EventOutcome[] = events.map((ev) => {
      let input: EventInput;
      try {
        input = toEventInput(ev, shapes[ev.action.trim()]);
      } catch (error) {
        if (error instanceof TraceInputError) {
          return { outcome: "rejected", rules: [], errors: [], rejection: error.message };
        }
        throw error;
      }
      let decision: Dogwood.AuthorizerDecision | undefined;
      try {
        decision = auth.isAuthorized(input);
      } catch (error) {
        if (!isDogwoodError(error)) throw error;
        return { outcome: "rejected", rules: [], errors: [], rejection: error.message };
      }
      if (decision === undefined) return { outcome: "observed", rules: [], errors: [] };
      return {
        outcome: decision.allowed ? "allow" : "deny",
        rules: decision.determining_rules,
        errors: decision.errors,
      };
    });
    return { outcomes };
  } finally {
    auth.free();
  }
}

/**
 * Answer one request from the page: analyse the policy (unless an analysis of
 * the same schema, policy and providers is passed in) and, if asked, run the
 * trace. Fails closed: a policy Dogwood did not validate is never run.
 */
export function evaluate(
  dw: DogwoodModule,
  { schema, policy, providers, events, run }: EvaluateRequest,
  analysis: Analysis = analyze(dw, schema, policy, providers),
): EvaluateResponse {
  return {
    analysis,
    run: analysis.valid && run ? runTrace(dw, schema, policy, events, analysis.shapes, providers) : null,
  };
}
