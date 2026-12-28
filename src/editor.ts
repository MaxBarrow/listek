import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab, redo, undo } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { HighlightStyle, indentOnInput, LanguageDescription, syntaxHighlighting } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { highlightSelectionMatches, openSearchPanel, search, searchKeymap } from '@codemirror/search';
import { Compartment, EditorSelection, EditorState, type Extension } from '@codemirror/state';
import { drawSelection, dropCursor, EditorView, keymap, placeholder } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';
import { cmPhrases, t as tr } from './i18n';
import { linkAt, livePreview } from './livePreview';
import * as md from './mdCommands';
import { htmlToMarkdown, tsvToMarkdown } from './paste';
import type { Kind } from './paths';
import { settings } from './store';

export interface EditorHooks {
  onChange(state: EditorState): void;
  onCursor(): void;
  openLink(url: string): void;
  pasteImage(file: File): void;
}

let hooks: EditorHooks;
export let view: EditorView;

const liveComp = new Compartment();
const phraseComp = new Compartment();
const spellComp = new Compartment();
const langComp = new Compartment();

const highlight = HighlightStyle.define([
  { tag: t.heading, fontWeight: '700', color: 'var(--heading)' },
  { tag: t.strong, fontWeight: '700' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strikethrough, textDecoration: 'line-through', color: 'var(--muted)' },
  { tag: t.link, color: 'var(--link)' },
  { tag: t.url, color: 'var(--faint)' },
  { tag: t.monospace, fontFamily: 'var(--mono)', fontSize: '0.9em' },
  { tag: [t.processingInstruction, t.contentSeparator, t.labelName], color: 'var(--mark)' },
  { tag: t.quote, color: 'var(--quote)' },
  { tag: t.atom, color: 'var(--accent)' },
  { tag: [t.keyword, t.operatorKeyword, t.modifier], color: 'var(--c-keyword)' },
  { tag: [t.string, t.special(t.string), t.regexp], color: 'var(--c-string)' },
  { tag: [t.number, t.bool, t.null], color: 'var(--c-number)' },
  { tag: [t.comment, t.lineComment, t.blockComment], color: 'var(--c-comment)', fontStyle: 'italic' },
  { tag: [t.typeName, t.className, t.tagName], color: 'var(--c-type)' },
  { tag: [t.function(t.variableName), t.propertyName, t.attributeName], color: 'var(--c-func)' },
]);

function spellAttrs(): Extension {
  const on = String(settings.spellcheck);
  return EditorView.contentAttributes.of({ spellcheck: on, autocorrect: 'off', autocapitalize: 'off' });
}

function liveExt(kind: Kind): Extension {
  return kind === 'md' && settings.mode === 'live' ? livePreview() : [];
}

function extensions(kind: Kind): Extension[] {
  const mdKeys =
    kind === 'md'
      ? [
          { key: 'Mod-b', run: (v: EditorView) => md.toggleWrap(v, '**') },
          { key: 'Mod-i', run: (v: EditorView) => md.toggleWrap(v, '*') },
          { key: 'Mod-Shift-x', run: (v: EditorView) => md.toggleWrap(v, '~~') },
          { key: 'Mod-Shift-c', run: (v: EditorView) => md.toggleWrap(v, '`') },
          { key: 'Mod-k', run: (v: EditorView) => md.insertLink(v, tr('tb.link.text')) },
          ...[1, 2, 3, 4, 5, 6].map((n) => ({ key: `Mod-${n}`, run: (v: EditorView) => md.setHeading(v, n) })),
          { key: 'Mod-Shift-7', run: md.toggleOrdered },
          { key: 'Mod-Shift-8', run: md.toggleBullet },
          { key: 'Mod-Shift-9', run: md.toggleTask },
        ]
      : [];

  return [
    history(),
    drawSelection(),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    indentOnInput(),
    closeBrackets(),
    highlightSelectionMatches(),
    search({ top: true }),
    EditorView.lineWrapping,
    syntaxHighlighting(highlight),
    placeholder(tr('editor.placeholder')),
    keymap.of([...mdKeys, ...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, indentWithTab]),
    kind === 'md' ? markdown({ base: markdownLanguage, codeLanguages: languages }) : [],
    langComp.of([]),
    liveComp.of(liveExt(kind)),
    phraseComp.of(EditorState.phrases.of(cmPhrases())),
    spellComp.of(spellAttrs()),
    EditorView.updateListener.of((u) => {
      if (u.docChanged) hooks.onChange(u.state);
      if (u.docChanged || u.selectionSet) hooks.onCursor();
    }),
    EditorView.domEventHandlers({
      mousedown(e, v) {
        if (!(e.metaKey || e.ctrlKey) || e.button !== 0) return false;
        const pos = v.posAtCoords({ x: e.clientX, y: e.clientY });
        if (pos == null) return false;
        const url = linkAt(v, pos);
        if (!url) return false;
        e.preventDefault();
        hooks.openLink(url);
        return true;
      },
      paste(e, v) {
        if (kind !== 'md') return false;
        const text = e.clipboardData?.getData('text/plain') ?? '';
        if (text && md.pasteAsLink(v, text)) {
          e.preventDefault();
          return true;
        }
        const html = e.clipboardData?.getData('text/html');
        const converted = (html && htmlToMarkdown(html)) || tsvToMarkdown(text);
        if (converted && converted !== text.trim()) {
          e.preventDefault();
          md.pasteConverted(v, text, converted);
          return true;
        }
        const image = Array.from(e.clipboardData?.files ?? []).find((f) => f.type.startsWith('image/'));
        if (image && !text) {
          e.preventDefault();
          hooks.pasteImage(image);
          return true;
        }
        return false;
      },
    }),
  ];
}

export function makeState(text: string, kind: Kind): EditorState {
  return EditorState.create({ doc: text, extensions: extensions(kind) });
}

function syncEffects(kind: Kind) {
  return [
    liveComp.reconfigure(liveExt(kind)),
    phraseComp.reconfigure(EditorState.phrases.of(cmPhrases())),
    spellComp.reconfigure(spellAttrs()),
  ];
}

/** Vrátí stav dokumentu srovnaný s aktuálním nastavením (režim, jazyk, pravopis). */
export function syncState(state: EditorState, kind: Kind): EditorState {
  return state.update({ effects: syncEffects(kind) }).state;
}

/** Totéž pro právě zobrazený dokument, bez ztráty pozice a historie. */
export function refreshView(kind: Kind): void {
  view.dispatch({ effects: syncEffects(kind) });
}

/** Zvýraznění syntaxe pro soubor podle jeho názvu (JSON, YAML, CSS…), nebo null. */
export async function languageFor(path: string): Promise<Extension | null> {
  const name = path.split(/[\\/]/).pop() ?? path;
  const desc = LanguageDescription.matchFilename(languages, name);
  if (!desc || desc.name === 'Markdown') return null;
  try {
    return await desc.load();
  } catch {
    return null;
  }
}

export function withLanguage(state: EditorState, ext: Extension): EditorState {
  return state.update({ effects: langComp.reconfigure(ext) }).state;
}

export function setViewLanguage(ext: Extension): void {
  view.dispatch({ effects: langComp.reconfigure(ext) });
}

export function initEditor(parent: HTMLElement, h: EditorHooks): void {
  hooks = h;
  view = new EditorView({ parent, state: makeState('', 'txt') });
}

export function gotoLine(line: number, select?: string): void {
  const doc = view.state.doc;
  const l = doc.line(Math.max(1, Math.min(line, doc.lines)));
  let sel = EditorSelection.cursor(l.from);
  if (select) {
    const i = l.text.toLowerCase().indexOf(select.toLowerCase());
    if (i >= 0) sel = EditorSelection.range(l.from + i, l.from + i + select.length);
  }
  view.dispatch({ selection: sel, effects: EditorView.scrollIntoView(sel.from, { y: 'start', yMargin: 60 }) });
  view.focus();
}

export function openFind(): void {
  view.focus();
  openSearchPanel(view);
}

export const editorUndo = () => (undo(view), view.focus());
export const editorRedo = () => (redo(view), view.focus());
