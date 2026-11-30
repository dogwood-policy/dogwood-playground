// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// CodeMirror 6 editors: a light Dogwood/Cedar tokenizer for highlighting,
// Dogwood's own diagnostics shown inline (lint), and a decoration used to
// spotlight the rule that determined a verdict.

import {
  Decoration,
  EditorView,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  type DecorationSet,
} from "@codemirror/view";
import { EditorState, Prec, StateEffect, StateField, Transaction, type Extension } from "@codemirror/state";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import {
  HighlightStyle,
  StreamLanguage,
  bracketMatching,
  indentOnInput,
  syntaxHighlighting,
} from "@codemirror/language";
import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { lintGutter, setDiagnostics, type Diagnostic } from "@codemirror/lint";
import { tags as t } from "@lezer/highlight";
import type { Problem } from "../engine/types.ts";

const KEYWORDS = new Set([
  "permit", "forbid", "when", "unless", "temporal", "guardrail", "guardrails",
  "formerly", "previously", "since", "once", "within", "count", "sum", "distinct",
  "bind", "principal", "action", "resource", "context", "namespace", "entity",
  "appliesTo", "type", "def", "cedar", "in", "is", "has", "like", "if", "then",
  "else", "true", "false", "tags", "enum",
]);

const dogwoodLanguage = StreamLanguage.define<{ inBlock: boolean }>({
  name: "dogwood",
  startState: () => ({ inBlock: false }),
  token(stream, state) {
    if (state.inBlock) {
      if (stream.match(/.*?\*\//)) state.inBlock = false;
      else stream.skipToEnd();
      return "comment";
    }
    if (stream.eatSpace()) return null;
    if (stream.match("/*")) {
      if (!stream.match(/.*?\*\//)) {
        state.inBlock = true;
        stream.skipToEnd();
      }
      return "comment";
    }
    if (stream.match(/\/\/.*/)) return "comment";
    if (stream.match(/@[A-Za-z_]\w*/)) return "meta";
    if (stream.match(/"(?:[^"\\]|\\.)*"?/)) return "string";
    if (stream.match(/\d+(?:ms|s|m|h|d)\b/)) return "number";
    if (stream.match(/\d+(?:\.\d+)?/)) return "number";
    const word = stream.match(/[A-Za-z_][A-Za-z0-9_]*/) as RegExpMatchArray | null;
    if (word) {
      if (KEYWORDS.has(word[0])) return "keyword";
      return /^[A-Z]/.test(word[0]) ? "typeName" : "variableName";
    }
    if (stream.match(/::|==|<=|>=|!=|&&|\|\||[<>+\-*/%!]/)) return "operator";
    stream.next();
    return "punctuation";
  },
  languageData: { commentTokens: { line: "//", block: { open: "/*", close: "*/" } } },
});

const highlight = HighlightStyle.define([
  { tag: t.keyword, color: "var(--syn-keyword)", fontWeight: "600" },
  { tag: t.string, color: "var(--syn-string)" },
  { tag: t.number, color: "var(--syn-number)" },
  { tag: t.comment, color: "var(--syn-comment)", fontStyle: "italic" },
  { tag: t.typeName, color: "var(--syn-type)" },
  { tag: t.operator, color: "var(--syn-operator)" },
  { tag: t.meta, color: "var(--syn-meta)" },
  { tag: t.variableName, color: "var(--syn-variable)" },
  { tag: t.punctuation, color: "var(--syn-punctuation)" },
]);

// Colours come from CSS variables, so one theme serves light and dark.
const theme = EditorView.theme({
  "&": { height: "100%", fontSize: "13.5px", backgroundColor: "transparent", color: "var(--text)" },
  ".cm-scroller": { fontFamily: "var(--font-mono)", lineHeight: "1.6" },
  ".cm-content": { caretColor: "var(--accent)", padding: "12px 0" },
  ".cm-gutters": { backgroundColor: "transparent", border: "none", color: "var(--text-faint)" },
  ".cm-activeLine": { backgroundColor: "var(--editor-active-line)" },
  ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--text-muted)" },
  ".cm-cursor": { borderLeftColor: "var(--accent)", borderLeftWidth: "2px" },
  "&.cm-focused": { outline: "none" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": {
    backgroundColor: "var(--editor-selection) !important",
  },
  ".cm-selectionMatch": { backgroundColor: "var(--editor-match)" },
  ".cm-matchingBracket": { backgroundColor: "var(--editor-match)", outline: "1px solid var(--border-strong)" },
  ".cm-tooltip": {
    backgroundColor: "var(--surface-raised)",
    border: "1px solid var(--border)",
    borderRadius: "8px",
    boxShadow: "var(--shadow-lg)",
    color: "var(--text)",
  },
  ".cm-diagnostic": { fontFamily: "var(--font-sans)", padding: "6px 10px", whiteSpace: "pre-wrap", maxWidth: "60ch" },
  ".cm-panels": { backgroundColor: "var(--surface-raised)", color: "var(--text)" },
});

// ── Rule spotlight ────────────────────────────────────────────────────────

const spotlightEffect = StateEffect.define<{ from: number; to: number } | null>();
const spotlightMark = Decoration.mark({ class: "cm-rule-spotlight" });

const spotlightField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects) {
      if (!e.is(spotlightEffect)) continue;
      const len = tr.state.doc.length;
      deco =
        e.value && e.value.from < e.value.to && e.value.to <= len
          ? Decoration.set([spotlightMark.range(e.value.from, e.value.to)])
          : Decoration.none;
    }
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

export function spotlight(view: EditorView, span: { from: number; to: number } | null, scroll = false): void {
  const effects: StateEffect<unknown>[] = [spotlightEffect.of(span)];
  if (span && scroll) effects.push(EditorView.scrollIntoView(span.from, { y: "center" }));
  view.dispatch({ effects });
}

// ── Factory ───────────────────────────────────────────────────────────────

export interface EditorOptions {
  doc: string;
  label: string;
  readOnly?: boolean;
  onChange?: (value: string) => void;
  /** Ctrl/⌘ + Enter (instead of CodeMirror's default "insert blank line"). */
  onRun?: () => void;
  extensions?: Extension[];
}

export function createEditor(parent: HTMLElement, options: EditorOptions): EditorView {
  const extensions: Extension[] = [
    lineNumbers(),
    highlightActiveLineGutter(),
    drawSelection(),
    dogwoodLanguage,
    syntaxHighlighting(highlight),
    bracketMatching(),
    highlightSelectionMatches(),
    spotlightField,
    theme,
    EditorView.contentAttributes.of({ "aria-label": options.label }),
    ...(options.extensions ?? []),
  ];
  if (options.readOnly) {
    extensions.push(EditorState.readOnly.of(true), EditorView.editable.of(false), EditorView.lineWrapping);
  } else {
    extensions.push(
      Prec.highest(keymap.of([{ key: "Mod-Enter", run: () => (options.onRun?.(), true) }])),
      history(),
      indentOnInput(),
      closeBrackets(),
      highlightActiveLine(),
      lintGutter(),
      keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, indentWithTab]),
      EditorView.updateListener.of((u) => {
        if (u.docChanged) options.onChange?.(u.state.doc.toString());
      }),
    );
  }
  return new EditorView({ parent, state: EditorState.create({ doc: options.doc, extensions }) });
}

/** Replace the whole document, without it counting as a user edit in undo history. */
export function replaceDoc(view: EditorView, doc: string): void {
  if (view.state.doc.toString() === doc) return;
  view.dispatch({
    changes: { from: 0, to: view.state.doc.length, insert: doc },
    annotations: Transaction.addToHistory.of(false),
  });
}

/** Show Dogwood's diagnostics for this editor inline. */
export function showProblems(view: EditorView, problems: Problem[]): void {
  const len = view.state.doc.length;
  const diagnostics: Diagnostic[] = [];
  for (const p of problems) {
    for (const r of p.ranges) {
      const from = Math.min(r.from, len);
      const to = Math.min(Math.max(r.to, from), len);
      const message = [p.message, r.message && r.message !== p.message ? r.message : "", p.help ? `help: ${p.help}` : ""]
        .filter(Boolean)
        .join("\n");
      diagnostics.push({ from, to, severity: p.severity === "advice" ? "info" : p.severity, message });
    }
  }
  view.dispatch(setDiagnostics(view.state, diagnostics));
}

export function focusAt(view: EditorView, pos: number): void {
  const at = Math.min(pos, view.state.doc.length);
  view.dispatch({ selection: { anchor: at }, effects: EditorView.scrollIntoView(at, { y: "center" }) });
  view.focus();
}
