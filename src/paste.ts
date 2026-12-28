import * as gfmPlugin from '@joplin/turndown-plugin-gfm';
import TurndownService from 'turndown';

/**
 * Převod formátovaného obsahu schránky na Markdown.
 * Text zkopírovaný z webu, Poznámek, Wordu nebo tabulkového editoru si tak
 * zachová nadpisy, seznamy, odkazy a hlavně tabulky.
 */

const gfm = (gfmPlugin as any).gfm ?? (gfmPlugin as any).default?.gfm;

const turndown = new TurndownService({
  headingStyle: 'atx',
  hr: '---',
  bulletListMarker: '-',
  codeBlockStyle: 'fenced',
  emDelimiter: '*',
  strongDelimiter: '**',
  linkStyle: 'inlined',
});
if (gfm) turndown.use(gfm);

// Prvky, podle kterých se pozná, že schránka nese skutečné formátování.
// Samotné <div>/<span> (např. obarvený kód z editoru) se nepřevádí.
const STRUCTURE = 'table, h1, h2, h3, h4, h5, h6, ul, ol, blockquote, pre, a[href], strong, b, em, i, del, s, strike, img';

function unwrap(el: Element): void {
  el.replaceWith(...Array.from(el.childNodes));
}

function clean(body: HTMLElement): void {
  body.querySelectorAll('style, script, meta, link, title, head, colgroup, o\\:p').forEach((el) => el.remove());
  // Google Dokumenty balí celý obsah do <b style="font-weight:normal">.
  body.querySelectorAll('b, strong').forEach((el) => {
    const weight = (el as HTMLElement).style.fontWeight;
    if (weight === 'normal' || weight === '400') unwrap(el);
  });
  // Tučné nebo kurzivní prvky kolem celých bloků by rozbily výsledný Markdown.
  body.querySelectorAll('b, strong, i, em').forEach((el) => {
    if (el.querySelector('table, p, div, ul, ol, h1, h2, h3, h4, h5, h6')) unwrap(el);
  });
  // Tabulka bez záhlaví (Poznámky, Numbers, Excel): první řádek se stane záhlavím.
  body.querySelectorAll('table').forEach((table) => {
    if (table.querySelector('th')) return;
    const first = table.querySelector('tr');
    if (!first) return;
    first.querySelectorAll(':scope > td').forEach((td) => {
      const th = table.ownerDocument.createElement('th');
      th.append(...Array.from(td.childNodes));
      td.replaceWith(th);
    });
  });
  // Odstavce uvnitř buněk tabulky (Word, Poznámky) se převedou na prostý text buňky.
  body.querySelectorAll('td p, th p, td div, th div').forEach((el) => {
    if (el.nextElementSibling) el.append(' ');
    unwrap(el);
  });
}

export function htmlToMarkdown(html: string): string | null {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const body = doc.body;
  if (!body || !body.querySelector(STRUCTURE)) return null;
  clean(body);
  if (!body.querySelector(STRUCTURE)) return null;
  let out: string;
  try {
    out = turndown.turndown(body);
  } catch {
    return null;
  }
  out = out
    .replace(/\u00a0/g, ' ')
    // Turndown odsazuje text položek seznamu třemi mezerami; stačí jedna.
    .replace(/^(\s*)([-*+]|\d+\.) {2,}/gm, '$1$2 ')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return out || null;
}

/** Text oddělený tabulátory (kopie z tabulkového editoru bez formátování) → tabulka. */
export function tsvToMarkdown(text: string): string | null {
  const lines = text.replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n');
  if (lines.length < 2) return null;
  const rows = lines.map((l) => l.split('\t'));
  const cols = rows[0].length;
  if (cols < 2 || rows.some((r) => r.length !== cols) || rows.some((r) => r[0].trim() === '')) return null;
  const cell = (s: string) => s.trim().replace(/\|/g, '\\|') || ' ';
  const row = (r: string[]) => `| ${r.map(cell).join(' | ')} |`;
  return [row(rows[0]), `| ${rows[0].map(() => '---').join(' | ')} |`, ...rows.slice(1).map(row)].join('\n');
}
