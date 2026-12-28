import { isolateHistory } from '@codemirror/commands';
import { EditorSelection, type ChangeSpec } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { editTableAt } from './livePreview';

/** Obalí výběr značkou (např. ** pro tučné); podruhé ji zase odebere. */
export function toggleWrap(view: EditorView, mark: string): boolean {
  const { state } = view;
  const n = mark.length;
  const tr = state.changeByRange((range) => {
    let { from, to } = range;
    // Kurzor uvnitř slova formátuje celé slovo; na jeho okraji jen připraví značky pro další psaní.
    let caret: number | null = null;
    if (range.empty) {
      const word = state.wordAt(from);
      if (word && word.from < from && from < word.to) {
        caret = from;
        ({ from, to } = word);
      }
    }
    const before = state.sliceDoc(Math.max(0, from - n), from);
    const after = state.sliceDoc(to, to + n);
    const inner = state.sliceDoc(from, to);
    const keep = (shift: number, a: number, b: number) =>
      caret == null ? EditorSelection.range(a, b) : EditorSelection.cursor(caret + shift);

    // Značky jsou těsně kolem výběru → odebrat.
    if (before === mark && after === mark) {
      return {
        changes: [
          { from: from - n, to: from },
          { from: to, to: to + n },
        ],
        range: keep(-n, from - n, to - n),
      };
    }
    // Značky jsou součástí výběru → odebrat.
    if (inner.length >= 2 * n && inner.startsWith(mark) && inner.endsWith(mark)) {
      return {
        changes: [
          { from, to: from + n },
          { from: to - n, to },
        ],
        range: EditorSelection.range(from, to - 2 * n),
      };
    }
    if (from === to) {
      return {
        changes: { from, insert: mark + mark },
        range: EditorSelection.cursor(from + n),
      };
    }
    return {
      changes: [
        { from, insert: mark },
        { from: to, insert: mark },
      ],
      range: keep(n, from + n, to + n),
    };
  });
  view.dispatch(state.update(tr, { scrollIntoView: true, userEvent: 'input.format' }));
  view.focus();
  return true;
}

const PREFIX = /^(\s*)(#{1,6}\s+|>\s?|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+)?/;

function selectedLines(view: EditorView) {
  const { state } = view;
  const lines = new Map<number, { from: number; text: string }>();
  for (const r of state.selection.ranges) {
    const first = state.doc.lineAt(r.from).number;
    const last = state.doc.lineAt(r.to).number;
    for (let i = first; i <= last; i++) {
      const l = state.doc.line(i);
      lines.set(i, { from: l.from, text: l.text });
    }
  }
  return [...lines.entries()].sort((a, b) => a[0] - b[0]).map(([, l]) => l);
}

/**
 * Nastaví typ řádku: nadpis, odrážka, úkol, citace… Stejný typ podruhé ho zruší.
 * `make` dostane pořadí řádku (pro číslované seznamy).
 */
function setLinePrefix(view: EditorView, matches: (prefix: string) => boolean, make: (i: number) => string): boolean {
  const lines = selectedLines(view);
  const nonEmpty = lines.filter((l) => l.text.trim().length > 0 || lines.length === 1);
  const allHave = nonEmpty.every((l) => matches(PREFIX.exec(l.text)![2] ?? ''));
  const changes: ChangeSpec[] = [];
  nonEmpty.forEach((l, i) => {
    const m = PREFIX.exec(l.text)!;
    const indent = m[1].length;
    const old = m[2] ?? '';
    changes.push({ from: l.from + indent, to: l.from + indent + old.length, insert: allHave ? '' : make(i) });
  });
  // Kurzor na začátku řádku má zůstat za vloženou značkou, ne před ní.
  const set = view.state.changes(changes);
  view.dispatch({
    changes: set,
    selection: view.state.selection.map(set, 1),
    scrollIntoView: true,
    userEvent: 'input.format',
  });
  view.focus();
  return true;
}

export function setHeading(view: EditorView, level: number): boolean {
  if (level === 0) return setLinePrefix(view, () => false, () => '');
  const mark = '#'.repeat(level) + ' ';
  return setLinePrefix(view, (p) => p.trimEnd() === mark.trimEnd(), () => mark);
}

export const toggleBullet = (view: EditorView) =>
  setLinePrefix(view, (p) => /^[-*+]\s+$/.test(p), () => '- ');
export const toggleOrdered = (view: EditorView) =>
  setLinePrefix(view, (p) => /^\d+[.)]\s+$/.test(p), (i) => `${i + 1}. `);
export const toggleTask = (view: EditorView) =>
  setLinePrefix(view, (p) => /^[-*+]\s+\[[ xX]\]\s+$/.test(p), () => '- [ ] ');
export const toggleQuote = (view: EditorView) =>
  setLinePrefix(view, (p) => /^>\s?$/.test(p), () => '> ');

/** Vloží blok na samostatné řádky; `select` označí část vloženého textu. */
function insertBlock(view: EditorView, text: string, select?: [number, number]): boolean {
  const { state } = view;
  const r = state.selection.main;
  const line = state.doc.lineAt(r.to);
  const atEmptyLine = line.text.trim() === '';
  const from = atEmptyLine ? line.from : line.to;
  const to = atEmptyLine ? line.to : line.to;
  const lead = atEmptyLine ? '' : '\n\n';
  const insert = lead + text + '\n';
  const base = from + lead.length;
  view.dispatch({
    changes: { from, to, insert },
    selection: select
      ? EditorSelection.range(base + select[0], base + select[1])
      : EditorSelection.cursor(base + text.length + 1),
    scrollIntoView: true,
    userEvent: 'input.format',
  });
  view.focus();
  return true;
}

export function insertCodeBlock(view: EditorView): boolean {
  const { state } = view;
  const r = state.selection.main;
  if (!r.empty) {
    const from = state.doc.lineAt(r.from).from;
    const to = state.doc.lineAt(r.to).to;
    view.dispatch({
      changes: [
        { from, insert: '```\n' },
        { from: to, insert: '\n```' },
      ],
      userEvent: 'input.format',
    });
    view.focus();
    return true;
  }
  return insertBlock(view, '```\n\n```', [4, 4]);
}

export const insertHr = (view: EditorView) => insertBlock(view, '---');

export function insertTable(view: EditorView, head: string, cell: string, live = false): boolean {
  const h = `| ${head} 1 | ${head} 2 | ${head} 3 |`;
  const sep = h.replace(/[^|]/g, '-').replace(/\|-/g, '| ').replace(/-\|/g, ' |');
  const row = h.replace(new RegExp(`${head} \\d`, 'g'), (m) => cell.padEnd(m.length));
  if (!live) return insertBlock(view, [h, sep, row, row].join('\n'), [2, 2 + head.length + 2]);
  // V živém náhledu se tabulka rovnou vykreslí s prázdnými buňkami a otevře se první z nich k psaní.
  const blank = h.replace(/[^|]/g, ' ');
  const text = [h, sep, blank, blank].join('\n');
  insertBlock(view, text);
  const end = view.state.selection.main.head;
  editTableAt(view, end - 1 - text.length, 0, 0);
  return true;
}

const URL_RE = /^(https?:\/\/|mailto:)\S+$/i;

/** Odkaz: z výběru udělá [výběr](url); vybraná adresa se stane cílem. */
export function insertLink(view: EditorView, placeholder: string): boolean {
  const { state } = view;
  const r = state.selection.main;
  const text = state.sliceDoc(r.from, r.to);
  if (URL_RE.test(text)) {
    view.dispatch({
      changes: { from: r.from, to: r.to, insert: `[${placeholder}](${text})` },
      selection: EditorSelection.range(r.from + 1, r.from + 1 + placeholder.length),
      userEvent: 'input.format',
    });
  } else if (text) {
    const insert = `[${text}](https://)`;
    view.dispatch({
      changes: { from: r.from, to: r.to, insert },
      selection: EditorSelection.range(r.from + text.length + 3, r.from + insert.length - 1),
      userEvent: 'input.format',
    });
  } else {
    view.dispatch({
      changes: { from: r.from, insert: `[${placeholder}](https://)` },
      selection: EditorSelection.range(r.from + 1, r.from + 1 + placeholder.length),
      userEvent: 'input.format',
    });
  }
  view.focus();
  return true;
}

/** Vložení adresy přes vybraný text z něj rovnou udělá odkaz. */
export function pasteAsLink(view: EditorView, pasted: string): boolean {
  const url = pasted.trim();
  const r = view.state.selection.main;
  if (r.empty || !URL_RE.test(url)) return false;
  const text = view.state.sliceDoc(r.from, r.to);
  if (/\n/.test(text) || URL_RE.test(text)) return false;
  const insert = `[${text}](${url})`;
  view.dispatch({
    changes: { from: r.from, to: r.to, insert },
    selection: EditorSelection.cursor(r.from + insert.length),
    userEvent: 'input.paste',
  });
  return true;
}

export function insertText(view: EditorView, text: string): boolean {
  view.dispatch(view.state.replaceSelection(text), { scrollIntoView: true, userEvent: 'input' });
  view.focus();
  return true;
}

/**
 * Vloží text převedený z formátované schránky na Markdown. Vkládá se ve dvou krocích:
 * nejdřív prostý text, pak jeho náhrada Markdownem. Jedno „Zpět“ tak vrátí prostý text.
 */
export function pasteConverted(view: EditorView, plain: string, markdown: string): void {
  const r = view.state.selection.main;
  const line = view.state.doc.lineAt(r.from);
  const block = /\n/.test(markdown);
  // Víceřádkový obsah (tabulka, seznam) začíná na vlastním řádku.
  const lead = block && view.state.sliceDoc(line.from, r.from).trim() !== '' ? '\n\n' : '';
  const first = plain.replace(/\r\n?/g, '\n') || markdown;
  view.dispatch({
    changes: { from: r.from, to: r.to, insert: first },
    selection: EditorSelection.cursor(r.from + first.length),
    userEvent: 'input.paste',
  });
  if (first === markdown && !lead) return;
  const insert = lead + markdown;
  view.dispatch({
    changes: { from: r.from, to: r.from + first.length, insert },
    selection: EditorSelection.cursor(r.from + insert.length),
    annotations: isolateHistory.of('full'),
    scrollIntoView: true,
    userEvent: 'input.paste',
  });
}
