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
  schema: string;
  policy: string;
  events: RawEvent[];
  /** Verdict stream the regression suite expects; not shown in the UI. */
  expected: Outcome[];
}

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
  return { schema: example.schema, policy: example.policy, events: example.events.map(fromRawEvent) };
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
