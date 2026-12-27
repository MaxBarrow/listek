import { settings } from './store';

type Dict = Record<string, string>;

// Každý soubor v ./locales je jeden jazyk. Přidání jazyka = přidání souboru
// (např. de.json s klíčem "_name": "Deutsch"); nic dalšího není potřeba měnit.
const modules = import.meta.glob('./locales/*.json', { eager: true }) as Record<string, { default: Dict }>;

const dicts: Record<string, Dict> = {};
for (const [file, mod] of Object.entries(modules)) {
  const code = file.replace(/^.*\/([^/]+)\.json$/, '$1');
  dicts[code] = mod.default;
}

const FALLBACK = 'en';
let current = FALLBACK;

export function languages(): { code: string; name: string }[] {
  return Object.entries(dicts)
    .map(([code, d]) => ({ code, name: d._name ?? code }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function resolveLang(): string {
  if (settings.lang !== 'auto' && dicts[settings.lang]) return settings.lang;
  for (const l of navigator.languages ?? [navigator.language]) {
    const code = l.toLowerCase().split('-')[0];
    if (dicts[code]) return code;
  }
  return FALLBACK;
}

export function applyLang(): void {
  current = resolveLang();
  document.documentElement.lang = current;
}

export function lang(): string {
  return current;
}

export function has(key: string): boolean {
  return key in (dicts[current] ?? {}) || key in dicts[FALLBACK];
}

export function t(key: string, vars?: Record<string, string | number>): string {
  let s = dicts[current]?.[key] ?? dicts[FALLBACK]?.[key] ?? key;
  if (vars) for (const [k, v] of Object.entries(vars)) s = s.split(`{${k}}`).join(String(v));
  return s;
}

/** Překlady vestavěných textů editoru (panel hledání apod.). */
export function cmPhrases(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(dicts[current] ?? {})) {
    if (k.startsWith('cm.')) out[k.slice(3)] = v;
  }
  return out;
}

applyLang();
