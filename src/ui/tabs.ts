// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// WAI-ARIA tabs: arrow keys / Home / End move between tabs, the panel follows.

import { h } from "./dom.ts";

export interface Tab {
  id: string;
  label: string;
  panel: HTMLElement;
}

export interface Tabs {
  bar: HTMLElement;
  panels: HTMLElement[];
  select(id: string, focus?: boolean): void;
  selected(): string;
  /** Show or hide a tab (a hidden selected tab falls back to the first). */
  setHidden(id: string, hidden: boolean): void;
  /** Set a small count/marker shown after the tab label. */
  setBadge(id: string, text: string, tone?: "error" | "warning" | "neutral"): void;
}

export function createTabs(name: string, tabs: Tab[], onSelect?: (id: string) => void, extra: Node[] = []): Tabs {
  let current = tabs[0].id;
  const buttons = new Map<string, HTMLButtonElement>();
  const badges = new Map<string, HTMLElement>();
  const list = h("div.tabs", { role: "tablist", "aria-label": name });

  for (const tab of tabs) {
    const badge = h("span.tab-badge", { hidden: true });
    const button = h(
      "button.tab",
      {
        type: "button",
        role: "tab",
        id: `tab-${tab.id}`,
        "aria-controls": `panel-${tab.id}`,
        onclick: () => select(tab.id),
      },
      [h("span", {}, [tab.label]), badge],
    );
    tab.panel.id = `panel-${tab.id}`;
    tab.panel.setAttribute("role", "tabpanel");
    tab.panel.setAttribute("aria-labelledby", button.id);
    buttons.set(tab.id, button);
    badges.set(tab.id, badge);
    list.append(button);
  }

  list.addEventListener("keydown", (e) => {
    const ids = tabs.map((t) => t.id).filter((id) => !buttons.get(id)!.hidden);
    const i = ids.indexOf(current);
    const next =
      e.key === "ArrowRight" ? ids[(i + 1) % ids.length]
      : e.key === "ArrowLeft" ? ids[(i - 1 + ids.length) % ids.length]
      : e.key === "Home" ? ids[0]
      : e.key === "End" ? ids[ids.length - 1]
      : null;
    if (next) {
      e.preventDefault();
      select(next, true);
    }
  });

  function select(id: string, focus = false): void {
    current = id;
    for (const tab of tabs) {
      const on = tab.id === id;
      const b = buttons.get(tab.id)!;
      b.setAttribute("aria-selected", String(on));
      b.tabIndex = on ? 0 : -1;
      tab.panel.hidden = !on;
    }
    if (focus) buttons.get(id)!.focus();
    onSelect?.(id);
  }

  select(current);
  return {
    bar: h("div.tabbar", {}, [list, h("div.tabbar-extra", {}, extra)]),
    panels: tabs.map((t) => t.panel),
    select,
    selected: () => current,
    setHidden(id, hidden) {
      const b = buttons.get(id);
      if (!b) return;
      b.hidden = hidden;
      if (hidden && current === id) select(tabs[0].id);
    },
    setBadge(id, text, tone = "neutral") {
      const b = badges.get(id);
      if (!b) return;
      b.hidden = text === "";
      b.textContent = text;
      b.className = `tab-badge tone-${tone}`;
    },
  };
}
