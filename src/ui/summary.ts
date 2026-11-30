// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// Verdict summary above the trace: counts per outcome and a proportional
// time strip with one marker per event (click to jump to the event).

import { h } from "./dom.ts";
import { formatDuration } from "./trace.ts";
import type { EventOutcome, Outcome, TraceEvent } from "../engine/types.ts";

const ORDER: Outcome[] = ["allow", "deny", "observed", "rejected"];
const NAMES: Record<Outcome, string> = { allow: "allowed", deny: "denied", observed: "observed", rejected: "rejected" };

export function renderSummary(
  el: HTMLElement,
  events: TraceEvent[],
  outcomes: EventOutcome[] | null,
  onJump: (index: number) => void,
): void {
  if (!outcomes || events.length === 0) {
    el.replaceChildren();
    el.hidden = true;
    return;
  }
  el.hidden = false;
  const counts = new Map<Outcome, number>();
  for (const o of outcomes) counts.set(o.outcome, (counts.get(o.outcome) ?? 0) + 1);

  const stamps = events.map((e) => e.timestamp);
  const min = Math.min(...stamps);
  const max = Math.max(...stamps);
  const span = max - min || 1;

  el.replaceChildren(
    h(
      "div.summary-counts",
      {},
      ORDER.filter((o) => counts.get(o)).map((o) => h(`span.count.count-${o}`, {}, [h("b", {}, [String(counts.get(o))]), ` ${NAMES[o]}`])),
    ),
    h("div.strip", {}, [
      h(
        "div.strip-track",
        {},
        events.map((ev, i) => {
          const o = outcomes[i]?.outcome ?? "observed";
          return h(`button.strip-dot.dot-${o}`, {
            type: "button",
            style: `left: ${(((ev.timestamp - min) / span) * 100).toFixed(3)}%`,
            title: `#${i + 1} · t=${ev.timestamp} · ${ev.action.split("::").pop()} ${ev.kind} · ${o}`,
            "aria-label": `Event ${i + 1}: ${o}`,
            onclick: () => onJump(i),
          });
        }),
      ),
      h("div.strip-scale", {}, [h("span", {}, [`t=${min}`]), h("span", {}, [formatDuration(max - min)]), h("span", {}, [`t=${max}`])]),
    ]),
  );
}

export function announcement(outcomes: EventOutcome[]): string {
  const counts = ORDER.map((o) => [o, outcomes.filter((x) => x.outcome === o).length] as const).filter(([, n]) => n);
  return `Evaluated ${outcomes.length} event${outcomes.length === 1 ? "" : "s"}: ${counts.map(([o, n]) => `${n} ${NAMES[o]}`).join(", ")}.`;
}
