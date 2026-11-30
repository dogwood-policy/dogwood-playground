// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// The trace editor: an ordered timeline of editable event cards, each showing
// the verdict Dogwood returned for it.
//
// Value edits mutate the event in place and never rebuild the DOM (so focus
// and caret survive typing); only structural edits (add, remove, move) do.

import { h, icon } from "./dom.ts";
import { ICONS } from "./icons.ts";
import { describeValue, toValue } from "../engine/core.ts";
import { newId } from "../examples/index.ts";
import type { ActionShape, Analysis, EventOutcome, Field, TraceEvent } from "../engine/types.ts";

export interface TraceHandlers {
  /** A value changed in place. */
  onEdit(): void;
  /** Events were added, removed or reordered (already re-rendered). */
  onStructure(): void;
  onRemove(event: TraceEvent, index: number): void;
  onRuleHover(rule: number | null): void;
  onRuleSelect(rule: number): void;
}

interface CardRefs {
  card: HTMLElement;
  kind: HTMLSelectElement;
  delta: HTMLElement;
  principal: HTMLInputElement;
  resource: HTMLInputElement;
  fieldRows: { group: "input" | "output"; field: Field; key: HTMLInputElement; badge: HTMLElement }[];
  pill: HTMLElement;
  detail: HTMLElement;
}

const FALLBACK_KINDS = ["request", "response", "error"];
const OUTCOME_LABEL = { allow: "Allow", deny: "Deny", observed: "Observed", rejected: "Rejected" } as const;
const OUTCOME_ICON = { allow: ICONS.check, deny: ICONS.ban, observed: ICONS.eye, rejected: ICONS.alert } as const;

/** Compact human duration for a number of seconds: 90 → "1m 30s". */
export function formatDuration(seconds: number): string {
  const s = Math.abs(seconds);
  if (s < 60) return `${s}s`;
  const units: [number, string][] = [[86400, "d"], [3600, "h"], [60, "m"], [1, "s"]];
  const parts: string[] = [];
  let rest = s;
  for (const [size, unit] of units) {
    const n = Math.floor(rest / size);
    if (n > 0 && parts.length < 2) parts.push(`${n}${unit}`);
    rest -= n * size;
  }
  return parts.join(" ");
}

/** Whether a value sent as `sent` plausibly matches the declared Cedar type (hint only). */
function matchesDeclared(declared: string, sent: string): boolean {
  if (declared === "?" || declared === "ipaddr" || declared === "datetime" || declared === "duration") return true;
  if (declared === "String" || declared === "Long" || declared === "Bool" || declared === "decimal" || declared === "Record") {
    return sent === declared;
  }
  if (declared.startsWith("Set<")) return sent === "Set";
  return sent === "Entity";
}

export class TraceView {
  private readonly list: HTMLElement;
  private readonly datalists: HTMLElement;
  private readonly handlers: TraceHandlers;
  private events: TraceEvent[] = [];
  private analysis: Analysis | null = null;
  private refs = new Map<string, CardRefs>();
  private outcomes: EventOutcome[] | null = null;

  constructor(container: HTMLElement, handlers: TraceHandlers) {
    this.handlers = handlers;
    this.list = h("ol.trace-list", { "aria-label": "Events, in time order" });
    this.datalists = h("div", { hidden: true });
    const add = h("button.btn.btn-dashed.trace-add", { type: "button", onclick: () => this.addEvent() }, [
      icon(ICONS.plus),
      "Add event",
    ]);
    container.append(this.list, add, this.datalists);
  }

  // ── Public API ──────────────────────────────────────────────────────────

  setEvents(events: TraceEvent[]): void {
    this.events = events;
    this.outcomes = null;
    this.render();
  }

  setAnalysis(analysis: Analysis): void {
    const prev = this.analysis;
    this.analysis = analysis;
    const sameHints =
      prev &&
      JSON.stringify([prev.actions, prev.eventKinds, prev.shapes]) ===
        JSON.stringify([analysis.actions, analysis.eventKinds, analysis.shapes]);
    if (sameHints) return;
    this.renderDatalists();
    for (const ev of this.events) this.refreshHints(ev);
  }

  /** Show verdicts (`null` while none apply); `stale` dims them pending a new run. */
  setOutcomes(outcomes: EventOutcome[] | null, stale = false): void {
    this.outcomes = outcomes;
    this.events.forEach((ev, i) => this.paintOutcome(ev, outcomes?.[i], stale));
  }

  markStale(): void {
    for (const r of this.refs.values()) r.card.classList.add("stale");
  }

  focusEvent(index: number): void {
    const ev = this.events[index];
    const r = ev && this.refs.get(ev.id);
    if (!r) return;
    r.card.scrollIntoView({ block: "nearest", behavior: "smooth" });
    r.card.classList.remove("flash");
    void r.card.offsetWidth;
    r.card.classList.add("flash");
    (r.card.querySelector("input") as HTMLInputElement | null)?.focus({ preventScroll: true });
  }

  // ── Rendering ─────────────────────────────────────────────────────────────

  private render(): void {
    this.refs.clear();
    this.list.replaceChildren(...this.events.map((ev, i) => this.card(ev, i)));
    if (this.events.length === 0) {
      this.list.append(h("li.trace-empty", {}, ["No events yet. Add one to start a trace."]));
    }
    this.renderDatalists();
    this.updateDeltas();
    if (this.outcomes) this.setOutcomes(this.outcomes, true);
  }

  private structure(): void {
    this.render();
    this.handlers.onStructure();
  }

  private shape(ev: TraceEvent): ActionShape | undefined {
    return this.analysis?.shapes[ev.action.trim()];
  }

  private renderDatalists(): void {
    const a = this.analysis;
    const lists: HTMLElement[] = [
      h("datalist#dl-actions", {}, (a?.actions ?? []).map((x) => h("option", { value: x }))),
    ];
    Object.entries(a?.shapes ?? {}).forEach(([, shape], i) => {
      for (const group of ["input", "output"] as const) {
        lists.push(
          h(`datalist#dl-${i}-${group}`, {}, Object.entries(shape[group]).map(([k, t]) => h("option", { value: k, label: t }))),
        );
      }
      lists.push(
        h(`datalist#dl-${i}-principal`, {}, shape.principalTypes.map((t) => h("option", { value: `${t}::""` }))),
        h(`datalist#dl-${i}-resource`, {}, shape.resourceTypes.map((t) => h("option", { value: `${t}::""` }))),
      );
    });
    this.datalists.replaceChildren(...lists);
  }

  private listId(ev: TraceEvent, what: string): string | null {
    const keys = Object.keys(this.analysis?.shapes ?? {});
    const i = keys.indexOf(ev.action.trim());
    return i < 0 ? null : `dl-${i}-${what}`;
  }

  /** Refresh everything on a card that depends on the schema or the action. */
  private refreshHints(ev: TraceEvent): void {
    const r = this.refs.get(ev.id);
    if (!r) return;
    const kinds = this.analysis?.eventKinds.length ? this.analysis.eventKinds : FALLBACK_KINDS;
    const options = kinds.includes(ev.kind) ? kinds : [ev.kind, ...kinds];
    if ([...r.kind.options].map((o) => o.value).join() !== options.join()) {
      r.kind.replaceChildren(...options.map((k) => h("option", { value: k }, [k])));
      r.kind.value = ev.kind;
    }
    const shape = this.shape(ev);
    for (const [input, role] of [[r.principal, "principal"], [r.resource, "resource"]] as const) {
      const types = role === "principal" ? shape?.principalTypes : shape?.resourceTypes;
      input.placeholder = types?.length ? `${types[0]}::"id"` : 'Ns::Type::"id"';
      const id = this.listId(ev, role);
      if (id) input.setAttribute("list", id);
      else input.removeAttribute("list");
    }
    for (const row of r.fieldRows) {
      const id = this.listId(ev, row.group);
      if (id) row.key.setAttribute("list", id);
      else row.key.removeAttribute("list");
      this.paintBadge(ev, row);
    }
  }

  private paintBadge(ev: TraceEvent, row: CardRefs["fieldRows"][number]): void {
    const declared = this.shape(ev)?.[row.group][row.field.key.trim()];
    const sent = describeValue(toValue(row.field.value, declared));
    const ok = !declared || matchesDeclared(declared, sent);
    row.badge.textContent = declared ?? sent;
    row.badge.classList.toggle("mismatch", !ok);
    row.badge.title = declared
      ? ok
        ? `Declared ${declared} in the schema`
        : `Declared ${declared}, but this value will be sent as ${sent}`
      : `Not declared in the schema; sent as ${sent}`;
  }

  private updateDeltas(): void {
    this.events.forEach((ev, i) => {
      const r = this.refs.get(ev.id);
      if (!r) return;
      const prev = this.events[i - 1];
      if (!prev) {
        r.delta.textContent = "start";
        r.delta.className = "ev-delta";
        return;
      }
      const d = ev.timestamp - prev.timestamp;
      r.delta.textContent = d < 0 ? `−${formatDuration(d)} ⚠` : `+${formatDuration(d)}`;
      r.delta.className = d < 0 ? "ev-delta backwards" : "ev-delta";
      r.delta.title = d < 0 ? "Earlier than the previous event: Dogwood will reject it" : "Time since the previous event";
    });
  }

  private paintOutcome(ev: TraceEvent, o: EventOutcome | undefined, stale: boolean): void {
    const r = this.refs.get(ev.id);
    if (!r) return;
    r.card.classList.toggle("stale", stale);
    r.card.dataset.outcome = o?.outcome ?? "none";
    if (!o) {
      r.pill.replaceChildren("—");
      r.pill.className = "pill pill-none";
      r.pill.title = "Not evaluated";
      r.detail.replaceChildren();
      return;
    }
    r.pill.className = `pill pill-${o.outcome}`;
    r.pill.replaceChildren(icon(OUTCOME_ICON[o.outcome]), OUTCOME_LABEL[o.outcome]);
    r.pill.title =
      o.outcome === "observed"
        ? "History-only event: recorded for temporal conditions, no verdict"
        : o.outcome === "rejected"
          ? "Refused by the authorizer and not recorded into history"
          : o.outcome === "deny" && o.errors.length
            ? "Denied because evaluation failed (fail-closed)"
            : `Dogwood decided: ${o.outcome}`;

    const parts: HTMLElement[] = [];
    if (o.rules.length) {
      parts.push(
        h("div.ev-rules", {}, [
          h("span.ev-rules-label", {}, [o.outcome === "allow" ? "Permitted by" : "Forbidden by"]),
          ...o.rules.map((rule) =>
            h(
              "button.rule-chip",
              {
                type: "button",
                title: "Show this rule in the policy",
                onmouseenter: () => this.handlers.onRuleHover(rule),
                onmouseleave: () => this.handlers.onRuleHover(null),
                onfocus: () => this.handlers.onRuleHover(rule),
                onblur: () => this.handlers.onRuleHover(null),
                onclick: () => this.handlers.onRuleSelect(rule),
              },
              [this.analysis?.rules.find((r) => r.index === rule)?.label ?? `Rule ${rule + 1}`],
            ),
          ),
        ]),
      );
    } else if (o.outcome === "deny" && !o.errors.length) {
      parts.push(h("div.ev-note", {}, ["No rule permitted this request (default deny)."]));
    }
    if (o.rejection) parts.push(h("div.ev-msg.ev-msg-warn", {}, [o.rejection]));
    for (const e of o.errors) parts.push(h("div.ev-msg.ev-msg-error", {}, [e]));
    r.detail.replaceChildren(...parts);
  }

  // ── Cards ─────────────────────────────────────────────────────────────────

  private card(ev: TraceEvent, index: number): HTMLElement {
    const n = index + 1;
    const edit = () => this.handlers.onEdit();

    const action = h("input.ev-action", {
      value: ev.action,
      list: "dl-actions",
      placeholder: "Ns::Action::Name",
      spellcheck: "false",
      autocomplete: "off",
      "aria-label": `Event ${n} action`,
      oninput: (e: Event) => {
        ev.action = (e.target as HTMLInputElement).value;
        this.refreshHints(ev);
        edit();
      },
      onchange: () => this.prefillFields(ev),
    });
    const kind = h("select.ev-kind", {
      "aria-label": `Event ${n} kind`,
      onchange: (e: Event) => {
        const wasRequest = ev.kind === "request";
        ev.kind = (e.target as HTMLSelectElement).value;
        // The output group is offered on non-request events (or when filled).
        if (!ev.output.length && wasRequest !== (ev.kind === "request")) this.structure();
        else edit();
      },
    });
    const delta = h("span.ev-delta");
    const time = h("label.ev-time", { title: "Timestamp, in seconds" }, [
      h("span.ev-time-label", {}, ["t ="]),
      h("input", {
        type: "number",
        step: "1",
        inputmode: "numeric",
        value: String(ev.timestamp),
        "aria-label": `Event ${n} timestamp in seconds`,
        oninput: (e: Event) => {
          const v = (e.target as HTMLInputElement).valueAsNumber;
          ev.timestamp = Number.isFinite(v) ? Math.trunc(v) : 0;
          this.updateDeltas();
          edit();
        },
      }),
      delta,
    ]);

    const tool = (paths: readonly string[], label: string, onclick: () => void, disabled = false, cls = "") =>
      h(`button.icon-btn${cls}`, { type: "button", title: label, "aria-label": `${label} (event ${n})`, disabled, onclick }, [
        icon(paths),
      ]);
    const tools = h("div.ev-tools", {}, [
      tool(ICONS.up, "Move up", () => this.move(index, -1), index === 0),
      tool(ICONS.down, "Move down", () => this.move(index, 1), index === this.events.length - 1),
      tool(ICONS.copy, "Duplicate", () => this.duplicate(index)),
      tool(ICONS.trash, "Delete", () => this.remove(index), false, ".danger"),
    ]);

    const pill = h("span.pill.pill-none", { role: "status" }, ["—"]);

    const entityInput = (role: "principal" | "resource") =>
      h("input", {
        value: ev[role],
        spellcheck: "false",
        autocomplete: "off",
        "aria-label": `Event ${n} ${role}`,
        oninput: (e: Event) => {
          ev[role] = (e.target as HTMLInputElement).value;
          edit();
        },
      });
    const principal = entityInput("principal");
    const resource = entityInput("resource");

    const refs: CardRefs = {
      card: h("li.ev-card", { dataset: { id: ev.id, outcome: "none" } }),
      kind,
      delta,
      principal,
      resource,
      fieldRows: [],
      pill,
      detail: h("div.ev-detail"),
    };
    this.refs.set(ev.id, refs);

    const fields = h("div.ev-fields", {}, [
      this.fieldGroup(ev, "input", n, refs),
      ev.output.length || ev.kind !== "request" ? this.fieldGroup(ev, "output", n, refs) : null,
    ]);
    refs.card.setAttribute("aria-label", `Event ${n}`);
    refs.card.append(
      h("div.ev-rail", { "aria-hidden": "true" }, [h("span.ev-dot", {}, [String(n)])]),
      h("div.ev-body", {}, [
        h("div.ev-head", {}, [action, kind, time, h("div.ev-head-end", {}, [pill])]),
        h("div.ev-scope", {}, [
          h("label.ev-scope-item", {}, [h("span", {}, ["principal"]), principal]),
          h("label.ev-scope-item", {}, [h("span", {}, ["resource"]), resource]),
        ]),
        fields,
        h("div.ev-foot", {}, [refs.detail, tools]),
      ]),
    );
    this.refreshHints(ev);
    return refs.card;
  }

  private fieldGroup(ev: TraceEvent, group: "input" | "output", n: number, refs: CardRefs): HTMLElement {
    const fields = ev[group];
    const rows = fields.map((field, fi) => {
      const badge = h("span.type-badge");
      const key = h("input.field-key", {
        value: field.key,
        placeholder: "name",
        spellcheck: "false",
        autocomplete: "off",
        "aria-label": `Event ${n} ${group} field ${fi + 1} name`,
        oninput: (e: Event) => {
          field.key = (e.target as HTMLInputElement).value;
          this.paintBadge(ev, row);
          this.handlers.onEdit();
        },
      });
      const row = { group, field, key, badge };
      refs.fieldRows.push(row);
      return h("div.field-row", {}, [
        key,
        h("span.field-eq", { "aria-hidden": "true" }, ["="]),
        h("input.field-value", {
          value: field.value,
          placeholder: "value",
          spellcheck: "false",
          autocomplete: "off",
          "aria-label": `Event ${n} ${group} field ${fi + 1} value`,
          oninput: (e: Event) => {
            field.value = (e.target as HTMLInputElement).value;
            this.paintBadge(ev, row);
            this.handlers.onEdit();
          },
        }),
        badge,
        h(
          "button.icon-btn.small",
          {
            type: "button",
            title: "Remove field",
            "aria-label": `Remove event ${n} ${group} field ${fi + 1}`,
            onclick: () => {
              fields.splice(fi, 1);
              this.structure();
            },
          },
          [icon(ICONS.x)],
        ),
      ]);
    });
    return h(`div.field-group.field-group-${group}`, {}, [
      h("div.field-group-label", {}, [
        group,
        h("span.field-group-hint", {}, [group === "input" ? "logged + request context" : "logged only"]),
      ]),
      ...rows,
      h(
        "button.btn-link.field-add",
        {
          type: "button",
          "aria-label": `Add ${group} field to event ${n}`,
          onclick: () => {
            fields.push({ key: "", value: "" });
            this.structure();
            this.focusLastField(ev, group);
          },
        },
        [icon(ICONS.plus), `${group} field`],
      ),
    ]);
  }

  private focusLastField(ev: TraceEvent, group: "input" | "output"): void {
    const rows = this.refs.get(ev.id)?.fieldRows.filter((r) => r.group === group);
    rows?.[rows.length - 1]?.key.focus();
  }

  /** On choosing an action, add rows for its declared fields if none were typed yet. */
  private prefillFields(ev: TraceEvent): void {
    const shape = this.shape(ev);
    if (!shape) return;
    let changed = false;
    for (const group of ["input", "output"] as const) {
      if (group === "output" && ev.kind === "request") continue;
      if (ev[group].length === 0 && Object.keys(shape[group]).length) {
        ev[group] = Object.keys(shape[group]).map((key) => ({ key, value: "" }));
        changed = true;
      }
    }
    if (changed) this.structure();
  }

  // ── Structural edits ──────────────────────────────────────────────────────

  private addEvent(): void {
    const last = this.events[this.events.length - 1];
    const ev: TraceEvent = last
      ? {
          ...last,
          id: newId(),
          timestamp: last.timestamp + 10,
          input: last.input.map((f) => ({ ...f })),
          output: last.output.map((f) => ({ ...f })),
        }
      : {
          id: newId(),
          action: this.analysis?.actions[0] ?? "",
          kind: "request",
          timestamp: 0,
          principal: "",
          resource: "",
          input: [],
          output: [],
        };
    this.events.push(ev);
    this.structure();
    this.focusEvent(this.events.length - 1);
  }

  private move(index: number, by: number): void {
    const to = index + by;
    if (to < 0 || to >= this.events.length) return;
    const [ev] = this.events.splice(index, 1);
    this.events.splice(to, 0, ev);
    this.structure();
    const r = this.refs.get(ev.id);
    (r?.card.querySelectorAll(".ev-tools .icon-btn")[by < 0 ? 0 : 1] as HTMLButtonElement | undefined)?.focus();
  }

  private duplicate(index: number): void {
    const src = this.events[index];
    const copy: TraceEvent = {
      ...src,
      id: newId(),
      input: src.input.map((f) => ({ ...f })),
      output: src.output.map((f) => ({ ...f })),
    };
    this.events.splice(index + 1, 0, copy);
    this.structure();
    this.focusEvent(index + 1);
  }

  private remove(index: number): void {
    const [ev] = this.events.splice(index, 1);
    this.structure();
    this.handlers.onRemove(ev, index);
  }

  /** Re-insert a removed event (undo). */
  restore(ev: TraceEvent, index: number): void {
    this.events.splice(Math.min(index, this.events.length), 0, ev);
    this.structure();
  }
}
