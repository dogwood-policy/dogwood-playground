// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import type { Field, Outcome, TraceEvent, Workspace } from "../engine/types.ts";
import raw from "./examples.json" with { type: "json" };

export interface RawEvent {
  action: string;
  kind: string;
  timestamp: number;
  principal?: string;
  resource?: string;
  input?: Record<string, string>;
  output?: Record<string, string>;
}

export interface Example {
  id: string;
  name: string;
  group: string;
  blurb: string;
  /** Language features the example demonstrates (keys of {@link FEATURES}). */
  features: FeatureId[];
  schema: string;
  policy: string;
  /** `providers.json` declarations (with inline Rhai), for provider examples. */
  providers?: object;
  events: RawEvent[];
  /** Verdict stream the regression suite expects; not shown in the UI. */
  expected: Outcome[];
  /** Indices of events whose verdict is expected to carry evaluation errors. */
  expectedErrors?: number[];
}

/** The language features examples are classified by, in display order. */
export const FEATURES = {
  cedar: { label: "Plain Cedar", hint: "No temporal condition: reproducible by Cedar alone" },
  formerly: { label: "formerly", hint: "Something happened within a past window" },
  since: { label: "since", hint: "Something has held (or not happened) since an event" },
  aggregation: { label: "count · sum · distinct", hint: "Aggregate matching past events over a window" },
  bind: { label: "bind", hint: "Name an aggregate and compare it with the request" },
  responses: { label: "Responses", hint: "Match on response events and tool outputs" },
  providers: { label: "Information providers", hint: "Values computed at authorization time by declared code" },
  enums: { label: "Enums", hint: "Provider outputs from a fixed list of values" },
  guardrails: { label: "guardrails", hint: "The `when guardrails { … }` clause" },
} as const;

export type FeatureId = keyof typeof FEATURES;

export const EXAMPLES: readonly Example[] = raw as Example[];

let seq = 0;
export function newId(): string {
  return `ev${(seq++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

const fields = (obj?: Record<string, string>): Field[] =>
  Object.entries(obj ?? {}).map(([key, value]) => ({ key, value: String(value) }));

export function fromRawEvent(e: RawEvent): TraceEvent {
  return {
    id: newId(),
    action: e.action,
    kind: e.kind || "request",
    timestamp: e.timestamp ?? 0,
    principal: e.principal ?? "",
    resource: e.resource ?? "",
    input: fields(e.input),
    output: fields(e.output),
  };
}

export function toRawEvent(e: TraceEvent): RawEvent {
  const out: RawEvent = { action: e.action, kind: e.kind, timestamp: e.timestamp };
  if (e.principal) out.principal = e.principal;
  if (e.resource) out.resource = e.resource;
  const rec = (fs: Field[]) => Object.fromEntries(fs.filter((f) => f.key.trim()).map((f) => [f.key, f.value]));
  if (e.input.length) out.input = rec(e.input);
  if (e.output.length) out.output = rec(e.output);
  return out;
}

/** A fresh, independently editable copy of an example. */
export function workspaceFor(example: Example): Workspace {
  return {
    schema: example.schema,
    policy: example.policy,
    events: example.events.map(fromRawEvent),
    ...providersOf(example),
  };
}

/** The bundled provider declarations of an example, as a workspace carries them. */
export function providersOf(example: Example | undefined): Pick<Workspace, "providers" | "providersFrom"> {
  return example?.providers
    ? { providers: JSON.stringify(example.providers, null, 2), providersFrom: example.id }
    : { providers: null, providersFrom: null };
}

export function exampleById(id: string): Example | undefined {
  return EXAMPLES.find((e) => e.id === id);
}

export function groupedExamples(): { group: string; examples: Example[] }[] {
  const groups = new Map<string, Example[]>();
  for (const ex of EXAMPLES) {
    if (!groups.has(ex.group)) groups.set(ex.group, []);
    groups.get(ex.group)!.push(ex);
  }
  return [...groups].map(([group, examples]) => ({ group, examples }));
}
