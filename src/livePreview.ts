import { syntaxTree } from '@codemirror/language';
import { type EditorState, type Extension, type Range, StateField } from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate, WidgetType } from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';
import { t } from './i18n';
import { renderInline } from './render';
import {
  type Align,
  cellToSource,
  deleteCol,
  deleteRow,
  getCell,
  insertCol,
  insertRow,
  parseTable,
  serializeTable,
  setAlign,
  setCell,
  type Table,
} from './table';
import { popupMenu } from './ui/dialogs';

/**
 * Živý náhled: Markdown se formátuje přímo v editoru. Značky (#, **, [ ]…)
 * zmizí, jakmile kurzor opustí řádek nebo prvek, a vrátí se, když se na něj vrátí.
 */

class CheckWidget extends WidgetType {
  constructor(readonly checked: boolean) {
    super();
  }
  eq(other: CheckWidget) {
    return other.checked === this.checked;
  }
  toDOM(view: EditorView) {
    const el = document.createElement('input');
    el.type = 'checkbox';
    el.className = 'cm-lp-check';
    el.checked = this.checked;
    el.onmousedown = (e) => e.preventDefault();
    el.onclick = (e) => {
      e.preventDefault();
      const pos = view.posAtDOM(el);
      const cur = view.state.sliceDoc(pos, pos + 3);
      if (!/^\[[ xX]\]$/.test(cur)) return;
      view.dispatch({ changes: { from: pos + 1, to: pos + 2, insert: cur[1] === ' ' ? 'x' : ' ' } });
    };
    return el;
  }
  ignoreEvent() {
    return true;
  }
}

class BulletWidget extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const el = document.createElement('span');
    el.className = 'cm-lp-bullet';
    el.textContent = '•';
    return el;
  }
}

class HrWidget extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const el = document.createElement('span');
    el.className = 'cm-lp-hr';
    return el;
  }
}

const hide = Decoration.replace({});
const bullet = Decoration.replace({ widget: new BulletWidget() });
const hr = Decoration.replace({ widget: new HrWidget() });
const lineClass = (cls: string, style?: string) =>
  Decoration.line({ attributes: style ? { class: cls, style } : { class: cls } });

const SPACE = 0.28; // přibližná šířka mezery v em u proporcionálního písma
const MARK = 1.35; // šířka odrážky / zaškrtávátka v em (viz CSS)

function build(view: EditorView): DecorationSet {
  const out: Range<Decoration>[] = [];
  const { state } = view;
  const { doc } = state;
  const ranges = state.selection.ranges;

  const touches = (from: number, to: number) => ranges.some((r) => r.from <= to && r.to >= from);
  const lineActive = (pos: number) => {
    const line = doc.lineAt(pos);
    return touches(line.from, line.to);
  };
  const eachLine = (from: number, to: number, fn: (lineFrom: number, i: number, last: boolean) => void) => {
    const first = doc.lineAt(from).number;
    const end = doc.lineAt(to).number;
    for (let n = first; n <= end; n++) fn(doc.line(n).from, n - first, n === end);
  };
  const seenLines = new Set<string>();
  const addLine = (pos: number, cls: string, style?: string) => {
    const key = pos + cls;
    if (seenLines.has(key)) return;
    seenLines.add(key);
    out.push(lineClass(cls, style).range(pos));
  };

  for (const { from, to } of view.visibleRanges) {
    syntaxTree(state).iterate({
      from,
      to,
      enter(ref) {
        const name = ref.name;
        const node = ref.node;

        const heading = /^ATXHeading(\d)$/.exec(name) ?? /^SetextHeading(\d)$/.exec(name);
        if (heading) {
          addLine(doc.lineAt(ref.from).from, `cm-lp-h cm-lp-h${heading[1]}`);
          return;
        }

        switch (name) {
          case 'HeaderMark': {
            if (!node.parent?.name.startsWith('ATXHeading') || lineActive(ref.from)) return;
            const line = doc.lineAt(ref.from);
            if (ref.from === node.parent.from) {
              const end = Math.min(ref.to + 1, line.to);
              if (end > ref.from && end < line.to) out.push(hide.range(ref.from, end));
            } else if (ref.to > ref.from) {
              out.push(hide.range(ref.from, ref.to));
            }
            return;
          }

          case 'EmphasisMark':
          case 'StrikethroughMark': {
            const p = node.parent;
            if (p && !touches(p.from, p.to)) out.push(hide.range(ref.from, ref.to));
            return;
          }

          case 'InlineCode': {
            out.push(Decoration.mark({ class: 'cm-lp-code' }).range(ref.from, ref.to));
            return;
          }

          case 'CodeMark': {
            const p = node.parent;
            if (p?.name === 'InlineCode' && !touches(p.from, p.to)) out.push(hide.range(ref.from, ref.to));
            return;
          }

          case 'Link': {
            const marks = node.getChildren('LinkMark');
            if (marks.length < 2) return;
            const textFrom = marks[0].to;
            const textTo = marks[1].from;
            const next = state.sliceDoc(marks[1].to, marks[1].to + 1);
            if (textTo <= textFrom || (next !== '(' && next !== '[')) return;
            out.push(Decoration.mark({ class: 'cm-lp-link' }).range(textFrom, textTo));
            if (!touches(ref.from, ref.to)) {
              out.push(hide.range(marks[0].from, marks[0].to));
              out.push(hide.range(marks[1].from, ref.to));
            }
            return;
          }

          case 'Image': {
            const url = node.getChild('URL');
            const marks = node.getChildren('LinkMark');
            const alt = marks.length >= 2 ? state.sliceDoc(marks[0].to, marks[1].from) : '';
            if (url) {
              image(ref.from, ref.to, state.sliceDoc(url.from, url.to), alt, null);
              return false;
            }
            // Obrázek zapsaný odkazem: ![popis][značka], cíl je jinde v dokumentu jako „[značka]: adresa“.
            const label = node.getChild('LinkLabel');
            const name = (label ? state.sliceDoc(label.from + 1, label.to - 1) : '') || alt;
            const target = name ? references(doc).get(refKey(name)) : undefined;
            if (target) image(ref.from, ref.to, target, alt, null, false);
            return false;
          }

          // Definice odkazu s vloženými daty (obrázek z Google Dokumentů) by zabrala tisíce řádků;
          // mimo úpravy se z ní ukazuje jen značka a velikost.
          case 'LinkReference': {
            const url = node.getChild('URL');
            if (!url || url.to - url.from < 200 || lineActive(ref.from)) return false;
            const head = state.sliceDoc(url.from, url.from + 6);
            if (!/^<?data:/i.test(head)) return false;
            out.push(Decoration.replace({ widget: new DataWidget(url.to - url.from) }).range(url.from, url.to));
            return false;
          }

          // Obrázek zapsaný jako <img …> (tak se ukládá nastavená šířka).
          case 'HTMLTag':
          case 'HTMLBlock': {
            const text = state.sliceDoc(ref.from, ref.to);
            const tag = parseImgTag(text);
            if (!tag) return;
            const lead = text.length - text.trimStart().length;
            image(ref.from + lead, ref.from + lead + text.trim().length, tag.src, tag.alt, tag.width);
            return false;
          }

          case 'Blockquote': {
            eachLine(ref.from, ref.to, (pos) => addLine(pos, 'cm-lp-quote'));
            return;
          }

          case 'QuoteMark': {
            if (lineActive(ref.from)) return;
            const end = state.sliceDoc(ref.to, ref.to + 1) === ' ' ? ref.to + 1 : ref.to;
            out.push(hide.range(ref.from, end));
            return;
          }

          case 'ListItem': {
            listItem(node);
            return;
          }

          case 'FencedCode':
          case 'CodeBlock': {
            eachLine(ref.from, ref.to, (pos, i, last) => {
              let cls = 'cm-lp-codeblock';
              if (i === 0) cls += ' cm-lp-codeblock-first';
              if (last) cls += ' cm-lp-codeblock-last';
              addLine(pos, cls);
            });
            return;
          }

          case 'Table': {
            // Vykreslenou tabulku obstarává tableField; tady jen zdrojová podoba při úpravách.
            if (tableRange(state, node).active) {
              eachLine(ref.from, ref.to, (pos, i) => addLine(pos, i === 0 ? 'cm-lp-table cm-lp-table-head' : 'cm-lp-table'));
            }
            return false;
          }

          case 'HorizontalRule': {
            if (!lineActive(ref.from) && ref.to > ref.from) out.push(hr.range(ref.from, ref.to));
            return;
          }
        }
      },
    });
  }

  function image(from: number, to: number, url: string, alt: string, width: number | null, resizable = true) {
    const src = resolveImage(url);
    if (!src) return;
    const source = state.sliceDoc(from, to);
    // Bez adresy ve widgetu se nenabízí změna velikosti (u obrázků zapsaných odkazem by se přepsal jejich zápis).
    if (!resizable) url = '';
    if (touches(from, to)) {
      // Při úpravách zůstává zápis viditelný a obrázek se ukáže pod ním.
      out.push(Decoration.widget({ widget: new ImageWidget(src, url, alt, width, source, true), side: 1 }).range(to));
    } else {
      out.push(Decoration.replace({ widget: new ImageWidget(src, url, alt, width, source, false) }).range(from, to));
    }
  }

  function listItem(item: SyntaxNode) {
    const mark = item.getChild('ListMark');
    if (!mark) return;
    const line = doc.lineAt(mark.from);
    const lead = mark.from - line.from;
    const ordered = item.parent?.name === 'OrderedList';
    const task = item.getChild('Task')?.getChild('TaskMarker') ?? null;
    const markLen = mark.to - mark.from;

    // Předsazení: zalomené řádky se zarovnají pod text, ne pod odrážku.
    const markWidth = ordered ? markLen * 0.6 : MARK;
    const indent = lead * SPACE + markWidth + SPACE;
    let cls = 'cm-lp-li';

    if (task) {
      const checked = /x/i.test(state.sliceDoc(task.from, task.to));
      if (checked) cls += ' cm-lp-done';
      if (!touches(mark.from, task.to)) {
        out.push(hide.range(mark.from, task.from));
        out.push(Decoration.replace({ widget: new CheckWidget(checked) }).range(task.from, task.to));
      }
    } else if (ordered) {
      out.push(Decoration.mark({ class: 'cm-lp-olmark' }).range(mark.from, mark.to));
    } else if (!touches(mark.from, mark.to)) {
      out.push(bullet.range(mark.from, mark.to));
    } else {
      out.push(Decoration.mark({ class: 'cm-lp-rawmark' }).range(mark.from, mark.to));
    }

    addLine(line.from, cls, `padding-left:${indent.toFixed(2)}em;text-indent:-${indent.toFixed(2)}em`);
  }

  return Decoration.set(out, true);
}

const plugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = build(view);
    }
    update(u: ViewUpdate) {
      if (
        u.docChanged ||
        u.viewportChanged ||
        u.selectionSet ||
        syntaxTree(u.startState) !== syntaxTree(u.state)
      ) {
        this.decorations = build(u.view);
      }
    }
  },
  { decorations: (v) => v.decorations },
);

// ───────────────────────── tabulky ─────────────────────────

function tableRange(state: EditorState, node: SyntaxNode): { from: number; to: number; active: boolean } {
  const from = state.doc.lineAt(node.from).from;
  const to = state.doc.lineAt(node.to).to;
  const active = state.selection.ranges.some((r) => r.from <= to && r.to >= from);
  return { from, to, active };
}

type TableElement = HTMLElement & { editCell?: (r: number, c: number) => void };

/** Rozepsaná buňka tabulky; uložení dokumentu ji má nejdřív zapsat do textu. */
let commitActiveCell: (() => void) | null = null;
export function commitTableEdit(): void {
  commitActiveCell?.();
}

/**
 * Začne upravovat buňku tabulky, která ve zdroji začíná na pozici `pos`.
 * Běží hned (editor už má po změně nový DOM), aby fokus nestihl spadnout do textu pod tabulkou.
 */
export function editTableAt(view: EditorView, pos: number, r: number, c: number): void {
  const attempt = () => {
    for (const el of Array.from(view.contentDOM.querySelectorAll('.cm-lp-tablewrap')) as TableElement[]) {
      if (view.posAtDOM(el) === pos) {
        el.editCell?.(r, c);
        return true;
      }
    }
    return false;
  };
  if (!attempt()) requestAnimationFrame(attempt);
}

/**
 * Vykreslená tabulka, kterou jde upravovat přímo: klepnutí do buňky ji otevře k psaní,
 * Tab a Enter přecházejí mezi buňkami, pravé tlačítko nabízí řádky, sloupce a zarovnání.
 */
class TableWidget extends WidgetType {
  constructor(readonly source: string) {
    super();
  }
  eq(other: TableWidget) {
    return other.source === this.source;
  }
  toDOM(view: EditorView) {
    const source = this.source;
    const model = parseTable(source);
    const cols = model.head.length;
    const lastRow = model.rows.length;
    const wrap = document.createElement('div') as TableElement;
    wrap.className = 'cm-lp-tablewrap';
    const box = wrap.appendChild(document.createElement('div'));
    box.className = 'cm-lp-tablebox';
    const table = box.appendChild(document.createElement('table'));
    const cells: HTMLElement[][] = [];
    let editing: { r: number; c: number; input: HTMLInputElement } | null = null;

    const start = () => {
      const from = view.posAtDOM(wrap);
      return view.state.sliceDoc(from, from + source.length) === source ? from : -1;
    };

    /** Zapíše novou podobu tabulky do dokumentu a případně pokračuje úpravou další buňky. */
    const apply = (next: Table, focus?: [number, number]) => {
      const from = start();
      if (from < 0) return;
      const text = serializeTable(next);
      editing = null;
      commitActiveCell = null;
      if (text !== source) {
        view.dispatch({ changes: { from, to: from + source.length, insert: text }, userEvent: 'input.table' });
      } else {
        paint();
      }
      if (focus) editTableAt(view, from, focus[0], focus[1]);
    };

    const withEdit = (): Table =>
      editing ? setCell(model, editing.r, editing.c, cellToSource(editing.input.value)) : model;

    const commit = (focus?: [number, number]) => {
      let next = withEdit();
      if (focus && focus[0] > lastRow) next = insertRow(next, lastRow + 1);
      apply(next, focus);
    };

    const cancel = () => {
      editing = null;
      commitActiveCell = null;
      paint();
      view.focus();
    };

    const paintCell = (r: number, c: number) => {
      const cell = cells[r][c];
      cell.classList.remove('editing');
      cell.innerHTML = renderInline(getCell(model, r, c));
    };
    const paint = () => cells.forEach((row, r) => row.forEach((_, c) => paintCell(r, c)));

    const edit = (r: number, c: number) => {
      const cell = cells[r]?.[c];
      if (!cell) return;
      const input = document.createElement('input');
      input.className = 'cm-lp-cellinput';
      input.spellcheck = false;
      input.value = getCell(model, r, c);
      const fit = () => (input.size = Math.max(3, input.value.length + 1));
      fit();
      cell.classList.add('editing');
      cell.replaceChildren(input);
      editing = { r, c, input };
      commitActiveCell = () => commit();
      input.oninput = fit;
      input.onblur = () => {
        if (editing?.input === input) commit();
      };
      input.onkeydown = (e) => {
        if (e.metaKey || e.ctrlKey || e.altKey) return;
        const go = (nr: number, nc: number) => {
          e.preventDefault();
          commit([nr, nc]);
        };
        if (e.key === 'Tab' && !e.shiftKey) c + 1 < cols ? go(r, c + 1) : go(r + 1, 0);
        else if (e.key === 'Tab') c > 0 ? go(r, c - 1) : r > 0 ? go(r - 1, cols - 1) : e.preventDefault();
        else if (e.key === 'Enter' || e.key === 'ArrowDown') go(r + 1, c);
        else if (e.key === 'ArrowUp' && r > 0) go(r - 1, c);
        else if (e.key === 'Escape') {
          e.preventDefault();
          cancel();
        } else return;
        e.stopPropagation();
      };
      input.focus();
      input.select();
    };
    wrap.editCell = edit;

    const menu = (r: number, c: number, e: MouseEvent) => {
      e.preventDefault();
      const base = withEdit();
      const align = (a: Align) => ({
        label: t('tbl.align_' + (a || 'none')),
        checked: model.align[c] === a,
        run: () => apply(setAlign(base, c, a)),
      });
      popupMenu(
        [
          ...(r > 0 ? [{ label: t('tbl.row_above'), run: () => apply(insertRow(base, r), [r, c]) }] : []),
          { label: t('tbl.row_below'), run: () => apply(insertRow(base, r + 1), [r + 1, c]) },
          { label: t('tbl.col_left'), run: () => apply(insertCol(base, c), [r, c]) },
          { label: t('tbl.col_right'), run: () => apply(insertCol(base, c + 1), [r, c + 1]) },
          {},
          align('left'),
          align('center'),
          align('right'),
          align(''),
          {},
          ...(r > 0 ? [{ label: t('tbl.del_row'), danger: true, run: () => apply(deleteRow(base, r)) }] : []),
          ...(cols > 1 ? [{ label: t('tbl.del_col'), danger: true, run: () => apply(deleteCol(base, c)) }] : []),
          {
            label: t('tbl.del_table'),
            danger: true,
            run: () => {
              const from = start();
              if (from < 0) return;
              const to = Math.min(view.state.doc.length, from + source.length + 1);
              view.dispatch({ changes: { from, to }, selection: { anchor: from }, userEvent: 'delete.table' });
              view.focus();
            },
          },
        ],
        { x: e.clientX, y: e.clientY },
      );
    };

    for (let r = 0; r <= lastRow; r++) {
      const section =
        r === 0
          ? table.appendChild(document.createElement('thead'))
          : (table.tBodies[0] ?? table.appendChild(document.createElement('tbody')));
      const tr = section.appendChild(document.createElement('tr'));
      cells.push([]);
      for (let c = 0; c < cols; c++) {
        const cell = tr.appendChild(document.createElement(r === 0 ? 'th' : 'td'));
        if (model.align[c]) cell.style.textAlign = model.align[c];
        cells[r].push(cell);
        cell.onmousedown = (e) => {
          if (e.button !== 0 || (editing && editing.r === r && editing.c === c)) return;
          const link = (e.target as HTMLElement).closest('a');
          e.preventDefault();
          if (link && (e.metaKey || e.ctrlKey)) {
            window.dispatchEvent(new CustomEvent('listek-open-link', { detail: link.getAttribute('href') }));
          } else if (editing) commit([r, c]);
          else edit(r, c);
        };
        cell.oncontextmenu = (e) => menu(r, c, e);
      }
    }
    paint();

    const button = (cls: string, title: string, run: () => void) => {
      const el = box.appendChild(document.createElement('button'));
      el.className = cls;
      el.title = title;
      el.textContent = '+';
      el.onmousedown = (e) => {
        e.preventDefault();
        run();
      };
    };
    button('cm-lp-addrow', t('tbl.add_row'), () => apply(insertRow(withEdit(), lastRow + 1), [lastRow + 1, 0]));
    button('cm-lp-addcol', t('tbl.add_col'), () => apply(insertCol(withEdit(), cols), [0, cols]));
    return wrap;
  }
  ignoreEvent() {
    return true;
  }
}

// ───────────────────────── obrázky ─────────────────────────

/** Převod adresy obrázku z Markdownu na adresu, kterou umí okno zobrazit (nastavuje aplikace). */
let resolveImage: (url: string) => string | null = (url) => url;
export function setImageResolver(fn: (url: string) => string | null): void {
  resolveImage = fn;
}

// ───────── odkazy definované jinde v dokumentu ─────────

const refKey = (label: string) => label.trim().replace(/\s+/g, ' ').toLowerCase();
const refCache = new WeakMap<object, Map<string, string>>();

/** Definice „[značka]: adresa“ z celého dokumentu (strom syntaxe nemusí sahat až na konec souboru). */
function references(doc: EditorState['doc']): Map<string, string> {
  let map = refCache.get(doc);
  if (map) return map;
  map = new Map();
  for (let n = 1; n <= doc.lines; n++) {
    const text = doc.line(n).text;
    if (text.length < 4 || !/^ {0,3}\[/.test(text)) continue;
    const m = /^ {0,3}\[([^\]]+)\]:\s*(?:<([^>]*)>|(\S+))/.exec(text);
    if (m && !map.has(refKey(m[1]))) map.set(refKey(m[1]), m[2] ?? m[3]);
  }
  refCache.set(doc, map);
  return map;
}

class DataWidget extends WidgetType {
  constructor(readonly length: number) {
    super();
  }
  eq(other: DataWidget) {
    return other.length === this.length;
  }
  toDOM() {
    const el = document.createElement('span');
    el.className = 'cm-lp-data';
    const kb = this.length * 0.75 / 1024;
    el.textContent = t('img.embedded', { size: kb >= 1024 ? (kb / 1024).toFixed(1) + ' MB' : Math.round(kb) + ' kB' });
    return el;
  }
}

/** Rozebere samostatnou značku <img …>; cokoli jiného vrací null. */
function parseImgTag(text: string): { src: string; alt: string; width: number | null } | null {
  const m = /^\s*<img\b([^<>]*?)\/?>\s*$/i.exec(text);
  if (!m) return null;
  const attr = (name: string) => new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(m[1]);
  const pick = (name: string) => {
    const a = attr(name);
    return a ? (a[1] ?? a[2] ?? a[3] ?? '') : '';
  };
  const src = pick('src');
  if (!src) return null;
  const width = parseInt(pick('width'), 10);
  const unescape = (v: string) => v.replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  return { src: unescape(src), alt: unescape(pick('alt')), width: Number.isFinite(width) && width > 0 ? width : null };
}

const attrEscape = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

class ImageWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly url: string,
    readonly alt: string,
    readonly width: number | null,
    readonly source: string,
    readonly below: boolean,
  ) {
    super();
  }
  eq(other: ImageWidget) {
    return other.src === this.src && other.source === this.source && other.below === this.below;
  }
  toDOM(view: EditorView) {
    const wrap = document.createElement('span');
    wrap.className = 'cm-lp-imgwrap' + (this.below ? ' below' : '');
    const img = wrap.appendChild(document.createElement('img'));
    img.className = 'cm-lp-img';
    img.alt = this.alt;
    img.title = this.alt;
    img.draggable = false;
    if (this.width) img.style.width = this.width + 'px';
    img.onerror = () => {
      wrap.classList.add('missing');
      wrap.textContent = this.alt || t('img.missing');
    };
    img.src = this.src;
    if (this.below) return wrap;
    const resizable = !!this.url;

    // Klepnutí na obrázek ukáže jeho zápis v Markdownu.
    wrap.onmousedown = (e) => {
      e.preventDefault();
      view.dispatch({ selection: { anchor: view.posAtDOM(wrap) + 1 } });
      view.focus();
    };

    if (!resizable) return wrap;

    const rewrite = (text: string) => {
      const from = view.posAtDOM(wrap);
      if (view.state.sliceDoc(from, from + this.source.length) !== this.source || text === this.source) return;
      view.dispatch({ changes: { from, to: from + this.source.length, insert: text }, userEvent: 'input.image' });
    };

    // Úchyt v rohu mění šířku; ta se uloží jako <img … width="…">, čemuž rozumí každý Markdown.
    const handle = wrap.appendChild(document.createElement('span'));
    handle.className = 'cm-lp-imghandle';
    handle.title = t('img.resize');
    handle.onmousedown = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const startX = e.clientX;
      const startW = img.getBoundingClientRect().width;
      const max = view.contentDOM.getBoundingClientRect().width - 80;
      let width = startW;
      wrap.classList.add('resizing');
      const move = (ev: MouseEvent) => {
        width = Math.round(Math.max(40, Math.min(max, startW + ev.clientX - startX)));
        img.style.width = width + 'px';
      };
      const up = () => {
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', up);
        wrap.classList.remove('resizing');
        if (Math.abs(width - startW) < 2) return;
        rewrite(`<img src="${attrEscape(this.url)}" alt="${attrEscape(this.alt)}" width="${width}">`);
      };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
    };
    // Dvojklik na úchyt vrátí původní velikost a běžný zápis obrázku.
    handle.ondblclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      rewrite(`![${this.alt}](${this.url})`);
    };
    return wrap;
  }
  ignoreEvent() {
    return true;
  }
}

function buildTables(state: EditorState): DecorationSet {
  const out: Range<Decoration>[] = [];
  syntaxTree(state).iterate({
    enter(ref) {
      if (ref.name !== 'Table') return;
      const { from, to, active } = tableRange(state, ref.node);
      if (!active && to > from) {
        out.push(Decoration.replace({ widget: new TableWidget(state.sliceDoc(from, to)), block: true }).range(from, to));
      }
      return false;
    },
  });
  return Decoration.set(out, true);
}

/** Tabulky se mimo úpravy vykreslují jako skutečné tabulky (bloková náhrada vyžaduje StateField). */
const tableField = StateField.define<DecorationSet>({
  create: buildTables,
  update(value, tr) {
    if (tr.docChanged || tr.selection || syntaxTree(tr.startState) !== syntaxTree(tr.state)) return buildTables(tr.state);
    return value;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/** Najde adresu odkazu na dané pozici (pro otevření klepnutím). */
export function linkAt(view: EditorView, pos: number): string | null {
  let node: SyntaxNode | null = syntaxTree(view.state).resolveInner(pos, 1);
  for (; node; node = node.parent) {
    if (node.name === 'URL' || node.name === 'Autolink') {
      return view.state.sliceDoc(node.from, node.to).replace(/^<|>$/g, '');
    }
    if (node.name === 'Link' || node.name === 'Image') {
      const url = node.getChild('URL');
      return url ? view.state.sliceDoc(url.from, url.to) : null;
    }
  }
  return null;
}

export function livePreview(): Extension {
  return [plugin, tableField];
}
