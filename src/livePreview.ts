import { syntaxTree } from '@codemirror/language';
import { type Extension, type Range } from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate, WidgetType } from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';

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
            eachLine(ref.from, ref.to, (pos, i) => addLine(pos, i === 0 ? 'cm-lp-table cm-lp-table-head' : 'cm-lp-table'));
            return;
          }

          case 'HorizontalRule': {
            if (!lineActive(ref.from) && ref.to > ref.from) out.push(hr.range(ref.from, ref.to));
            return;
          }
        }
      },
    });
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
  return [plugin];
}
