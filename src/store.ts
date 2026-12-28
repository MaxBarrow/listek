import type { Kind } from './paths';

export type Mode = 'live' | 'source' | 'read';
export type Theme = 'auto' | 'light' | 'dark';

export interface SessionTab {
  path?: string;
  name?: string;
  kind?: Kind;
  text?: string;
  /** Rychlá poznámka: uloží se sama do výchozí složky. */
  quick?: boolean;
}

export interface Favorite {
  path: string;
  dir: boolean;
}

export interface Settings {
  lang: string;
  theme: Theme;
  fontSize: number;
  lineWidth: number;
  font: 'sans' | 'serif' | 'mono';
  autosave: boolean;
  spellcheck: boolean;
  toolbar: boolean;
  autoUpdate: boolean;
  /** Soubory CSV se zobrazují jako tabulka. */
  csvTable: boolean;
  defaultKind: Kind;
  mode: Mode;
  sidebar: boolean;
  sidebarWidth: number;
  sidePanel: 'files' | 'outline' | 'search';
  root: string | null;
  /** Složka, kam se bez ptaní ukládají nové poznámky. */
  notesDir: string | null;
  expanded: string[];
  recentFiles: string[];
  recentFolders: string[];
  /** Připnuté složky a soubory v postranním panelu. */
  favorites: Favorite[];
  favoritesOpen: boolean;
  lastDir: string | null;
  session: { tabs: SessionTab[]; active: number };
}

const KEY = 'listek.settings.v1';

const defaults: Settings = {
  lang: 'auto',
  theme: 'auto',
  fontSize: 16,
  lineWidth: 760,
  font: 'sans',
  autosave: true,
  spellcheck: false,
  toolbar: true,
  autoUpdate: true,
  csvTable: true,
  defaultKind: 'md',
  mode: 'live',
  sidebar: true,
  sidebarWidth: 264,
  sidePanel: 'files',
  root: null,
  notesDir: null,
  expanded: [],
  recentFiles: [],
  recentFolders: [],
  favorites: [],
  favoritesOpen: true,
  lastDir: null,
  session: { tabs: [], active: 0 },
};

function load(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { ...defaults, ...JSON.parse(raw) };
  } catch {
    /* poškozené nastavení se nahradí výchozím */
  }
  return structuredClone(defaults);
}

export const settings: Settings = load();

let saveTimer = 0;
export function saveSettings(immediate = false): void {
  const write = () => {
    try {
      localStorage.setItem(KEY, JSON.stringify(settings));
    } catch {
      /* plné úložiště nesmí shodit aplikaci */
    }
  };
  clearTimeout(saveTimer);
  if (immediate) write();
  else saveTimer = window.setTimeout(write, 200);
}

type Fn = (...args: any[]) => void;
const subs = new Map<string, Set<Fn>>();

/**
 * Události: docs (seznam karet / stav uložení), active (jiný dokument),
 * change (obsah aktivního dokumentu), cursor, root, tree, settings, lang, mode.
 */
export function on(ev: string, fn: Fn): void {
  if (!subs.has(ev)) subs.set(ev, new Set());
  subs.get(ev)!.add(fn);
}

export function emit(ev: string, ...args: any[]): void {
  subs.get(ev)?.forEach((fn) => fn(...args));
}

export function pushRecent(list: string[], item: string, max = 12): void {
  const i = list.indexOf(item);
  if (i >= 0) list.splice(i, 1);
  list.unshift(item);
  list.length = Math.min(list.length, max);
}

export const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const modKey = isMac ? '⌘' : 'Ctrl';

/** Zobrazitelná podoba zkratky, např. "mod+shift+s" → "⇧⌘S" nebo "Ctrl+Shift+S". */
export function keyLabel(combo: string): string {
  const parts = combo.split('+');
  const key = parts.pop()!;
  const k = key.length === 1 ? key.toUpperCase() : key[0].toUpperCase() + key.slice(1);
  if (isMac) {
    const sym: Record<string, string> = { mod: '⌘', shift: '⇧', alt: '⌥', ctrl: '⌃' };
    const order = ['ctrl', 'alt', 'shift', 'mod'];
    return order.filter((m) => parts.includes(m)).map((m) => sym[m]).join('') + k;
  }
  const names: Record<string, string> = { mod: 'Ctrl', shift: 'Shift', alt: 'Alt', ctrl: 'Ctrl' };
  return [...parts.map((m) => names[m]), k].join('+');
}

declare const __APP_VERSION__: string;

/** Verze pro zobrazení: technické 0.2.0 se ukazuje jako „0.02“. */
export function displayVersion(semver: string): string {
  const [major, minor] = semver.replace(/^v/, '').split('.').map(Number);
  return `${major}.${String(minor || 0).padStart(2, '0')}`;
}

export const appVersion = displayVersion(__APP_VERSION__);
