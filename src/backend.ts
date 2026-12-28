import { basename, dirname, isInside, join } from './paths';

export interface Entry {
  name: string;
  path: string;
  isDir: boolean;
}
export interface FileData {
  content: string;
  mtime: number;
}
export interface Hit {
  path: string;
  line: number;
  text: string;
}
export interface SaveFilter {
  name: string;
  extensions: string[];
}

export interface Version {
  /** Čas uložení verze v ms. */
  id: number;
  size: number;
}

export interface AppUpdate {
  /** Technická verze (např. 0.3.0). */
  version: string;
  /** Stáhne a nainstaluje aktualizaci; `onProgress` dostává podíl 0–1. */
  install(onProgress: (part: number) => void): Promise<void>;
}

export interface Backend {
  isDesktop: boolean;
  pickFolder(start?: string | null): Promise<string | null>;
  pickFiles(start?: string | null): Promise<string[]>;
  pickImages(start?: string | null): Promise<string[]>;
  pickSave(defaultPath: string, filters: SaveFilter[]): Promise<string | null>;
  readDir(path: string): Promise<Entry[]>;
  readFile(path: string): Promise<FileData>;
  writeFile(path: string, content: string): Promise<number>;
  stat(path: string): Promise<number | null>;
  isDir(path: string): Promise<boolean>;
  createFile(path: string): Promise<void>;
  createDir(path: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  trash(path: string): Promise<void>;
  writeBase64(path: string, data: string, overwrite?: boolean): Promise<void>;
  copyFile(from: string, to: string): Promise<void>;
  /** Adresa, pod kterou okno aplikace zobrazí soubor z disku (obrázky). */
  fileUrl(path: string): string;
  reveal(path: string): Promise<void>;
  openUrl(url: string): Promise<void>;
  listFiles(root: string): Promise<string[]>;
  search(root: string, query: string): Promise<Hit[]>;
  takePending(): Promise<string[]>;
  homeDir(): Promise<string | null>;
  historyAdd(path: string, content: string): Promise<boolean>;
  historyList(path: string): Promise<Version[]>;
  historyGet(path: string, id: number): Promise<string>;
  historyMove(from: string, to: string): Promise<void>;
  /** Nová verze ke stažení, nebo null. Chyba připojení se vyhazuje. */
  checkUpdate(): Promise<AppUpdate | null>;
  restart(): Promise<void>;
  setMenu(labels: Record<string, string>): Promise<void>;
  setTitle(title: string): void;
  onMenu(cb: (id: string) => void): void;
  onOpenFiles(cb: () => void): void;
  onDrop(cb: (paths: string[]) => void): void;
  onCloseRequested(cb: () => Promise<boolean>): void;
  /** Hlásí přechod do režimu celé obrazovky a zpět. */
  onFullscreen(cb: (on: boolean) => void): void;
}

export const IMAGE_EXT = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif', 'bmp', 'heic', 'tiff'];

const inTauri = '__TAURI_INTERNALS__' in window;

async function tauriBackend(): Promise<Backend> {
  const { invoke, convertFileSrc } = await import('@tauri-apps/api/core');
  const { listen } = await import('@tauri-apps/api/event');
  const { getCurrentWindow } = await import('@tauri-apps/api/window');
  const { getCurrentWebview } = await import('@tauri-apps/api/webview');
  const dialog = await import('@tauri-apps/plugin-dialog');
  const win = getCurrentWindow();

  return {
    isDesktop: true,
    async pickFolder(start) {
      const r = await dialog.open({ directory: true, multiple: false, defaultPath: start ?? undefined });
      return typeof r === 'string' ? r : null;
    },
    async pickFiles(start) {
      const r = await dialog.open({
        multiple: true,
        defaultPath: start ?? undefined,
        filters: [
          { name: 'Markdown, text', extensions: ['md', 'markdown', 'mdown', 'mkd', 'txt', 'text', 'log'] },
          { name: '*', extensions: ['*'] },
        ],
      });
      if (!r) return [];
      return Array.isArray(r) ? r : [r];
    },
    async pickImages(start) {
      const r = await dialog.open({
        multiple: true,
        defaultPath: start ?? undefined,
        filters: [{ name: 'Images', extensions: IMAGE_EXT }],
      });
      if (!r) return [];
      return Array.isArray(r) ? r : [r];
    },
    async pickSave(defaultPath, filters) {
      return (await dialog.save({ defaultPath, filters })) ?? null;
    },
    readDir: (path) => invoke('read_dir', { path }),
    readFile: (path) => invoke('read_file', { path }),
    writeFile: (path, content) => invoke('write_file', { path, content }),
    stat: (path) => invoke('stat', { path }),
    isDir: (path) => invoke('is_dir', { path }),
    createFile: (path) => invoke('create_file', { path }),
    createDir: (path) => invoke('create_dir', { path }),
    rename: (from, to) => invoke('rename_path', { from, to }),
    trash: (path) => invoke('trash_path', { path }),
    writeBase64: (path, data, overwrite = false) => invoke('write_base64', { path, data, overwrite }),
    copyFile: (from, to) => invoke('copy_file', { from, to }),
    fileUrl: (path) => convertFileSrc(path),
    reveal: (path) => invoke('reveal', { path }),
    openUrl: (url) => invoke('open_url', { url }),
    listFiles: (root) => invoke('list_files', { root }),
    search: (root, query) => invoke('search', { root, query }),
    takePending: () => invoke('take_pending'),
    homeDir: () => invoke('home_dir'),
    historyAdd: (path, content) => invoke('history_add', { path, content }),
    historyList: (path) => invoke('history_list', { path }),
    historyGet: (path, id) => invoke('history_get', { path, id }),
    historyMove: (from, to) => invoke('history_move', { from, to }),
    async checkUpdate() {
      const { check } = await import('@tauri-apps/plugin-updater');
      const update = await check();
      if (!update) return null;
      return {
        version: update.version,
        async install(onProgress) {
          let total = 0;
          let done = 0;
          await update.downloadAndInstall((ev) => {
            if (ev.event === 'Started') total = ev.data.contentLength ?? 0;
            else if (ev.event === 'Progress') {
              done += ev.data.chunkLength;
              if (total) onProgress(Math.min(1, done / total));
            } else onProgress(1);
          });
        },
      };
    },
    restart: () => invoke('restart_app'),
    setMenu: (labels) => invoke('set_menu', { labels }),
    setTitle: (title) => void win.setTitle(title),
    onMenu: (cb) => void listen<string>('menu', (e) => cb(e.payload)),
    onOpenFiles: (cb) => void listen('open-files', () => cb()),
    onDrop: (cb) =>
      void getCurrentWebview().onDragDropEvent((e) => {
        if (e.payload.type === 'drop') cb(e.payload.paths);
      }),
    onFullscreen: (cb) => {
      const report = () => void win.isFullscreen().then(cb, () => {});
      report();
      void win.onResized(report);
    },
    onCloseRequested: (cb) =>
      void win.onCloseRequested(async (event) => {
        event.preventDefault();
        if (await cb()) await win.destroy();
      }),
  };
}

/**
 * Náhradní „disk“ v paměti prohlížeče. Slouží pro vývoj a vyzkoušení rozhraní
 * bez nativní aplikace (npm run dev); data se drží v localStorage.
 */
function memoryBackend(): Backend {
  const KEY = 'listek.memfs.v1';
  const ROOT = '/Poznámky';
  let files: Record<string, { content: string; mtime: number }> = {};
  let dirs: string[] = [];
  const history: Record<string, { id: number; content: string }[]> = {};

  const persist = () => localStorage.setItem(KEY, JSON.stringify({ files, dirs }));
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) ({ files, dirs } = JSON.parse(raw));
  } catch {
    /* začne se s ukázkovými daty */
  }
  if (!dirs.length) {
    const now = Date.now();
    dirs = [ROOT, `${ROOT}/Projekty`, `${ROOT}/Osobní`];
    files = {
      [`${ROOT}/Vítejte.md`]: { content: SAMPLE, mtime: now },
      [`${ROOT}/Nákup.txt`]: { content: 'mléko\nchleba\nkáva\nmáslo\n', mtime: now },
      [`${ROOT}/Projekty/Nápady.md`]: {
        content: '# Nápady\n\n- [ ] Vyzkoušet Lístek\n- [x] Založit složku na poznámky\n- [ ] Sepsat plán na leden\n',
        mtime: now,
      },
      [`${ROOT}/Projekty/Rozpočet.csv`]: {
        content: 'Položka;Částka;Poznámka\nNájem;12 000 Kč;měsíčně\nEnergie;3 500 Kč;"zálohy; plyn a elektřina"\nInternet;499 Kč;\n',
        mtime: now,
      },
      [`${ROOT}/Projekty/nastavení.json`]: { content: '{\n  "jazyk": "cs",\n  "velikost": 16,\n  "tmavý": false\n}\n', mtime: now },
      [`${ROOT}/Osobní/Deník.md`]: { content: '# Deník\n\n## Neděle\n\nDnes jsem si konečně udělal pořádek v poznámkách.\n', mtime: now },
    };
    persist();
  }

  const closeCbs: (() => Promise<boolean>)[] = [];
  window.addEventListener('beforeunload', () => closeCbs.forEach((cb) => void cb()));

  return {
    isDesktop: false,
    async pickFolder() {
      return ROOT;
    },
    async pickFiles() {
      return new Promise((resolve) => {
        const input = document.createElement('input');
        input.type = 'file';
        input.multiple = true;
        input.accept = '.md,.markdown,.txt,text/*';
        input.onchange = async () => {
          const out: string[] = [];
          for (const f of Array.from(input.files ?? [])) {
            const path = `${ROOT}/${f.name}`;
            files[path] = { content: await f.text(), mtime: Date.now() };
            out.push(path);
          }
          persist();
          resolve(out);
        };
        input.addEventListener('cancel', () => resolve([]));
        input.click();
      });
    },
    async pickImages() {
      return [];
    },
    async pickSave(defaultPath) {
      const name = window.prompt('Název souboru', basename(defaultPath));
      if (!name) return null;
      const dir = dirs.includes(dirname(defaultPath)) ? dirname(defaultPath) : ROOT;
      return join(dir, name);
    },
    async readDir(path) {
      const out: Entry[] = [];
      for (const d of dirs) if (d !== path && dirname(d) === path) out.push({ name: basename(d), path: d, isDir: true });
      for (const f of Object.keys(files)) if (dirname(f) === path) out.push({ name: basename(f), path: f, isDir: false });
      return out.sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name));
    },
    async readFile(path) {
      const f = files[path];
      if (!f) throw new Error('not-found');
      return { ...f };
    },
    async writeFile(path, content) {
      files[path] = { content, mtime: Date.now() };
      persist();
      return files[path].mtime;
    },
    async stat(path) {
      return files[path]?.mtime ?? (dirs.includes(path) ? 1 : null);
    },
    async isDir(path) {
      return dirs.includes(path);
    },
    async createFile(path) {
      if (files[path] || dirs.includes(path)) throw 'exists';
      files[path] = { content: '', mtime: Date.now() };
      persist();
    },
    async createDir(path) {
      if (files[path] || dirs.includes(path)) throw 'exists';
      dirs.push(path);
      persist();
    },
    async rename(from, to) {
      if (files[to] || dirs.includes(to)) throw 'exists';
      const move = (p: string) => to + p.slice(from.length);
      if (dirs.includes(from)) {
        dirs = dirs.map((d) => (isInside(d, from) ? move(d) : d));
        for (const f of Object.keys(files)) {
          if (isInside(f, from)) {
            files[move(f)] = files[f];
            delete files[f];
          }
        }
      } else {
        files[to] = files[from];
        delete files[from];
      }
      persist();
    },
    async trash(path) {
      dirs = dirs.filter((d) => !isInside(d, path));
      for (const f of Object.keys(files)) if (isInside(f, path)) delete files[f];
      persist();
    },
    async writeBase64(path, data, overwrite = false) {
      if (files[path] && !overwrite) throw 'exists';
      const type = /\.svg$/i.test(path) ? 'image/svg+xml' : 'image/' + (path.split('.').pop() ?? 'png');
      files[path] = { content: `data:${type};base64,${data}`, mtime: Date.now() };
      persist();
    },
    async copyFile(from, to) {
      if (files[to]) throw 'exists';
      files[to] = { ...files[from] };
      persist();
    },
    fileUrl: (path) => files[path]?.content ?? path,
    async reveal() {},
    async openUrl(url) {
      window.open(url, '_blank', 'noopener');
    },
    async listFiles(root) {
      return Object.keys(files).filter((f) => isInside(f, root));
    },
    async search(root, query) {
      const q = query.toLowerCase();
      const hits: Hit[] = [];
      for (const [path, f] of Object.entries(files)) {
        if (!isInside(path, root)) continue;
        f.content.split('\n').forEach((line, i) => {
          if (line.toLowerCase().includes(q)) hits.push({ path, line: i + 1, text: line.trim().slice(0, 220) });
        });
      }
      return hits;
    },
    async takePending() {
      return [];
    },
    async checkUpdate() {
      return null;
    },
    async homeDir() {
      return ROOT;
    },
    async historyAdd(path, content) {
      const list = (history[path] ??= []);
      if (list[0]?.content === content) return false;
      list.unshift({ id: Date.now(), content });
      list.length = Math.min(list.length, 60);
      return true;
    },
    async historyList(path) {
      return (history[path] ?? []).map((v) => ({ id: v.id, size: v.content.length }));
    },
    async historyGet(path, id) {
      const v = (history[path] ?? []).find((x) => x.id === id);
      if (!v) throw new Error('not-found');
      return v.content;
    },
    async historyMove(from, to) {
      if (history[from] && !history[to]) {
        history[to] = history[from];
        delete history[from];
      }
    },
    async restart() {
      location.reload();
    },
    async setMenu() {},
    setTitle(title) {
      document.title = title;
    },
    onMenu() {},
    onOpenFiles() {},
    onDrop() {},
    onCloseRequested(cb) {
      closeCbs.push(cb);
    },
    onFullscreen() {},
  };
}

const SAMPLE = `# Vítejte v Lístku

Lístek je jednoduchý editor pro **Markdown** a *prostý text*. Píšete rovnou hotový dokument: značky se schovají, jakmile z řádku odejdete.

## Co zkusit

- [x] Otevřít tuhle poznámku
- [ ] Přepnout režim zobrazení (Živě / Zdroj / Čtení)
- [ ] Založit novou poznámku
- [ ] Najít soubor přes rychlé hledání

## Formátování

Text může být **tučný**, *kurzívou*, ~~přeškrtnutý~~ nebo jako \`kód\`. Odkaz vypadá takto: [stránky Markdownu](https://commonmark.org).

> Citace se hodí na myšlenky, které stojí za zapamatování.

1. Číslované seznamy
2. se číslují samy
3. při stisku Enter

\`\`\`js
function ahoj(jmeno) {
  return \`Ahoj, \${jmeno}!\`;
}
\`\`\`

| Zkratka | Co dělá |
| ------- | ------- |
| Ctrl/⌘ B | tučně |
| Ctrl/⌘ I | kurzíva |
| Ctrl/⌘ K | odkaz |

---

Hodně štěstí při psaní.
`;

export let backend: Backend;

export async function initBackend(): Promise<void> {
  backend = inTauri ? await tauriBackend() : memoryBackend();
}

export function errText(e: unknown): string {
  if (typeof e === 'string') return e;
  if (e instanceof Error) return e.message;
  return String(e);
}
