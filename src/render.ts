import { LanguageDescription } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { classHighlighter, highlightCode } from '@lezer/highlight';
import DOMPurify from 'dompurify';
import MarkdownIt from 'markdown-it';
import taskLists from 'markdown-it-task-lists';

const mdi = new MarkdownIt({ html: true, linkify: true }).use(taskLists, { label: true });

/** Parser Markdownu sdílený s exportem do PDF. */
export const markdownParser = mdi;

export function renderMarkdown(src: string): string {
  return DOMPurify.sanitize(mdi.render(src), { ADD_ATTR: ['target'] });
}

/** Vykreslí Markdown uvnitř jednoho řádku (tučné, odkazy, kód…), např. pro buňku tabulky. */
export function renderInline(src: string): string {
  return DOMPurify.sanitize(mdi.renderInline(src));
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

export function renderPlain(src: string): string {
  return `<pre class="plain">${escapeHtml(src)}</pre>`;
}

/**
 * Obarví bloky kódu ve vykresleném dokumentu (režim Čtení, tisk, export).
 * Jazyk se bere z označení bloku (```js) a jeho podpora se načítá, až je potřeba.
 */
export async function highlightCodeBlocks(root: HTMLElement): Promise<void> {
  const blocks = Array.from(root.querySelectorAll('pre > code[class*="language-"]')) as HTMLElement[];
  await Promise.all(
    blocks.map(async (code) => {
      const name = /language-([^\s]+)/.exec(code.className)?.[1];
      const desc = name ? LanguageDescription.matchLanguageName(languages, name, true) : null;
      if (!desc) return;
      try {
        const support = await desc.load();
        const text = code.textContent ?? '';
        const out = document.createDocumentFragment();
        highlightCode(
          text,
          support.language.parser.parse(text),
          classHighlighter,
          (piece, classes) => {
            if (!classes) return void out.append(piece);
            const span = document.createElement('span');
            span.className = classes;
            span.textContent = piece;
            out.append(span);
          },
          () => out.append('\n'),
        );
        code.replaceChildren(out);
      } catch {
        /* neznámý jazyk zůstane neobarvený */
      }
    }),
  );
}

/** Rozloží CSV na řádky a buňky; rozumí uvozovkám i zdvojeným uvozovkám uvnitř nich. */
export function parseCsv(text: string, delimiter?: string): string[][] {
  const src = text.replace(/\r\n?/g, '\n');
  let sep = delimiter;
  if (!sep) {
    const first = src.split('\n', 1)[0] ?? '';
    const count = (ch: string) => first.split(ch).length - 1;
    sep = [';', '\t', ','].reduce((best, ch) => (count(ch) > count(best) ? ch : best), ',');
  }
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === sep) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

const CSV_MAX_ROWS = 3000;

export function renderCsv(text: string, delimiter: string | undefined, moreLabel: string): string {
  const rows = parseCsv(text, delimiter);
  if (!rows.length) return '';
  const cols = Math.max(...rows.slice(0, CSV_MAX_ROWS + 1).map((r) => r.length));
  const line = (r: string[], tag: string) =>
    `<tr>${Array.from({ length: cols }, (_, i) => {
      const v = r[i] ?? '';
      const num = tag === 'td' && /^-?[\d\s.,]+(\s?(%|Kč|€|\$))?$/.test(v.trim()) && /\d/.test(v);
      return `<${tag}${num ? ' class="num"' : ''}>${escapeHtml(v)}</${tag}>`;
    }).join('')}</tr>`;
  const body = rows.slice(1, CSV_MAX_ROWS + 1);
  const more = rows.length - 1 - body.length;
  return (
    `<table class="csv"><thead>${line(rows[0], 'th')}</thead><tbody>${body.map((r) => line(r, 'td')).join('')}</tbody></table>` +
    (more > 0 ? `<p class="csv-more">${escapeHtml(moreLabel.replace('{n}', String(more)))}</p>` : '')
  );
}

const EXPORT_CSS = `
:root{color-scheme:light dark}
body{font:17px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;max-width:760px;margin:48px auto;padding:0 24px;color:#22201d;background:#fff}
h1,h2,h3,h4{line-height:1.25;margin:1.6em 0 .5em}h1{font-size:2em}h2{font-size:1.5em}h3{font-size:1.2em}
a{color:#b4511a}code,pre{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.9em}
code{background:rgba(127,127,127,.15);padding:.1em .35em;border-radius:4px}
pre{background:rgba(127,127,127,.12);padding:14px 16px;border-radius:8px;overflow:auto}pre code{background:none;padding:0}
pre.plain{background:none;padding:0;white-space:pre-wrap;font-size:1em}
blockquote{margin:1em 0;padding:.1em 1em;border-left:3px solid #d9a27c;color:#6b645c}
table{border-collapse:collapse}th,td{border:1px solid rgba(127,127,127,.35);padding:6px 12px;text-align:left}
hr{border:0;border-top:1px solid rgba(127,127,127,.35);margin:2em 0}img{max-width:100%}
ul.contains-task-list{list-style:none;padding-left:.4em}
.tok-keyword,.tok-modifier,.tok-operatorKeyword{color:#a4372f}.tok-string,.tok-string2{color:#2f7a4d}.tok-number,.tok-bool,.tok-atom{color:#9a5b00}
.tok-comment{color:#9a9285;font-style:italic}.tok-typeName,.tok-className,.tok-namespace{color:#2b6c99}.tok-propertyName,.tok-macroName{color:#6b3fa0}
td.num{text-align:right;font-variant-numeric:tabular-nums}
@media (prefers-color-scheme:dark){body{background:#1c1b1a;color:#e8e4de}a{color:#f0935a}blockquote{color:#a39c92}}
`;

export function exportHtml(title: string, bodyHtml: string, lang: string): string {
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${EXPORT_CSS}</style>
</head>
<body>
${bodyHtml}
</body>
</html>
`;
}
