import pdfMake from 'pdfmake/build/pdfmake';
import pdfFonts from 'pdfmake/build/vfs_fonts';
import { markdownParser, parseCsv } from './render';

/**
 * Export do PDF: Markdown se převede na popis dokumentu pro pdfmake.
 * Text v PDF zůstává textem (dá se označit a hledat), písmo Roboto umí češtinu.
 * Modul se načítá až při prvním exportu.
 */

(pdfMake as any).addVirtualFileSystem?.(pdfFonts);
if (!(pdfMake as any).addVirtualFileSystem) (pdfMake as any).vfs = (pdfFonts as any).pdfMake?.vfs ?? pdfFonts;

type Node = Record<string, any>;
type Token = ReturnType<typeof markdownParser.parse>[number];

const attr = (tok: Token, name: string): string => String(tok.attrGet(name) ?? '');
export interface PdfImage {
  data: string;
  width: number;
  height: number;
}

const PAGE_WIDTH = 595.28 - 2 * 56;
const LINK = '#b04a12';
const MUTED = '#6f685e';
const RULE = '#d6cec1';
const SHADE = '#f3efe8';

interface Style {
  bold?: boolean;
  italics?: boolean;
  strike?: boolean;
  link?: string;
}

function imgTag(html: string): { src: string; width: number | null } | null {
  const m = /<img\b[^>]*>/i.exec(html);
  if (!m) return null;
  const src = /\bsrc\s*=\s*"([^"]*)"/i.exec(m[0])?.[1];
  const width = parseInt(/\bwidth\s*=\s*"?(\d+)/i.exec(m[0])?.[1] ?? '', 10);
  return src ? { src, width: Number.isFinite(width) ? width : null } : null;
}

/** Adresy všech obrázků v dokumentu (aby je šlo předem načíst). */
export function imageSources(markdown: string): string[] {
  const out = new Set<string>();
  const walk = (tokens: Token[]) => {
    for (const tok of tokens) {
      if (tok.type === 'image') out.add(attr(tok, 'src'));
      else if (tok.type === 'html_inline' || tok.type === 'html_block') {
        const tag = imgTag(tok.content);
        if (tag) out.add(tag.src);
      }
      if (tok.children) walk(tok.children);
    }
  };
  walk(markdownParser.parse(markdown, {}));
  out.delete('');
  return [...out];
}

function build(markdown: string, images: Map<string, PdfImage>): Node[] {
  const tokens = markdownParser.parse(markdown, {});
  let i = 0;

  const picture = (src: string, width: number | null): Node | null => {
    const img = images.get(src);
    if (!img) return null;
    const natural = (width ?? img.width) * 0.75;
    return { image: img.data, width: Math.min(PAGE_WIDTH, natural), margin: [0, 4, 0, 10] };
  };

  /** Řádkový obsah → pole úseků textu. Obrázky uvnitř textu se vracejí zvlášť jako bloky. */
  const inline = (children: Token[] | null, base: Style = {}): { text: Node[]; blocks: Node[] } => {
    const text: Node[] = [];
    const blocks: Node[] = [];
    const stack: Style[] = [base];
    const cur = () => stack[stack.length - 1];
    const piece = (s: string, extra: Node = {}) => {
      if (!s) return;
      const st = cur();
      const node: Node = { text: s, ...extra };
      if (st.bold) node.bold = true;
      if (st.italics) node.italics = true;
      if (st.strike) node.decoration = 'lineThrough';
      if (st.link) {
        node.link = st.link;
        node.color = LINK;
      }
      text.push(node);
    };
    for (const tok of children ?? []) {
      switch (tok.type) {
        case 'text':
          piece(tok.content);
          break;
        case 'softbreak':
          piece(' ');
          break;
        case 'hardbreak':
          piece('\n');
          break;
        case 'code_inline':
          piece(tok.content, { background: SHADE, fontSize: 10 });
          break;
        case 'strong_open':
          stack.push({ ...cur(), bold: true });
          break;
        case 'em_open':
          stack.push({ ...cur(), italics: true });
          break;
        case 's_open':
          stack.push({ ...cur(), strike: true });
          break;
        case 'link_open': {
          const href = attr(tok, 'href');
          stack.push({ ...cur(), link: /^(https?:|mailto:)/i.test(href) ? href : undefined });
          break;
        }
        case 'strong_close':
        case 'em_close':
        case 's_close':
        case 'link_close':
          if (stack.length > 1) stack.pop();
          break;
        case 'image': {
          const node = picture(attr(tok, 'src'), null);
          if (node) blocks.push(node);
          else piece(tok.content ? `[${tok.content}]` : '');
          break;
        }
        case 'html_inline': {
          if (/task-list-item-checkbox/.test(tok.content)) piece(/checked/.test(tok.content) ? '[x] ' : '[  ] ');
          else if (/^<br\s*\/?>/i.test(tok.content)) piece('\n');
          else {
            const tag = imgTag(tok.content);
            const node = tag && picture(tag.src, tag.width);
            if (node) blocks.push(node);
          }
          break;
        }
      }
    }
    return { text, blocks };
  };

  const paragraph = (tok: Token, style: Node = {}): Node[] => {
    const { text, blocks } = inline(tok.children);
    const out: Node[] = [];
    if (text.some((t) => String(t.text).trim())) out.push({ text, ...style });
    return [...out, ...blocks];
  };

  /** Zpracuje bloky až po zavírací značku `until` (ta se spotřebuje). */
  const blocks = (until?: string): Node[] => {
    const out: Node[] = [];
    while (i < tokens.length) {
      const tok = tokens[i++];
      if (tok.type === until) break;
      switch (tok.type) {
        case 'heading_open': {
          const level = Number(tok.tag.slice(1));
          const { text } = inline(tokens[i++].children, { bold: true });
          i++;
          out.push({ text, style: 'h' + Math.min(level, 4), headlineLevel: level });
          break;
        }
        case 'paragraph_open': {
          const tight = tok.hidden;
          out.push(...paragraph(tokens[i++], { margin: [0, 0, 0, tight ? 2 : 8] }));
          i++;
          break;
        }
        case 'bullet_list_open':
        case 'ordered_list_open': {
          const ordered = tok.type === 'ordered_list_open';
          const items: Node[] = [];
          const close = ordered ? 'ordered_list_close' : 'bullet_list_close';
          while (i < tokens.length && tokens[i].type !== close) {
            if (tokens[i].type === 'list_item_open') {
              const task = /task-list-item/.test(attr(tokens[i], 'class'));
              i++;
              const inner = blocks('list_item_close');
              items.push(task ? { stack: inner, listType: 'none' } : { stack: inner });
            } else i++;
          }
          i++;
          const start = Number(attr(tok, 'start') || 1);
          out.push(ordered ? { ol: items, start, margin: [0, 0, 0, 8] } : { ul: items, margin: [0, 0, 0, 8] });
          break;
        }
        case 'blockquote_open': {
          const inner = blocks('blockquote_close');
          out.push({
            table: { widths: ['*'], body: [[{ stack: inner, color: MUTED, margin: [8, 2, 0, 0] }]] },
            layout: {
              hLineWidth: () => 0,
              vLineWidth: (n: number) => (n === 0 ? 2.5 : 0),
              vLineColor: () => '#d9a27c',
              paddingTop: () => 2,
              paddingBottom: () => 0,
            },
            margin: [0, 0, 0, 8],
          });
          break;
        }
        case 'fence':
        case 'code_block':
          out.push({
            table: {
              widths: ['*'],
              body: [[{ text: tok.content.replace(/\n$/, ''), fontSize: 9.5, preserveLeadingSpaces: true, fillColor: SHADE, margin: [6, 5, 6, 5] }]],
            },
            layout: 'noBorders',
            margin: [0, 2, 0, 10],
          });
          break;
        case 'hr':
          out.push({ canvas: [{ type: 'line', x1: 0, y1: 0, x2: PAGE_WIDTH, y2: 0, lineWidth: 0.8, lineColor: RULE }], margin: [0, 8, 0, 14] });
          break;
        case 'table_open': {
          const body: Node[][] = [];
          let row: Node[] = [];
          let head = 0;
          let inHead = false;
          while (i < tokens.length && tokens[i].type !== 'table_close') {
            const t = tokens[i++];
            if (t.type === 'thead_open') inHead = true;
            else if (t.type === 'thead_close') inHead = false;
            else if (t.type === 'tr_open') row = [];
            else if (t.type === 'tr_close') {
              body.push(row);
              if (inHead) head++;
            } else if (t.type === 'th_open' || t.type === 'td_open') {
              const align = /text-align:\s*(\w+)/.exec(attr(t, 'style'))?.[1];
              const { text } = inline(tokens[i++].children, t.type === 'th_open' ? { bold: true } : {});
              i++;
              const cell: Node = { text: text.length ? text : ' ' };
              if (align) cell.alignment = align;
              if (t.type === 'th_open') cell.fillColor = '#f6f3ee';
              row.push(cell);
            }
          }
          i++;
          const cols = Math.max(1, ...body.map((r) => r.length));
          for (const r of body) while (r.length < cols) r.push({ text: ' ' });
          out.push(tableNode(body, head));
          break;
        }
        case 'html_block': {
          const tag = imgTag(tok.content);
          const node = tag && picture(tag.src, tag.width);
          if (node) out.push(node);
          break;
        }
      }
    }
    return out;
  };

  return blocks();
}

function tableNode(body: Node[][], headerRows: number): Node {
  const cols = body[0]?.length ?? 1;
  return {
    table: { headerRows, widths: Array(cols).fill('auto'), body },
    layout: {
      hLineWidth: () => 0.6,
      vLineWidth: () => 0.6,
      hLineColor: () => RULE,
      vLineColor: () => RULE,
      paddingLeft: () => 7,
      paddingRight: () => 7,
      paddingTop: () => 4,
      paddingBottom: () => 4,
    },
    margin: [0, 2, 0, 10],
  };
}

export type PdfSource =
  | { type: 'md'; text: string; images: Map<string, PdfImage> }
  | { type: 'csv'; text: string; delimiter?: string }
  | { type: 'txt'; text: string };

/** Vrátí hotové PDF jako base64. */
export async function makePdf(title: string, source: PdfSource): Promise<string> {
  let content: Node[];
  if (source.type === 'md') content = build(source.text, source.images);
  else if (source.type === 'csv') {
    const rows = parseCsv(source.text, source.delimiter);
    const cols = Math.max(1, ...rows.map((r) => r.length));
    content = [
      tableNode(
        rows.map((r, n) => Array.from({ length: cols }, (_, c) => ({ text: r[c] || ' ', bold: n === 0, fillColor: n === 0 ? '#f6f3ee' : undefined }))),
        1,
      ),
    ];
  } else content = [{ text: source.text, preserveLeadingSpaces: true }];

  const definition: Node = {
    info: { title },
    pageSize: 'A4',
    pageMargins: [56, 56, 56, 60],
    content,
    defaultStyle: { font: 'Roboto', fontSize: 11, lineHeight: 1.35, color: '#24211d' },
    styles: {
      h1: { fontSize: 22, margin: [0, 10, 0, 8], color: '#15130f' },
      h2: { fontSize: 16.5, margin: [0, 12, 0, 6], color: '#15130f' },
      h3: { fontSize: 13.5, margin: [0, 10, 0, 5], color: '#15130f' },
      h4: { fontSize: 11.5, margin: [0, 8, 0, 4], color: '#15130f' },
    },
    footer: (page: number, pages: number) =>
      pages > 1 ? { text: `${page} / ${pages}`, alignment: 'center', fontSize: 9, color: '#a29a8d', margin: [0, 22, 0, 0] } : null,
  };
  const doc = (pdfMake as any).createPdf(definition);
  // pdfmake 0.3 vrací Promise, starší verze volají zpětnou funkci.
  return await new Promise<string>((resolve, reject) => {
    try {
      const r = doc.getBase64((data: string) => resolve(data));
      if (r && typeof r.then === 'function') r.then(resolve, reject);
    } catch (e) {
      reject(e);
    }
  });
}
