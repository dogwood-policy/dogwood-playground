// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// Shapes shared by the UI, the engine worker and the tests. Engine report
// types come straight from @aws/dogwood-wasm; these are the playground's own
// authored-trace model and the summarised results the worker sends back.

/** A `name = value` pair as typed in the trace editor. */
export interface Field {
  key: string;
  value: string;
}

/** One event as authored in the UI. */
export interface TraceEvent {
  id: string;
  /** Fully qualified action id, e.g. `Drupe::Action::Read`. */
  action: string;
  /** Event kind: `request` decides; other declared kinds only record history. */
  kind: string;
  /** Seconds. */
  timestamp: number;
  /** Cedar entity literal, e.g. `Drupe::User::"alice"`. Optional. */
  principal: string;
  resource: string;
  /** Logged into the temporal record AND supplied to the Cedar request context. */
  input: Field[];
  /** Logged into the temporal record only (a tool's result). */
  output: Field[];
}

export interface Workspace {
  schema: string;
  policy: string;
  events: TraceEvent[];
  /**
   * `providers.json` text, or null for none. Always a bundled example's
   * declarations, never user input: the playground does not run
   * user-written provider code (see `providersFrom`).
   */
  providers: string | null;
  /** Id of the example whose providers are in use (what share links carry). */
  providersFrom: string | null;
}

export type Severity = "error" | "warning" | "advice";

/** A diagnostic located in one of the two editors (UTF-16 offsets). */
export interface Problem {
  source: "policy" | "schema" | "providers";
  severity: Severity;
  message: string;
  help?: string;
  code?: string;
  /** UTF-16 ranges into the editor named by `source`. */
  ranges: { from: number; to: number; message?: string }[];
  /** How many near-identical diagnostics (e.g. the same error once per action) this stands for. */
  similar?: number;
}

/** Attribute names and Cedar type names of a record (best-effort, for hints). */
export type AttrShape = Record<string, string>;

export interface ActionShape {
  principalTypes: string[];
  resourceTypes: string[];
  input: AttrShape;
  output: AttrShape;
}

export interface ExplainedRule {
  /** Zero-based rule index, the number `determining_rules` refers to. */
  index: number;
  /** "Rule 3", or the rule's `@id` when it has one. */
  label: string;
  text: string;
  /** UTF-16 span into the policy, if Dogwood reported one. */
  span?: { from: number; to: number };
}

export interface Analysis {
  /** True when the policy validated against the schema: only then is a trace run. */
  valid: boolean;
  problems: Problem[];
  ruleCount: number;
  /** Information providers the policy calls. */
  providerCalls: string[];
  explainPreamble: string;
  rules: ExplainedRule[];
  cedarPolicies: string;
  cedarSchema: string;
  selfContained: boolean | null;
  actions: string[];
  eventKinds: string[];
  decisionKinds: string[];
  shapes: Record<string, ActionShape>;
}

export type Outcome = "allow" | "deny" | "observed" | "rejected";

export interface EventOutcome {
  outcome: Outcome;
  /** Zero-based indices of the rules that determined the verdict. */
  rules: number[];
  /** Evaluation errors (a deny with errors is a fail-closed failure). */
  errors: string[];
  /** Why the authorizer refused the event (it was not recorded into history). */
  rejection?: string;
}

export interface RunResult {
  outcomes: EventOutcome[];
}

export interface EvaluateRequest {
  schema: string;
  policy: string;
  events: TraceEvent[];
  providers: string | null;
  /** False to only analyse the policy (live validation without running the trace). */
  run: boolean;
}

export interface EvaluateResponse {
  analysis: Analysis;
  /** Null when the policy is invalid: Dogwood fails closed, nothing is decided. */
  run: RunResult | null;
}
