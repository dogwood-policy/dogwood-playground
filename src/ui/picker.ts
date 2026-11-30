// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// Example picker: a button opening a searchable, keyboard-navigable list of
// ready-made scenarios, grouped by theme.

import { h, icon } from "./dom.ts";
import { ICONS } from "./icons.ts";
import { EXAMPLES, FEATURES, groupedExamples, type Example, type FeatureId } from "../examples/index.ts";

export interface Picker {
  el: HTMLElement;
  setCurrent(example: Example | null): void;
}

export function createPicker(onSelect: (example: Example) => void): Picker {
  const label = h("span.picker-label", {}, ["Examples"]);
  const button = h(
    "button.btn.picker-button",
    { type: "button", "aria-haspopup": "listbox", "aria-expanded": "false", "aria-controls": "picker-panel" },
    [icon(ICONS.book), h("span.picker-eyebrow", {}, ["Example"]), label, icon(ICONS.chevron, "icon chevron")],
  );
  const search = h("input.picker-search", {
    type: "search",
    placeholder: "Search examples…",
    "aria-label": "Search examples",
    autocomplete: "off",
    spellcheck: "false",
  });
  const list = h("div.picker-list", { role: "listbox", "aria-label": "Example scenarios" });

  // Feature filter: one language feature at a time (or all).
  let feature: FeatureId | null = null;
  const used = (Object.keys(FEATURES) as FeatureId[]).filter((f) => EXAMPLES.some((e) => e.features.includes(f)));
  const chip = (f: FeatureId | null) => {
    const count = f ? EXAMPLES.filter((e) => e.features.includes(f)).length : EXAMPLES.length;
    return h(
      "button.feature-chip",
      {
        type: "button",
        "aria-pressed": String(f === feature),
        title: f ? FEATURES[f].hint : "Every example",
        dataset: { feature: f ?? "" },
        onclick: () => {
          feature = f;
          for (const c of chips.children) c.setAttribute("aria-pressed", String((c as HTMLElement).dataset.feature === (f ?? "")));
          filter();
          search.focus();
        },
      },
      [f ? FEATURES[f].label : "All", h("span.feature-count", {}, [String(count)])],
    );
  };
  const chips = h("div.feature-chips", { role: "group", "aria-label": "Filter by language feature" }, [chip(null), ...used.map(chip)]);
  const empty = h("div.picker-empty", { hidden: true }, ["No example matches."]);
  const panel = h("div.picker-panel#picker-panel", { hidden: true }, [
    h("div.picker-search-wrap", {}, [icon(ICONS.search), search]),
    chips,
    list,
    empty,
  ]);
  const el = h("div.picker", {}, [button, panel]);

  let current: string | null = null;
  const options: { el: HTMLElement; example: Example; groupEl: HTMLElement }[] = [];
  for (const { group, examples } of groupedExamples()) {
    const groupEl = h("div.picker-group", { role: "presentation" }, [group]);
    list.append(groupEl);
    for (const example of examples) {
      const opt = h(
        "div.picker-option",
        {
          role: "option",
          id: `example-${example.id}`,
          "aria-selected": "false",
          tabindex: "-1",
          onclick: () => choose(example),
          onmousemove: () => setActive(options.findIndex((o) => o.example === example)),
        },
        [
          h("div.picker-option-name", {}, [example.name]),
          h("div.picker-option-blurb", {}, [example.blurb]),
          h(
            "div.picker-option-tags",
            { "aria-label": "Features" },
            example.features.map((f) => h(`span.feature-tag.ft-${f}`, {}, [FEATURES[f].label])),
          ),
        ],
      );
      options.push({ el: opt, example, groupEl });
      list.append(opt);
    }
  }

  let active = -1;
  const visible = () => options.filter((o) => !o.el.hidden);

  function setActive(index: number): void {
    active = index;
    options.forEach((o, i) => o.el.classList.toggle("active", i === index));
    const opt = options[index];
    if (opt) {
      search.setAttribute("aria-activedescendant", opt.el.id);
      opt.el.scrollIntoView({ block: "nearest" });
    } else search.removeAttribute("aria-activedescendant");
  }

  function filter(): void {
    const q = search.value.trim().toLowerCase();
    for (const o of options) {
      const tags = o.example.features.map((f) => FEATURES[f].label).join(" ");
      const text = `${o.example.name} ${o.example.blurb} ${o.example.group} ${tags}`.toLowerCase();
      o.el.hidden =
        (feature !== null && !o.example.features.includes(feature)) ||
        (q !== "" && !q.split(/\s+/).every((w) => text.includes(w)));
    }
    for (const g of new Set(options.map((o) => o.groupEl))) {
      g.hidden = options.every((o) => o.groupEl !== g || o.el.hidden);
    }
    const shown = visible();
    empty.hidden = shown.length > 0;
    setActive(shown.length ? options.indexOf(shown[0]) : -1);
  }

  function open(value: boolean): void {
    panel.hidden = !value;
    button.setAttribute("aria-expanded", String(value));
    el.classList.toggle("open", value);
    if (value) {
      search.value = "";
      filter();
      const i = options.findIndex((o) => o.example.id === current);
      if (i >= 0) setActive(i);
      search.focus();
    }
  }

  function choose(example: Example): void {
    open(false);
    button.focus();
    onSelect(example);
  }

  button.addEventListener("click", () => open(panel.hasAttribute("hidden")));
  search.addEventListener("input", filter);
  search.addEventListener("keydown", (e) => {
    const shown = visible();
    const pos = shown.findIndex((o) => options.indexOf(o) === active);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!shown.length) return;
      const next = e.key === "ArrowDown" ? Math.min(pos + 1, shown.length - 1) : Math.max(pos - 1, 0);
      setActive(options.indexOf(shown[next]));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const opt = options[active];
      if (opt && !opt.el.hidden) choose(opt.example);
    }
  });
  el.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !panel.hidden) {
      e.stopPropagation();
      open(false);
      button.focus();
    }
  });
  document.addEventListener("pointerdown", (e) => {
    if (!panel.hidden && !el.contains(e.target as Node)) open(false);
  });
  el.addEventListener("focusout", (e) => {
    if (!panel.hidden && e.relatedTarget instanceof Node && !el.contains(e.relatedTarget)) open(false);
  });

  return {
    el,
    setCurrent(example) {
      current = example?.id ?? null;
      label.textContent = example?.name ?? "Shared workspace";
      for (const o of options) o.el.setAttribute("aria-selected", String(o.example.id === current));
    },
  };
}
