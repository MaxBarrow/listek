import * as app from '../app';
import { backend, type Entry, type Hit } from '../backend';
import { $, debounce, h, icon } from '../dom';
import { gotoLine } from '../editor';
import { t } from '../i18n';
import { basename, dirname, isInside, kindOf, segments } from '../paths';
import { emit, on, saveSettings, settings } from '../store';
import { type MenuItem, popupMenu } from './dialogs';

const children = new Map<string, Entry[]>();
let editing: { dir: string; type: 'file' | 'folder' } | { rename: string } | null = null;
let searchQuery = '';
let searchHits: Hit[] | null = null;
let searchBusy = false;

const TEXT_EXT = /\.(md|markdown|mdown|mkd|txt|text|log|csv|tsv|json|ya?ml|toml|ini|conf|xml|html?|css|js|ts|py|rs|sh|tex|org)$/i;

async function loadDir(path: string): Promise<void> {
  try {
    children.set(path, await backend.readDir(path));
  } catch {
    children.delete(path);
  }
}

/** Znovu načte hlavní složku a všechny rozbalené podsložky. */
async function refreshTree(): Promise<void> {
  const root = settings.root;
  if (!root) {
    children.clear();
    render();
    return;
  }
  const wanted = [root, ...settings.expanded.filter((p) => isInside(p, root))];
  await Promise.all(wanted.map(loadDir));
  for (const key of [...children.keys()]) if (!wanted.includes(key)) children.delete(key);
  render();
}

function toggleDir(path: string): void {
  const i = settings.expanded.indexOf(path);
  if (i >= 0) {
    settings.expanded.splice(i, 1);
    saveSettings();
    render();
  } else {
    settings.expanded.push(path);
    saveSettings();
    void loadDir(path).then(render);
  }
}

function startCreate(dir: string, type: 'file' | 'folder'): void {
  if (dir !== settings.root && !settings.expanded.includes(dir)) settings.expanded.push(dir);
  editing = { dir, type };
  void loadDir(dir).then(render);
}

/** Řádek s textovým polem pro nový název (nový soubor, složka, přejmenování). */
function nameInput(value: string, placeholder: string, depth: number, commit: (name: string) => Promise<unknown>): HTMLElement {
  let done = false;
  const finish = async (ok: boolean) => {
    if (done) return;
    done = true;
    const name = input.value.trim();
    editing = null;
    if (ok && name) await commit(name);
    render();
  };
  const input = h('input.tree-input', {
    type: 'text',
    value,
    placeholder,
    spellcheck: false,
    onkeydown: (e: KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === 'Enter') void finish(true);
      else if (e.key === 'Escape') void finish(false);
    },
    onblur: () => void finish(true),
  }) as HTMLInputElement;
  setTimeout(() => {
    input.focus();
    const dot = value.lastIndexOf('.');
    input.setSelectionRange(0, dot > 0 ? dot : value.length);
  });
  return h('div.tree-row.editing', { style: `--depth:${depth}` }, h('span.tree-chevron'), input);
}

function entryMenu(entry: Entry, e: MouseEvent): void {
  e.preventDefault();
  const dir = entry.isDir ? entry.path : dirname(entry.path);
  const items: MenuItem[] = [];
  if (!entry.isDir) items.push({ label: t('ctx.open'), run: () => void app.openPath(entry.path) });
  items.push(
    { label: t('ctx.new_file'), run: () => startCreate(dir, 'file') },
    { label: t('ctx.new_folder'), run: () => startCreate(dir, 'folder') },
    {},
  );
  if (entry.isDir) items.push({ label: t('ctx.set_root'), run: () => app.setRoot(entry.path) });
  items.push({
    label: t(app.isFavorite(entry.path) ? 'fav.remove' : 'fav.add'),
    run: () => app.toggleFavorite(entry.path, entry.isDir),
  });
  items.push(
    {
      label: t('ctx.rename'),
      run: () => {
        editing = { rename: entry.path };
        render();
      },
    },
    { label: t('ctx.reveal'), run: () => void backend.reveal(entry.path) },
    { label: t('ctx.copy_path'), run: () => void app.copyText(entry.path) },
    {},
    { label: t('ctx.delete'), danger: true, run: () => void app.trashEntry(entry.path) },
  );
  popupMenu(items, { x: e.clientX, y: e.clientY });
}

// Přetažení položky do jiné složky. Vlastní obsluha myši místo HTML5 drag & drop,
// které okno aplikace na některých systémech nepouští.
let dragMoved = false;
const FAVORITES = '\u0000favorites';

function startDrag(e: MouseEvent, entry: Entry): void {
  if (e.button !== 0 || editing) return;
  const sx = e.clientX;
  const sy = e.clientY;
  let ghost: HTMLElement | null = null;
  let target: string | null = null;
  let targetEl: Element | null = null;

  const move = (ev: MouseEvent) => {
    if (!ghost) {
      if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 6) return;
      ghost = h('div.drag-ghost', null, icon(entry.isDir ? 'folder' : 'file', 14), entry.name);
      document.body.append(ghost);
      document.body.classList.add('dragging-entry');
    }
    ghost.style.left = ev.clientX + 12 + 'px';
    ghost.style.top = ev.clientY + 10 + 'px';
    const el = document.elementFromPoint(ev.clientX, ev.clientY);
    const row = el?.closest('.tree-row.dir') as HTMLElement | null;
    const tree = el?.closest('.tree') ?? null;
    const favs = el?.closest('.favorites') ?? null;
    targetEl?.classList.remove('drop-target');
    if (favs) {
      // Puštěním nad oddílem Oblíbené se položka připne (nepřesouvá se).
      target = app.isFavorite(entry.path) ? null : FAVORITES;
      targetEl = target ? favs : null;
    } else {
      target = row?.dataset.path ?? (tree ? settings.root : null);
      targetEl = row ?? tree;
      if (!target || target === dirname(entry.path) || isInside(target, entry.path)) {
        target = null;
        targetEl = null;
      }
    }
    targetEl?.classList.add('drop-target');
  };
  const up = () => {
    window.removeEventListener('mousemove', move);
    window.removeEventListener('mouseup', up);
    targetEl?.classList.remove('drop-target');
    if (!ghost) return;
    ghost.remove();
    document.body.classList.remove('dragging-entry');
    dragMoved = true;
    setTimeout(() => (dragMoved = false));
    if (target === FAVORITES) app.toggleFavorite(entry.path, entry.isDir);
    else if (target) void app.moveEntry(entry.path, target);
  };
  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', up);
}

function renderEntries(dir: string, depth: number, out: HTMLElement[]): void {
  if (editing && 'dir' in editing && editing.dir === dir) {
    const type = editing.type;
    out.push(
      nameInput('', t(type === 'file' ? 'side.new_file.placeholder' : 'side.new_folder.placeholder'), depth, (name) =>
        type === 'file' ? app.createFileIn(dir, name) : app.createFolderIn(dir, name),
      ),
    );
  }
  const list = children.get(dir) ?? [];
  const activePath = app.active()?.path;
  for (const entry of list) {
    if (editing && 'rename' in editing && editing.rename === entry.path) {
      out.push(nameInput(entry.name, '', depth, (name) => app.renameEntry(entry.path, name)));
      continue;
    }
    const open = entry.isDir && settings.expanded.includes(entry.path);
    const openable = entry.isDir || TEXT_EXT.test(entry.name) || !entry.name.includes('.');
    const row = h(
      'div.tree-row' +
        (entry.path === activePath ? '.active' : '') +
        (entry.isDir ? '.dir' : '') +
        (openable ? '' : '.dim'),
      {
        style: `--depth:${depth}`,
        title: entry.name,
        tabIndex: 0,
        dataset: { path: entry.path },
        onmousedown: (e: MouseEvent) => startDrag(e, entry),
        onclick: () => {
          if (dragMoved) return;
          if (entry.isDir) toggleDir(entry.path);
          else void app.openPath(entry.path);
        },
        ondblclick: () => entry.isDir && app.setRoot(entry.path),
        oncontextmenu: (e: MouseEvent) => entryMenu(entry, e),
        onkeydown: (e: KeyboardEvent) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            (e.currentTarget as HTMLElement).click();
          } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            const rows = Array.from(document.querySelectorAll('.tree-row')) as HTMLElement[];
            rows[rows.indexOf(e.currentTarget as HTMLElement) + (e.key === 'ArrowDown' ? 1 : -1)]?.focus();
          } else if (e.key === 'F2') {
            editing = { rename: entry.path };
            render();
          }
        },
      },
      h('span.tree-chevron' + (open ? '.open' : ''), null, entry.isDir ? icon('chevron', 12) : null),
      icon(entry.isDir ? (open ? 'folderOpen' : 'folder') : kindOf(entry.path) === 'md' ? 'md' : 'txt', 16),
      h('span.tree-name', null, entry.name),
    );
    out.push(row);
    if (open) {
      renderEntries(entry.path, depth + 1, out);
      if (children.has(entry.path) && !children.get(entry.path)!.length && !(editing && 'dir' in editing && editing.dir === entry.path)) {
        out.push(h('div.tree-empty', { style: `--depth:${depth + 1}` }, t('side.folder_empty')));
      }
    }
  }
}

/** Oddíl Oblíbené: připnuté složky a soubory, na které se dá skočit jedním klepnutím. */
function favoritesSection(): HTMLElement | null {
  const list = settings.favorites;
  if (!list.length) return null;
  const open = settings.favoritesOpen;
  const activePath = app.active()?.path;
  const rows = !open
    ? []
    : list.map((fav, index) =>
        h(
          'div.tree-row.fav-row' + ((fav.dir ? fav.path === settings.root : fav.path === activePath) ? '.active' : ''),
          {
            style: '--depth:0',
            title: fav.path,
            tabIndex: 0,
            onclick: () => (fav.dir ? app.setRoot(fav.path) : void app.openPath(fav.path)),
            onkeydown: (e: KeyboardEvent) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                (e.currentTarget as HTMLElement).click();
              }
            },
            oncontextmenu: (e: MouseEvent) => {
              e.preventDefault();
              popupMenu(
                [
                  { label: t('ctx.open'), run: () => (fav.dir ? app.setRoot(fav.path) : void app.openPath(fav.path)) },
                  { label: t('ctx.reveal'), run: () => void backend.reveal(fav.path) },
                  {},
                  ...(index > 0 ? [{ label: t('fav.up'), run: () => app.moveFavorite(fav.path, -1) }] : []),
                  ...(index < list.length - 1 ? [{ label: t('fav.down'), run: () => app.moveFavorite(fav.path, 1) }] : []),
                  { label: t('fav.remove'), run: () => app.toggleFavorite(fav.path, fav.dir) },
                ],
                { x: e.clientX, y: e.clientY },
              );
            },
          },
          icon(fav.dir ? 'folder' : kindOf(fav.path) === 'md' ? 'md' : 'txt', 16),
          h('span.tree-name', null, basename(fav.path)),
        ),
      );
  return h(
    'div.favorites',
    null,
    h(
      'button.fav-head',
      {
        onclick: () => {
          settings.favoritesOpen = !open;
          saveSettings();
          render();
        },
      },
      h('span.tree-chevron' + (open ? '.open' : ''), null, icon('chevron', 11)),
      h('span.label', null, t('fav.title')),
    ),
    ...rows,
  );
}

function filesPanel(): HTMLElement {
  const root = settings.root;
  if (!root) {
    return h(
      'div.files',
      null,
      favoritesSection(),
      h(
        'div.side-empty',
        null,
        icon('folderOpen', 34),
        h('strong', null, t('side.empty.title')),
        h('p', null, t('side.empty.text')),
        h('button.btn.primary', { onclick: () => void app.openFolderDialog() }, t('side.empty.button')),
        recentFolders(),
      ),
    );
  }
  const segs = segments(root);
  const parent = dirname(root);
  const crumbs = h('div.crumbs');
  const shown = segs.slice(-3);
  if (segs.length > shown.length) crumbs.append(h('span.crumb-more', null, '…'));
  shown.forEach((s, i) => {
    const last = i === shown.length - 1;
    crumbs.append(
      h('button.crumb' + (last ? '.current' : ''), { title: s.path, onclick: () => (last ? foldersMenu(crumbs) : app.setRoot(s.path)) }, s.name),
    );
    if (!last) crumbs.append(h('span.crumb-sep', null, '›'));
  });

  const rows: HTMLElement[] = [];
  renderEntries(root, 0, rows);
  if (!rows.length) rows.push(h('div.tree-empty', { style: '--depth:0' }, t('side.folder_empty')));

  const starred = app.isFavorite(root);
  return h(
    'div.files',
    null,
    favoritesSection(),
    h(
      'div.files-head',
      null,
      h('button.icon-btn', { title: t('side.up'), disabled: parent === root, onclick: () => app.setRoot(parent) }, icon('up')),
      crumbs,
    ),
    h(
      'div.files-actions',
      null,
      h('button.icon-btn', { title: t('side.new_file'), onclick: () => startCreate(root, 'file') }, icon('filePlus')),
      h('button.icon-btn', { title: t('side.new_folder'), onclick: () => startCreate(root, 'folder') }, icon('folderPlus')),
      h('span.spacer'),
      h(
        'button.icon-btn.star-btn' + (starred ? '.on' : ''),
        { title: t(starred ? 'fav.remove_folder' : 'fav.add_folder'), onclick: () => app.toggleFavorite(root, true) },
        icon('star'),
      ),
      h('button.icon-btn', { title: t('side.refresh'), onclick: () => void refreshTree() }, icon('refresh')),
      h('button.icon-btn', { title: t('side.open_folder'), onclick: () => void app.openFolderDialog() }, icon('folderOpen')),
    ),
    h(
      'div.tree',
      {
        oncontextmenu: (e: MouseEvent) => {
          if (e.target !== e.currentTarget) return;
          e.preventDefault();
          popupMenu(
            [
              { label: t('ctx.new_file'), run: () => startCreate(root, 'file') },
              { label: t('ctx.new_folder'), run: () => startCreate(root, 'folder') },
              {},
              { label: t('ctx.reveal'), run: () => void backend.reveal(root) },
            ],
            { x: e.clientX, y: e.clientY },
          );
        },
      },
      ...rows,
    ),
  );
}

function foldersMenu(anchor: HTMLElement): void {
  const items: MenuItem[] = settings.recentFolders
    .filter((p) => p !== settings.root)
    .map((p) => ({ label: basename(p), hint: dirname(p), run: () => app.setRoot(p) }));
  if (items.length) items.push({});
  items.push({ label: t('side.open_folder') + '…', run: () => void app.openFolderDialog() });
  popupMenu(items, anchor);
}

function recentFolders(): HTMLElement | null {
  if (!settings.recentFolders.length) return null;
  return h(
    'div.side-recent',
    null,
    h('span.label', null, t('side.recent_folders')),
    ...settings.recentFolders.map((p) => h('button.link-row', { title: p, onclick: () => app.setRoot(p) }, icon('folder', 15), basename(p))),
  );
}

// ───────────────────────── osnova ─────────────────────────

interface Heading {
  level: number;
  text: string;
  line: number;
}

function headings(): Heading[] {
  const doc = app.active();
  if (!doc || doc.kind !== 'md') return [];
  const out: Heading[] = [];
  let fence: string | null = null;
  const text = app.docText(doc);
  for (let i = 1; i <= text.lines; i++) {
    const line = text.line(i).text;
    const f = /^\s*(```+|~~~+)/.exec(line);
    if (f) {
      if (!fence) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
      continue;
    }
    if (fence) continue;
    const m = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line);
    if (m) out.push({ level: m[1].length, text: m[2].replace(/[*_`~]/g, ''), line: i });
  }
  return out;
}

function outlinePanel(): HTMLElement {
  const doc = app.active();
  const list = headings();
  if (!list.length) {
    return h('div.side-note', null, t(doc && doc.kind === 'txt' ? 'side.outline.txt' : 'side.outline.empty'));
  }
  const min = Math.min(...list.map((x) => x.level));
  return h(
    'div.outline',
    null,
    ...list.map((x) =>
      h(
        `button.outline-row.l${x.level}`,
        {
          style: `--depth:${x.level - min}`,
          title: x.text,
          onclick: () => {
            if (settings.mode === 'read') app.setMode('live');
            gotoLine(x.line);
          },
        },
        x.text,
      ),
    ),
  );
}

// ───────────────────────── hledání ve složce ─────────────────────────

const runSearch = debounce(async () => {
  const root = settings.root;
  const q = searchQuery.trim();
  if (!root || q.length < 2) {
    searchHits = null;
    renderSearchResults();
    return;
  }
  searchBusy = true;
  try {
    const hits = await backend.search(root, q);
    if (q === searchQuery.trim()) searchHits = hits;
  } catch {
    searchHits = [];
  }
  searchBusy = false;
  renderSearchResults();
}, 250);

function highlightHit(text: string, q: string): HTMLElement {
  const span = h('span.hit-text');
  const i = text.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) span.textContent = text;
  else {
    const start = Math.max(0, i - 24);
    span.append((start > 0 ? '…' : '') + text.slice(start, i), h('mark', null, text.slice(i, i + q.length)), text.slice(i + q.length));
  }
  return span;
}

function renderSearchResults(): void {
  const box = document.querySelector('.search-results');
  if (!box) return;
  box.replaceChildren();
  const q = searchQuery.trim();
  if (!settings.root) return void box.append(h('div.side-note', null, t('side.search.nofolder')));
  if (searchHits == null) return void box.append(h('div.side-note', null, searchBusy ? '…' : t('side.search.hint')));
  if (!searchHits.length) return void box.append(h('div.side-note', null, t('side.search.none')));
  const groups = new Map<string, Hit[]>();
  for (const hit of searchHits) {
    if (!groups.has(hit.path)) groups.set(hit.path, []);
    groups.get(hit.path)!.push(hit);
  }
  box.append(h('div.search-count', null, t('side.search.count', { n: searchHits.length, f: groups.size })));
  for (const [path, hits] of groups) {
    box.append(
      h('div.hit-file', { title: path }, icon(kindOf(path) === 'md' ? 'md' : 'txt', 15), h('span', null, basename(path)), h('span.badge', null, String(hits.length))),
      ...hits.map((hit) =>
        h(
          'button.hit-row',
          { onclick: () => void app.openPath(hit.path, { line: hit.line, find: q }) },
          h('span.hit-line', null, String(hit.line)),
          highlightHit(hit.text, q),
        ),
      ),
    );
  }
}

function searchPanel(): HTMLElement {
  const input = h('input.input.search-input', {
    type: 'search',
    placeholder: t('side.search.placeholder'),
    value: searchQuery,
    spellcheck: false,
    oninput: () => {
      searchQuery = input.value;
      runSearch();
    },
    onkeydown: (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown') (document.querySelector('.hit-row') as HTMLElement | null)?.focus();
    },
  }) as HTMLInputElement;
  const el = h('div.search', null, h('div.search-box', null, icon('search', 15), input), h('div.search-results'));
  setTimeout(renderSearchResults);
  return el;
}

// ───────────────────────── panel ─────────────────────────

function render(): void {
  const side = $('#sidebar');
  const panel = settings.sidePanel;
  const tab = (id: typeof panel, ic: string) =>
    h(
      'button.side-tab' + (panel === id ? '.active' : ''),
      {
        title: t('side.' + id),
        onclick: () => {
          settings.sidePanel = id;
          saveSettings();
          render();
        },
      },
      icon(ic, 16),
      h('span', null, t('side.' + id)),
    );
  const scroll = side.querySelector('.tree')?.scrollTop ?? 0;
  side.replaceChildren(
    h('div.side-tabs', { 'data-tauri-drag-region': true }, tab('files', 'folder'), tab('outline', 'outline'), tab('search', 'search')),
    h('div.side-body', null, panel === 'files' ? filesPanel() : panel === 'outline' ? outlinePanel() : searchPanel()),
  );
  const tree = side.querySelector('.tree');
  if (tree) tree.scrollTop = scroll;
}

function initResizer(): void {
  const bar = $('#resizer');
  bar.onmousedown = (e) => {
    e.preventDefault();
    document.body.classList.add('resizing');
    const move = (ev: MouseEvent) => {
      settings.sidebarWidth = Math.max(180, Math.min(520, ev.clientX));
      app.applyLook();
    };
    const up = () => {
      document.body.classList.remove('resizing');
      saveSettings();
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
}

export function initSidebar(): void {
  initResizer();
  const outlineLater = debounce(() => settings.sidePanel === 'outline' && settings.sidebar && render(), 300);
  on('root', () => {
    children.clear();
    void refreshTree();
  });
  on('tree', () => void refreshTree());
  on('favorites', render);
  on('active', render);
  on('change', outlineLater);
  on('lang', render);
  on('panel', render);
  on('focus-search', () => setTimeout(() => (document.querySelector('.search-input') as HTMLInputElement | null)?.select(), 30));
  window.addEventListener('focus', () => {
    void refreshTree();
    void app.checkDisk();
  });
  void refreshTree();
  emit('sidebar-ready');
}
