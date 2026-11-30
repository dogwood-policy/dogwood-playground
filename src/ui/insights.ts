// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// The insights panel under the editors: Dogwood's diagnostics, its plain-
// language explanation of every rule, and the Cedar it lowers the policy to.

import type { EditorView } from "@codemirror/view";
import { h, icon } from "./dom.ts";
import { ICONS } from "./icons.ts";
import { createTabs, type Tabs } from "./tabs.ts";
import { createEditor, replaceDoc } from "./editor.ts";
import type { Analysis, EventOutcome, Problem } from "../engine/types.ts";

export interface InsightHandlers {
  onJump(problem: Problem): void;
  onRuleHover(rule: number | null): void;
  onRuleSelect(rule: number): void;
  onCopy(text: string, what: string): void;
}

export class Insights {
  readonly el: HTMLElement;
  private readonly tabs: Tabs;
  private readonly problems = h("div.insight-body.scroll");
  private readonly explain = h("div.insight-body.scroll");
  private readonly cedar = h("div.insight-body.cedar-body");
  private readonly cedarEditor: EditorView;
  private readonly cedarNote = h("div.cedar-note");
  private cedarMode: "policies" | "schema" = "policies";
  private analysis: Analysis | null = null;
  private readonly handlers: InsightHandlers;
  private readonly modeButtons: HTMLButtonElement[];

  constructor(handlers: InsightHandlers) {
    this.handlers = handlers;
    const mount = h("div.cedar-editor");
    this.cedarEditor = createEditor(mount, { doc: "", label: "Lowered Cedar (read-only)", readOnly: true });
    const mode = (m: "policies" | "schema", label: string) =>
      h("button.seg", {
        type: "button",
        "aria-pressed": String(m === this.cedarMode),
        onclick: () => {
          this.cedarMode = m;
          for (const b of this.modeButtons) b.setAttribute("aria-pressed", String(b.dataset.mode === m));
          this.paintCedar();
        },
        dataset: { mode: m },
      }, [label]);
    this.modeButtons = [mode("policies", "Policies"), mode("schema", "Schema")];
    this.cedar.append(
      h("div.cedar-toolbar", {}, [
        h("div.segmented", { role: "group", "aria-label": "Lowered artifact" }, this.modeButtons),
        this.cedarNote,
        h(
          "button.btn.btn-ghost.btn-sm",
          {
            type: "button",
            onclick: () => this.handlers.onCopy(this.cedarEditor.state.doc.toString(), "Cedar"),
          },
          [icon(ICONS.copy), "Copy"],
        ),
      ]),
      mount,
    );

    this.tabs = createTabs("Policy insights", [
      { id: "problems", label: "Problems", panel: this.problems },
      { id: "explain", label: "Explain", panel: this.explain },
      { id: "cedar", label: "Cedar", panel: this.cedar },
    ]);
    this.el = h("section.panel.insights", { "aria-label": "Policy insights" }, [this.tabs.bar, ...this.tabs.panels]);
    this.tabs.select("explain");
  }

  showProblems(): void {
    this.tabs.select("problems");
  }

  update(analysis: Analysis, outcomes: EventOutcome[] | null): void {
    this.analysis = analysis;
    this.paintProblems(analysis.problems);
    this.paintExplain(analysis, outcomes);
    this.paintCedar();
  }

  private paintProblems(problems: Problem[]): void {
    const errors = problems.filter((p) => p.severity === "error").length;
    const warnings = problems.length - errors;
    this.tabs.setBadge("problems", problems.length ? String(problems.length) : "", errors ? "error" : warnings ? "warning" : "neutral");
    if (!problems.length) {
      this.problems.replaceChildren(
        h("div.insight-empty.good", {}, [icon(ICONS.check), "No problems: the policy validates against the schema."]),
      );
      return;
    }
    this.problems.replaceChildren(
      h(
        "ul.problem-list",
        {},
        problems.map((p) =>
          h("li", {}, [
            h(
              `button.problem.sev-${p.severity}`,
              {
                type: "button",
                disabled: p.ranges.length === 0,
                onclick: () => this.handlers.onJump(p),
                title: p.ranges.length ? `Go to the ${p.source}` : undefined,
              },
              [
                icon(p.severity === "error" ? ICONS.ban : ICONS.alert),
                h("span.problem-text", {}, [
                  h("span.problem-msg", {}, [p.message]),
                  p.help ? h("span.problem-help", {}, [p.help]) : null,
                  p.similar ? h("span.problem-help", {}, [`Reported for ${p.similar} actions; showing the first.`]) : null,
                ]),
                h("span.problem-where", {}, [p.source]),
              ],
            ),
          ]),
        ),
      ),
    );
  }

  private paintExplain(analysis: Analysis, outcomes: EventOutcome[] | null): void {
    if (!analysis.rules.length) {
      this.explain.replaceChildren(
        h("div.insight-empty", {}, [
          analysis.ruleCount === 0 && analysis.problems.length === 0
            ? "The policy has no rules yet."
            : "Fix the problems to see an explanation of the policy.",
        ]),
      );
      return;
    }
    const uses = new Map<number, number>();
    for (const o of outcomes ?? []) for (const r of o.rules) uses.set(r, (uses.get(r) ?? 0) + 1);
    this.explain.replaceChildren(
      analysis.explainPreamble ? h("p.explain-preamble", {}, [analysis.explainPreamble]) : "",
      h(
        "ol.rule-list",
        {},
        analysis.rules.map((rule) => {
          const kind = /^\s*FORBID/.test(rule.text) ? "forbid" : "permit";
          const count = uses.get(rule.index) ?? 0;
          return h("li", {}, [
            h(
              `button.rule-card.rule-${kind}`,
              {
                type: "button",
                title: rule.span ? "Show in the policy" : undefined,
                onmouseenter: () => this.handlers.onRuleHover(rule.index),
                onmouseleave: () => this.handlers.onRuleHover(null),
                onfocus: () => this.handlers.onRuleHover(rule.index),
                onblur: () => this.handlers.onRuleHover(null),
                onclick: () => this.handlers.onRuleSelect(rule.index),
              },
              [
                h("span.rule-head", {}, [
                  h("span.rule-num", {}, [rule.label]),
                  h(`span.rule-effect.${kind}`, {}, [kind]),
                  outcomes
                    ? h("span.rule-uses", {}, [count ? `determined ${count} decision${count > 1 ? "s" : ""}` : "not used in this trace"])
                    : null,
                ]),
                h("span.rule-text", {}, [rule.text.replace(/^(PERMIT|FORBID) /, "")]),
              ],
            ),
          ]);
        }),
      ),
    );
  }

  private paintCedar(): void {
    const a = this.analysis;
    if (!a || !a.valid) {
      replaceDoc(this.cedarEditor, "// Fix the problems to see the lowered Cedar.");
      this.cedarNote.replaceChildren();
      return;
    }
    replaceDoc(this.cedarEditor, this.cedarMode === "policies" ? a.cedarPolicies : a.cedarSchema);
    this.cedarNote.replaceChildren(
      a.selfContained
        ? h("span.chip.chip-good", { title: "These Cedar policies alone reproduce every decision." }, ["Pure Cedar"])
        : h(
            "span.chip.chip-info",
            { title: "Dogwood evaluates temporal conditions and information providers, and passes their results to Cedar in context." },
            ["Needs Dogwood runtime"],
          ),
    );
  }
}
