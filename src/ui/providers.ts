// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// Read-only view of the workspace's information providers. Providers are
// code (Rhai scripts run at authorization time), so the playground only runs
// the declarations bundled with its examples and never lets them be edited.

import type { EditorView } from "@codemirror/view";
import { h, icon } from "./dom.ts";
import { ICONS } from "./icons.ts";
import { createEditor, replaceDoc } from "./editor.ts";

interface ParamType {
  paramType?: string;
  fields?: Record<string, ParamType>;
  required?: string[];
  items?: ParamType;
  entityType?: string;
}

interface ProviderDecl {
  argumentTypes?: ParamType[];
  outputType?: ParamType;
  implementation?: { kind?: string; script?: string };
}

interface ProvidersJson {
  entityTypes?: Record<string, { enum?: string[] }>;
  availableProviders?: Record<string, ProviderDecl>;
}

const SCALARS: Record<string, string> = { string: "String", bool: "Bool", long: "Long", decimal: "decimal" };

function typeText(t: ParamType | undefined): string {
  if (!t?.paramType) return "?";
  if (SCALARS[t.paramType]) return SCALARS[t.paramType];
  if (t.paramType === "set") return `Set<${typeText(t.items)}>`;
  if (t.paramType === "entity") return t.entityType ?? "entity";
  if (t.paramType === "record") {
    const required = new Set(t.required ?? Object.keys(t.fields ?? {}));
    const fields = Object.entries(t.fields ?? {}).map(([k, v]) => `${k}${required.has(k) ? "" : "?"}: ${typeText(v)}`);
    return `{ ${fields.join(", ")} }`;
  }
  return t.paramType;
}

/** Signatures, enums and scripts, laid out for reading. */
export function describeProviders(json: string): string {
  let parsed: ProvidersJson;
  try {
    parsed = JSON.parse(json) as ProvidersJson;
  } catch {
    return json;
  }
  const out: string[] = [];
  for (const [name, decl] of Object.entries(parsed.entityTypes ?? {})) {
    if (decl.enum) out.push(`// enum ${name} = ${decl.enum.map((v) => `"${v}"`).join(" | ")}`, "");
  }
  for (const [name, p] of Object.entries(parsed.availableProviders ?? {})) {
    const args = (p.argumentTypes ?? []).map(typeText).join(", ");
    out.push(
      `// ${"─".repeat(70)}`,
      `// ${name}(${args}) -> ${typeText(p.outputType)}`,
      `// implementation: ${p.implementation?.kind ?? "none"}`,
      `// ${"─".repeat(70)}`,
      (p.implementation?.script ?? "// (no script)").trimEnd(),
      "",
    );
  }
  return out.join("\n");
}

export class ProvidersView {
  readonly el: HTMLElement;
  private readonly editor: EditorView;
  private json: string | null = null;
  private mode: "readable" | "json" = "readable";
  private readonly modeButtons: HTMLButtonElement[];

  constructor() {
    const mount = h("div.providers-editor");
    this.editor = createEditor(mount, { doc: "", label: "Information providers (read-only)", readOnly: true });
    const mode = (m: "readable" | "json", label: string) =>
      h(
        "button.seg",
        {
          type: "button",
          "aria-pressed": String(m === this.mode),
          dataset: { mode: m },
          onclick: () => {
            this.mode = m;
            for (const b of this.modeButtons) b.setAttribute("aria-pressed", String(b.dataset.mode === m));
            this.paint();
          },
        },
        [label],
      );
    this.modeButtons = [mode("readable", "Scripts"), mode("json", "providers.json")];
    this.el = h("div.providers-panel", {}, [
      h("div.providers-note", { role: "note" }, [
        icon(ICONS.lock),
        h("span", {}, [
          h("strong", {}, ["Read-only. "]),
          "Information providers are code that runs while authorizing, so the playground only runs the ones bundled with its examples. ",
          "Call them from your policy as ",
          h("code", {}, ["Ns::Name(args).field"]),
          ".",
        ]),
        h("div.segmented", { role: "group", "aria-label": "Provider view" }, this.modeButtons),
      ]),
      mount,
    ]);
  }

  set(json: string | null): void {
    this.json = json;
    this.paint();
  }

  private paint(): void {
    replaceDoc(this.editor, this.json === null ? "" : this.mode === "json" ? this.json : describeProviders(this.json));
  }

  requestMeasure(): void {
    this.editor.requestMeasure();
  }
}
