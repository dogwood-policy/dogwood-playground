// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// Runs the playground's engine layer against the real @aws/dogwood-wasm
// package (the Node build npm ships): every bundled example must produce its
// recorded verdict stream, and the marshalling/diagnostic helpers must map
// onto what Dogwood actually reports.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import {
  analyze,
  byteOffsetMapper,
  parseEntityLiteral,
  runTrace,
  toEventInput,
  toValue,
  type DogwoodModule,
} from "../src/engine/core.ts";
import { EXAMPLES, FEATURES, workspaceFor } from "../src/examples/index.ts";
import { decodeWorkspace, encodeWorkspace } from "../src/ui/share.ts";

const dw = createRequire(import.meta.url)("@aws/dogwood-wasm") as DogwoodModule;

for (const example of EXAMPLES) {
  test(`example ${example.id} produces its expected verdicts`, () => {
    const ws = workspaceFor(example);
    const analysis = analyze(dw, ws.schema, ws.policy, ws.providers);
    assert.deepEqual(
      analysis.problems.filter((p) => p.severity === "error"),
      [],
      "example must validate cleanly",
    );
    assert.equal(analysis.valid, true);
    assert.equal(analysis.rules.length, analysis.ruleCount, "one explanation per rule");
    for (const ev of ws.events) assert.ok(analysis.actions.includes(ev.action), `declared action ${ev.action}`);

    const run = runTrace(dw, ws.schema, ws.policy, ws.events, analysis.shapes, ws.providers);
    assert.deepEqual(
      run.outcomes.map((o) => o.outcome),
      example.expected,
    );
    run.outcomes.forEach((o, i) => {
      if (example.expectedErrors?.includes(i)) {
        assert.equal(o.outcome, "deny", "an evaluation error fails closed");
        assert.ok(o.errors.length > 0, `event ${i} carries the expected evaluation error`);
      } else {
        assert.deepEqual(o.errors, [], `no evaluation errors on event ${i}`);
      }
      for (const r of o.rules) assert.ok(r >= 0 && r < analysis.ruleCount, "determining rule index in range");
    });
  });

  test(`example ${example.id} is tagged with the features it uses`, () => {
    const ws = workspaceFor(example);
    const parse = dw.checkParse(ws.policy, null, ws.providers);
    const usesProviders = parse.policies.some((p) => p.provider_invocations.length > 0);
    const usesTemporal = parse.policies.some((p) => p.uses_temporal);
    assert.equal(example.features.includes("providers"), usesProviders, "providers tag");
    assert.equal(Boolean(example.providers), usesProviders, "bundles providers iff it calls them");
    assert.equal(example.features.includes("cedar"), !usesTemporal && !usesProviders, "Plain Cedar tag");
    const temporal = ["formerly", "since", "aggregation", "bind"] as const;
    assert.equal(temporal.some((f) => example.features.includes(f)), usesTemporal, "temporal feature tags");
    for (const f of example.features) assert.ok(f in FEATURES, `known feature ${f}`);
    if (example.features.includes("guardrails")) assert.match(ws.policy, /when\s+guardrails\s*\{/);
    if (example.features.includes("enums")) assert.ok("entityTypes" in (example.providers ?? {}));
    if (ws.providers) assert.equal(dw.checkProviders(ws.providers).ok, true);
  });
}

test("rule spans point at the rules in a policy with non-ASCII text", () => {
  const ex = EXAMPLES.find((e) => /[^\x00-\x7f]/.test(e.policy) && e.policy.includes("forbid"));
  assert.ok(ex, "an example with non-ASCII text in its policy");
  const analysis = analyze(dw, ex.schema, ex.policy);
  for (const rule of analysis.rules) {
    assert.ok(rule.span, "rule has a span");
    const text = ex.policy.slice(rule.span.from, rule.span.to);
    assert.match(text, /^(permit|forbid)\s*\(/);
    assert.match(text, /\)\s*(when|unless|;|$)|}$/);
  }
});

test("byte offsets map to UTF-16 offsets", () => {
  const src = "a…b😀c";
  const map = byteOffsetMapper(src);
  assert.equal(map(0), 0);
  assert.equal(map(1), 1); // …
  assert.equal(map(4), 2); // b
  assert.equal(map(5), 3); // 😀 (surrogate pair)
  assert.equal(map(9), 5); // c
  assert.equal(map(10), 6);
});

test("a syntax error is located in the policy", () => {
  const ex = EXAMPLES[0];
  const policy = `${ex.policy}\npermit(`;
  const analysis = analyze(dw, ex.schema, policy);
  assert.equal(analysis.valid, false);
  const p = analysis.problems.find((x) => x.source === "policy" && x.severity === "error");
  assert.ok(p);
  assert.ok(p.ranges[0].from >= ex.policy.length);
});

test("a type error is located and carries help", () => {
  const ex = EXAMPLES[0];
  const policy = ex.policy.replace("context.input.user", "context.input.usr");
  const analysis = analyze(dw, ex.schema, policy);
  assert.equal(analysis.valid, false);
  const p = analysis.problems.find((x) => x.severity === "error");
  assert.ok(p && p.ranges.length > 0);
  assert.equal(policy.slice(p.ranges[0].from, p.ranges[0].to).includes("usr"), true);
});

test("a schema error is reported against the schema", () => {
  const ex = EXAMPLES[0];
  const analysis = analyze(dw, `${ex.schema}\nnamespace {`, ex.policy);
  assert.equal(analysis.valid, false);
  assert.ok(analysis.problems.some((p) => p.source === "schema" && p.severity === "error"));
});

test("an out-of-order event is rejected and not recorded", () => {
  const ex = EXAMPLES.find((e) => e.id === "read-after-login")!;
  const ws = workspaceFor(ex);
  // Login at t=0, then a Read whose timestamp goes backwards.
  ws.events[0].timestamp = 100;
  ws.events[1].timestamp = 50;
  const run = runTrace(dw, ws.schema, ws.policy, ws.events);
  assert.equal(run.outcomes[1].outcome, "rejected");
  assert.match(run.outcomes[1].rejection ?? "", /before the previous event/);
});

test("a malformed principal is rejected without reaching the engine", () => {
  const ex = EXAMPLES[0];
  const ws = workspaceFor(ex);
  ws.events[0].principal = "alice";
  const run = runTrace(dw, ws.schema, ws.policy, ws.events);
  assert.equal(run.outcomes[0].outcome, "rejected");
});

test("field values follow the declared schema type", () => {
  assert.equal(toValue("007", "String"), "007");
  assert.equal(toValue("7", "Long"), 7);
  assert.equal(toValue("true", "Bool"), true);
  assert.deepEqual(toValue("1.50", "decimal"), { __decimal: "1.50" });
  assert.equal(toValue("7"), 7);
  assert.deepEqual(toValue('Ns::User::"a\\"b"'), { __entity: { type: "Ns::User", id: 'a"b' } });
  assert.deepEqual(toValue('["a", 1]'), ["a", 1]);
  assert.equal(toValue('"42"'), "42");
  assert.equal(toValue("99999999999999999999"), "99999999999999999999");
});

test("entity literals parse structurally", () => {
  assert.deepEqual(parseEntityLiteral('A::B::"x y"'), { type: "A::B", id: "x y" });
  assert.equal(parseEntityLiteral("A::B::x"), null);
  assert.equal(parseEntityLiteral('"x"'), null);
});

test("input goes to both logged and context, output only to logged", () => {
  const ev = toEventInput({
    id: "x",
    action: "N::Action::A",
    kind: "response",
    timestamp: 3,
    principal: 'N::U::"u"',
    resource: "",
    input: [{ key: "a", value: "1" }],
    output: [{ key: "ok", value: "true" }],
  });
  assert.deepEqual(ev, {
    action: "N::Action::A",
    kind: "response",
    timestamp: 3,
    principal: { type: "N::U", id: "u" },
    logged: { input: { a: 1 }, output: { ok: true } },
    context: { input: { a: 1 } },
  });
});

test("one mistake reported once per action is merged into one problem", () => {
  const ex = EXAMPLES.find((e) => e.id === "spend-limit-requests")!;
  const policy = `${ex.policy}\npermit(principal, action, resource) when { context.nope };`;
  const analysis = analyze(dw, ex.schema, policy);
  const errors = analysis.problems.filter((p) => p.severity === "error");
  assert.equal(errors.length, 1);
  assert.ok((errors[0].similar ?? 1) > 1);
});

test("@id-annotated rules are labelled by their id", () => {
  const ex = EXAMPLES.find((e) => e.id === "provider-threat-scan")!;
  const analysis = analyze(dw, ex.schema, ex.policy, workspaceFor(ex).providers);
  assert.deepEqual(analysis.rules.map((r) => r.label), ["permit_read", "forbid_severe"]);
  assert.match(analysis.rules[1].text, /^FORBID .*\n.*Vendor::ThreatScan/s);
  assert.deepEqual(analysis.providerCalls, ["Vendor::ThreatScan"]);
});

test("calling a provider the workspace does not declare is an error with guidance", () => {
  const ex = EXAMPLES.find((e) => e.id === "transfer-limit")!;
  const policy = ex.policy.replace("context.input.amount < 1000", 'Strings::Matches(context.input.user, "^a").matched');
  const analysis = analyze(dw, ex.schema, policy, null);
  assert.equal(analysis.valid, false);
  assert.ok(analysis.problems.some((p) => p.severity === "error" && /provider/.test(`${p.message} ${p.help}`)));
});

test("share links name the example whose providers they use, never carry provider code", async () => {
  const ex = EXAMPLES.find((e) => e.id === "provider-threat-scan")!;
  const ws = workspaceFor(ex);
  const hash = await encodeWorkspace(ws);
  const inflated = await new Response(
    new Blob([Buffer.from(hash.slice(2).replace(/-/g, "+").replace(/_/g, "/"), "base64")]).stream().pipeThrough(new DecompressionStream("deflate-raw")),
  ).text();
  assert.doesNotMatch(inflated, /evaluate|availableProviders/);
  assert.equal(JSON.parse(inflated).providers, ex.id);
  const back = await decodeWorkspace(`#${hash}`);
  assert.equal(back.providers, ws.providers);
  assert.equal(back.providersFrom, ex.id);
});

test("a share link cannot smuggle in its own providers", async () => {
  const encode = async (payload: unknown) => {
    const bytes = await new Response(
      new Blob([JSON.stringify(payload)]).stream().pipeThrough(new CompressionStream("deflate-raw")),
    ).arrayBuffer();
    return `#s=${Buffer.from(bytes).toString("base64url")}`;
  };
  const ex = EXAMPLES[0];
  const base = { v: 1, schema: ex.schema, policy: ex.policy, events: [] };
  // Provider declarations in the link are rejected outright...
  await assert.rejects(decodeWorkspace(await encode({ ...base, providers: ex })));
  await assert.rejects(decodeWorkspace(await encode({ ...base, providers: "no-such-example" })));
  await assert.rejects(decodeWorkspace(await encode({ ...base, providers: "transfer-limit" })));
  // ...and unknown fields are ignored.
  const ws = await decodeWorkspace(await encode({ ...base, availableProviders: { "X::Y": {} } }));
  assert.equal(ws.providers, null);
});
