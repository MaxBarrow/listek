export type Kind = 'md' | 'txt';

const MD_EXT = ['md', 'markdown', 'mdown', 'mkd'];

function lastSep(p: string): number {
  return Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
}

function trimEnd(p: string): string {
  return p.length > 1 ? p.replace(/[\\/]+$/, '') : p;
}

export function sepOf(p: string): string {
  return p.includes('\\') && !p.includes('/') ? '\\' : '/';
}

export function basename(p: string): string {
  const s = trimEnd(p);
  const i = lastSep(s);
  return i < 0 ? s : s.slice(i + 1) || s;
}

export function dirname(p: string): string {
  const s = trimEnd(p);
  const i = lastSep(s);
  if (i < 0) return s;
  if (i === 0) return s[0];
  const d = s.slice(0, i);
  return /^[A-Za-z]:$/.test(d) ? d + '\\' : d;
}

export function join(dir: string, name: string): string {
  const sep = sepOf(dir);
  return dir.replace(/[\\/]+$/, '') + sep + name;
}

export function extname(p: string): string {
  const b = basename(p);
  const i = b.lastIndexOf('.');
  return i > 0 ? b.slice(i + 1).toLowerCase() : '';
}

export function stem(p: string): string {
  const b = basename(p);
  const i = b.lastIndexOf('.');
  return i > 0 ? b.slice(0, i) : b;
}

export function kindOf(p: string): Kind {
  return MD_EXT.includes(extname(p)) ? 'md' : 'txt';
}

export function isInside(path: string, dir: string): boolean {
  if (path === dir) return true;
  const d = dir.replace(/[\\/]+$/, '');
  return path.startsWith(d + '/') || path.startsWith(d + '\\');
}

/** Rozloží cestu na klikací části: [{name, path}] od kořene. */
export function segments(p: string): { name: string; path: string }[] {
  const out: { name: string; path: string }[] = [];
  let cur = trimEnd(p);
  for (let guard = 0; guard < 64; guard++) {
    out.unshift({ name: basename(cur) || cur, path: cur });
    const up = dirname(cur);
    if (up === cur) break;
    cur = up;
  }
  return out;
}

/** Z první řádky textu udělá rozumný návrh názvu souboru. */
export function suggestName(text: string, fallback: string): string {
  const line = text.split('\n').find((l) => l.trim().length > 0) ?? '';
  const clean = line
    .replace(/^\s*(#+|>+|[-*+]|\d+[.)])\s+/, '')
    .replace(/^\[[ xX]\]\s+/, '')
    .replace(/[*_`~\[\]]/g, '')
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60)
    .trim();
  return clean || fallback;
}

export function isAbsolute(p: string): boolean {
  return p.startsWith('/') || p.startsWith('\\') || /^[A-Za-z]:[\\/]/.test(p);
}

/** Cesta `rel` (i s `..`) vztažená ke složce `baseDir`; absolutní cesta zůstává. */
export function resolvePath(baseDir: string, rel: string): string {
  if (isAbsolute(rel)) return rel;
  let dir = baseDir;
  for (const part of rel.split(/[\\/]/)) {
    if (part === '..') dir = dirname(dir);
    else if (part && part !== '.') dir = join(dir, part);
  }
  return dir;
}
