/** Model Markdown tabulky a operace nad ním (čisté funkce, bez editoru). */

export type Align = '' | 'left' | 'center' | 'right';

export interface Table {
  head: string[];
  align: Align[];
  rows: string[][];
}

export interface Cell {
  text: string;
  /** Pozice začátku obsahu buňky v řádku zdroje. */
  offset: number;
}

/** Rozdělí řádek tabulky na buňky; `\|` a svislítka uvnitř `kódu` buňky nedělí. */
export function splitRow(line: string): Cell[] {
  const cells: Cell[] = [];
  let start = 0;
  let inCode = false;
  const push = (end: number) => {
    const raw = line.slice(start, end);
    const lead = raw.length - raw.trimStart().length;
    cells.push({ text: raw.trim(), offset: start + lead });
  };
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '\\') i++;
    else if (ch === '`') inCode = !inCode;
    else if (ch === '|' && !inCode) {
      push(i);
      start = i + 1;
    }
  }
  push(line.length);
  // Okrajová svislítka netvoří buňky.
  if (cells.length && line.trimStart().startsWith('|')) cells.shift();
  if (cells.length && /\|\s*$/.test(line) && cells[cells.length - 1].text === '') cells.pop();
  return cells;
}

export function parseTable(source: string): Table {
  const lines = source.split('\n');
  const head = splitRow(lines[0] ?? '').map((c) => c.text);
  const align = splitRow(lines[1] ?? '').map((c): Align => {
    const left = c.text.startsWith(':');
    const right = c.text.endsWith(':');
    return left && right ? 'center' : right ? 'right' : left ? 'left' : '';
  });
  const fit = <T>(list: T[], fill: T) => Array.from({ length: head.length }, (_, i) => list[i] ?? fill);
  return {
    head,
    align: fit(align, '' as Align),
    rows: lines.slice(2).map((l) => fit(splitRow(l).map((c) => c.text), '')),
  };
}

/** Text zadaný do buňky → bezpečný zápis do zdroje (jeden řádek, svislítka uvozená). */
export function cellToSource(text: string): string {
  let out = '';
  let inCode = false;
  const s = text.replace(/\s*\n\s*/g, ' ').trim();
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\\' && i + 1 < s.length) {
      out += ch + s[++i];
      continue;
    }
    if (ch === '`') inCode = !inCode;
    out += ch === '|' && !inCode ? '\\|' : ch;
  }
  return out;
}

/** Zapíše tabulku zpět jako zarovnaný Markdown. */
export function serializeTable(t: Table): string {
  const width = t.head.map((h, c) => Math.max(3, h.length, ...t.rows.map((r) => (r[c] ?? '').length)));
  const pad = (s: string, c: number) => {
    const space = width[c] - s.length;
    if (t.align[c] === 'right') return ' '.repeat(space) + s;
    if (t.align[c] === 'center') return ' '.repeat(Math.floor(space / 2)) + s + ' '.repeat(Math.ceil(space / 2));
    return s + ' '.repeat(space);
  };
  const row = (cells: string[]) => `| ${t.head.map((_, c) => pad(cells[c] ?? '', c)).join(' | ')} |`;
  const rule = t.head.map((_, c) => {
    const a = t.align[c];
    const dashes = '-'.repeat(width[c] - (a === 'center' ? 2 : a ? 1 : 0));
    return a === 'center' ? `:${dashes}:` : a === 'right' ? `${dashes}:` : a === 'left' ? `:${dashes}` : dashes;
  });
  return [row(t.head), `| ${rule.join(' | ')} |`, ...t.rows.map(row)].join('\n');
}

const copy = (t: Table): Table => ({ head: [...t.head], align: [...t.align], rows: t.rows.map((r) => [...r]) });

/** Řádky se číslují jako v zobrazené tabulce: 0 = záhlaví, 1… = tělo. */
export function getCell(t: Table, r: number, c: number): string {
  return (r === 0 ? t.head[c] : t.rows[r - 1]?.[c]) ?? '';
}

export function setCell(t: Table, r: number, c: number, text: string): Table {
  const n = copy(t);
  if (r === 0) n.head[c] = text;
  else if (n.rows[r - 1]) n.rows[r - 1][c] = text;
  return n;
}

/** Vloží prázdný řádek těla tak, aby měl zobrazený index `r` (nejméně 1). */
export function insertRow(t: Table, r: number): Table {
  const n = copy(t);
  n.rows.splice(Math.max(0, r - 1), 0, t.head.map(() => ''));
  return n;
}

export function deleteRow(t: Table, r: number): Table {
  const n = copy(t);
  if (r >= 1) n.rows.splice(r - 1, 1);
  return n;
}

export function insertCol(t: Table, c: number): Table {
  const n = copy(t);
  n.head.splice(c, 0, '');
  n.align.splice(c, 0, '');
  n.rows.forEach((row) => row.splice(c, 0, ''));
  return n;
}

export function deleteCol(t: Table, c: number): Table {
  if (t.head.length <= 1) return t;
  const n = copy(t);
  n.head.splice(c, 1);
  n.align.splice(c, 1);
  n.rows.forEach((row) => row.splice(c, 1));
  return n;
}

export function setAlign(t: Table, c: number, a: Align): Table {
  const n = copy(t);
  n.align[c] = a;
  return n;
}
