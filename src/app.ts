import type { EditorState, Text } from '@codemirror/state';
import { backend, errText, IMAGE_EXT } from './backend';
import { $, debounce } from './dom';
import { gotoLine, makeState, refreshView, syncState, view } from './editor';
import { commitTableEdit } from './livePreview';
import { insertText } from './mdCommands';
import { applyLang, lang, t } from './i18n';
import { basename, dirname, extname, isAbsolute, isInside, join, type Kind, kindOf, resolvePath, stem, suggestName } from './paths';
import { exportHtml, renderMarkdown, renderPlain } from './render';
import { emit, type Mode, pushRecent, saveSettings, type SessionTab, settings } from './store';
import { confirmDialog, modal, toast } from './ui/dialogs';

export interface Doc {
  id: number;
  path: string | null;
  kind: Kind;
  state: EditorState;
  saved: Text;
  dirty: boolean;
  saving: boolean;
  mtime: number | null;
  eol: string;
  scroll: number;
  conflictAt: number;
}

export const docs: Doc[] = [];
let activeDoc: Doc | null = null;
let nextId = 1;
const autosaveTimers = new Map<number, number>();

export const active = (): Doc | null => activeDoc;

/** Aktuální obsah dokumentu (u aktivního je pravdou stav editoru). */
export function docText(doc: Doc): Text {
  return doc === activeDoc ? view.state.doc : doc.state.doc;
}

export function displayName(doc: Doc): string {
  if (doc.path) return basename(doc.path);
  const head = docText(doc).sliceString(0, 200);
  return suggestName(head, t('untitled'));
}

// ───────────────────────── zobrazení ─────────────────────────

export function applyTheme(): void {
  const dark =
    settings.theme === 'dark' || (settings.theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}

export function applyLook(): void {
  const root = document.documentElement.style;
  root.setProperty('--editor-size', settings.fontSize + 'px');
  root.setProperty('--line-width', settings.lineWidth > 0 ? settings.lineWidth + 'px' : 'none');
  document.body.dataset.font = settings.font;
  document.body.classList.toggle('no-sidebar', !settings.sidebar);
  document.body.classList.toggle('no-toolbar', !settings.toolbar);
  root.setProperty('--sidebar-width', settings.sidebarWidth + 'px');
}

/** Přepne viditelné části podle aktivního dokumentu a režimu. */
export function applyView(): void {
  const doc = activeDoc;
  const reading = !!doc && doc.kind === 'md' && settings.mode === 'read';
  const stage = $('#stage');
  stage.dataset.view = !doc ? 'welcome' : reading ? 'reader' : 'editor';
  stage.dataset.kind = doc?.kind ?? '';
  stage.dataset.mode = doc?.kind === 'md' ? settings.mode : 'source';
  if (reading && doc) {
    const article = $('#reader .prose');
    article.innerHTML = renderMarkdown(docText(doc).toString());
    localizeImages(article);
    $('#reader').scrollTop = 0;
  }
  backend.setTitle(doc ? `${displayName(doc)} — Lístek` : 'Lístek');
}

export function setMode(mode: Mode): void {
  settings.mode = mode;
  saveSettings();
  if (activeDoc) refreshView(activeDoc.kind);
  applyView();
  emit('mode');
  if (mode !== 'read') view.focus();
}

export function cycleMode(): void {
  const order: Mode[] = ['live', 'source', 'read'];
  setMode(order[(order.indexOf(settings.mode) + 1) % order.length]);
}

export function zoom(delta: number): void {
  settings.fontSize = delta === 0 ? 16 : Math.max(11, Math.min(28, settings.fontSize + delta));
  saveSettings();
  applyLook();
  emit('settings');
}

export function toggleSidebar(force?: boolean): void {
  settings.sidebar = force ?? !settings.sidebar;
  saveSettings();
  applyLook();
  emit('settings');
}

export function showPanel(panel: 'files' | 'outline' | 'search'): void {
  settings.sidePanel = panel;
  toggleSidebar(true);
  emit('panel');
}

export function toggleZen(force?: boolean): void {
  const on = force ?? !document.body.classList.contains('zen');
  document.body.classList.toggle('zen', on);
  if (activeDoc) view.focus();
}

export function changeLanguage(): void {
  applyLang();
  if (activeDoc) refreshView(activeDoc.kind);
  void backend.setMenu(menuLabels());
  emit('lang');
  applyView();
}

// ───────────────────────── dokumenty ─────────────────────────

function createDoc(path: string | null, kind: Kind, text: string, mtime: number | null, savedText = text): Doc {
  const state = makeState(text.replace(/\r\n?/g, '\n'), kind);
  const saved = savedText === text ? state.doc : makeState(savedText.replace(/\r\n?/g, '\n'), 'txt').doc;
  const doc: Doc = {
    id: nextId++,
    path,
    kind,
    state,
    saved,
    dirty: !state.doc.eq(saved),
    saving: false,
    mtime,
    eol: text.includes('\r\n') ? '\r\n' : '\n',
    scroll: 0,
    conflictAt: 0,
  };
  docs.push(doc);
  return doc;
}

export function activate(doc: Doc | null): void {
  if (activeDoc && docs.includes(activeDoc)) {
    activeDoc.state = view.state;
    activeDoc.scroll = view.scrollDOM.scrollTop;
  }
  activeDoc = doc;
  if (doc) {
    view.setState(syncState(doc.state, doc.kind));
    const top = doc.scroll;
    requestAnimationFrame(() => (view.scrollDOM.scrollTop = top));
  } else {
    view.setState(makeState('', 'txt'));
  }
  applyView();
  emit('docs');
  emit('active');
  persistSession();
  if (doc && $('#stage').dataset.view === 'editor') view.focus();
}

export function newDoc(kind: Kind = settings.defaultKind, text = ''): Doc {
  const doc = createDoc(null, kind, text, null, '');
  activate(doc);
  return doc;
}

function isPristine(doc: Doc): boolean {
  return !doc.path && docText(doc).length === 0;
}

export async function openPath(path: string, opts: { line?: number; find?: string; quiet?: boolean } = {}): Promise<Doc | null> {
  let doc = docs.find((d) => d.path === path) ?? null;
  if (!doc) {
    try {
      const data = await backend.readFile(path);
      const replace = activeDoc && isPristine(activeDoc) ? activeDoc : null;
      doc = createDoc(path, kindOf(path), data.content, data.mtime);
      if (replace) docs.splice(docs.indexOf(replace), 1);
    } catch (e) {
      if (!opts.quiet) {
        const msg = errText(e);
        const name = basename(path);
        if (msg === 'not-text') toast(t('toast.err.not_text', { name }), 'error');
        else if (msg === 'too-large') toast(t('toast.err.too_large', { name }), 'error');
        else toast(t('toast.err.read', { msg }), 'error');
      }
      return null;
    }
    pushRecent(settings.recentFiles, path);
    settings.lastDir = dirname(path);
    saveSettings();
    // Bez vybrané složky ukáže postranní panel rovnou okolí otevřeného souboru.
    if (!settings.root) {
      settings.root = dirname(path);
      pushRecent(settings.recentFolders, settings.root, 8);
      saveSettings();
      emit('root');
    }
  }
  activate(doc);
  if (opts.line) {
    if (settings.mode === 'read' && doc.kind === 'md') setMode('live');
    gotoLine(opts.line, opts.find);
  }
  return doc;
}

export async function openFileDialog(): Promise<void> {
  const paths = await backend.pickFiles(settings.root ?? settings.lastDir);
  for (const p of paths) await openPath(p);
}

export async function openFolderDialog(): Promise<void> {
  const dir = await backend.pickFolder(settings.root ?? settings.lastDir);
  if (dir) setRoot(dir);
}

export function setRoot(path: string | null): void {
  settings.root = path;
  if (path) {
    pushRecent(settings.recentFolders, path, 8);
    settings.sidebar = true;
    settings.sidePanel = 'files';
  }
  saveSettings();
  applyLook();
  emit('root');
}

/** Otevře cesty ze systému (přetažení, „Otevřít v aplikaci“): složka se stane hlavní složkou. */
export async function openExternal(paths: string[]): Promise<void> {
  for (const p of paths) {
    if (await backend.isDir(p)) setRoot(p);
    else if (IMAGE_EXT.includes(extname(p))) await insertImageFromPath(p);
    else await openPath(p);
  }
}

// ───────────────────────── ukládání ─────────────────────────

export async function save(doc: Doc | null = activeDoc, quiet = false): Promise<boolean> {
  if (!doc) return false;
  // Rozepsaná buňka tabulky se nejdřív zapíše do textu.
  if (doc === activeDoc) commitTableEdit();
  if (!doc.path) return saveAs(doc);
  clearTimeout(autosaveTimers.get(doc.id));
  const text = docText(doc);
  doc.saving = true;
  emit('docs');
  try {
    doc.mtime = await backend.writeFile(doc.path, text.sliceString(0, undefined, doc.eol));
    doc.saved = text;
    doc.conflictAt = 0;
  } catch (e) {
    doc.saving = false;
    emit('docs');
    toast(t('toast.err.write', { msg: errText(e) }), 'error');
    return false;
  }
  doc.saving = false;
  doc.dirty = !docText(doc).eq(doc.saved);
  emit('docs');
  if (!quiet) toast(t('toast.saved'));
  return true;
}

export async function saveAs(doc: Doc | null = activeDoc): Promise<boolean> {
  if (!doc) return false;
  const ext = doc.kind === 'md' ? 'md' : 'txt';
  const dir = doc.path ? dirname(doc.path) : (settings.root ?? settings.lastDir);
  const name = doc.path ? basename(doc.path) : `${displayName(doc)}.${ext}`;
  const filters = [
    { name: 'Markdown', extensions: ['md'] },
    { name: 'Text', extensions: ['txt'] },
  ];
  if (doc.kind === 'txt') filters.reverse();
  let path = await backend.pickSave(dir ? join(dir, name) : name, filters);
  if (!path) return false;
  if (!extname(path)) path += '.' + ext;

  const other = docs.find((d) => d !== doc && d.path === path);
  if (other) docs.splice(docs.indexOf(other), 1);
  doc.path = path;
  if (kindOf(path) !== doc.kind) setKind(doc, kindOf(path));
  const ok = await save(doc, true);
  if (ok) {
    pushRecent(settings.recentFiles, path);
    settings.lastDir = dirname(path);
    saveSettings();
    toast(t('toast.saved'));
  }
  emit('tree');
  emit('docs');
  applyView();
  persistSession();
  return ok;
}

/** Změní typ dokumentu (Markdown ↔ prostý text); obsah zůstává. */
export function setKind(doc: Doc, kind: Kind): void {
  if (doc.kind === kind) return;
  const text = docText(doc).toString();
  doc.kind = kind;
  doc.state = makeState(text, kind);
  if (doc === activeDoc) {
    view.setState(syncState(doc.state, kind));
    applyView();
    view.focus();
  }
  emit('docs');
  emit('active');
}

function scheduleAutosave(doc: Doc): void {
  clearTimeout(autosaveTimers.get(doc.id));
  if (!settings.autosave || !doc.path) return;
  autosaveTimers.set(
    doc.id,
    window.setTimeout(() => {
      if (docs.includes(doc) && doc.dirty) void save(doc, true);
    }, 900),
  );
}

/** Editor hlásí změnu obsahu aktivního dokumentu. */
export function onEditorChange(): void {
  const doc = activeDoc;
  if (!doc) return;
  const dirty = !view.state.doc.eq(doc.saved);
  if (dirty !== doc.dirty) {
    doc.dirty = dirty;
    emit('docs');
  }
  if (dirty) scheduleAutosave(doc);
  emit('change');
  persistSession();
  if (!doc.path) refreshTitles();
}

const refreshTitles = debounce(() => {
  emit('docs');
  if (activeDoc) backend.setTitle(`${displayName(activeDoc)} — Lístek`);
}, 300);

async function askUnsaved(doc: Doc): Promise<'save' | 'discard' | 'cancel'> {
  const r = await modal({
    title: t('dlg.unsaved.title'),
    body: t('dlg.unsaved.text', { name: displayName(doc) }),
    buttons: [
      { label: t('dlg.dont_save'), value: 'discard' },
      { label: t('dlg.cancel'), value: 'cancel' },
      { label: t('dlg.save'), value: 'save', kind: 'primary' },
    ],
  });
  return (r as 'save' | 'discard' | null) ?? 'cancel';
}

export async function closeDoc(doc: Doc | null = activeDoc, force = false): Promise<boolean> {
  if (!doc) return false;
  if (!force && doc.dirty && !isPristine(doc)) {
    if (doc.path && settings.autosave) {
      if (!(await save(doc, true))) return false;
    } else {
      if (doc !== activeDoc) activate(doc);
      const answer = await askUnsaved(doc);
      if (answer === 'cancel') return false;
      if (answer === 'save' && !(await save(doc, true))) return false;
    }
  }
  clearTimeout(autosaveTimers.get(doc.id));
  const i = docs.indexOf(doc);
  if (i < 0) return true;
  docs.splice(i, 1);
  if (doc === activeDoc) {
    activeDoc = null;
    activate(docs[Math.min(i, docs.length - 1)] ?? null);
  } else {
    emit('docs');
    persistSession();
  }
  return true;
}

export async function closeOthers(keep: Doc): Promise<void> {
  for (const d of [...docs]) if (d !== keep && !(await closeDoc(d))) return;
}

export async function closeAll(): Promise<void> {
  for (const d of [...docs]) if (!(await closeDoc(d))) return;
}

export function stepTab(delta: number): void {
  if (docs.length < 2 || !activeDoc) return;
  const i = docs.indexOf(activeDoc);
  activate(docs[(i + delta + docs.length) % docs.length]);
}

export function moveTab(doc: Doc, toIndex: number): void {
  const from = docs.indexOf(doc);
  if (from < 0 || from === toIndex) return;
  docs.splice(from, 1);
  docs.splice(toIndex, 0, doc);
  emit('docs');
  persistSession();
}

// ───────────────────────── relace ─────────────────────────

/** Otevřené karty i neuložené koncepty přežijí zavření aplikace. */
export const persistSession = debounce(writeSession, 400);

function writeSession(): void {
  const tabs: SessionTab[] = docs.map((d) =>
    d.path ? { path: d.path } : { kind: d.kind, text: docText(d).toString() },
  );
  settings.session = { tabs, active: activeDoc ? docs.indexOf(activeDoc) : 0 };
  saveSettings(true);
}

export async function restoreSession(): Promise<void> {
  const { tabs, active: index } = settings.session;
  const restored: (Doc | null)[] = [];
  for (const tab of tabs) {
    if (tab.path) {
      try {
        const data = await backend.readFile(tab.path);
        restored.push(createDoc(tab.path, kindOf(tab.path), data.content, data.mtime));
      } catch {
        restored.push(null);
      }
    } else if (tab.text) {
      restored.push(createDoc(null, tab.kind ?? 'md', tab.text, null, ''));
    } else {
      restored.push(null);
    }
  }
  activate(restored[index] ?? docs[0] ?? null);
}

/** Před zavřením okna: uloží, co jde, a zeptá se jen tehdy, kdyby se něco ztratilo. */
export async function beforeQuit(): Promise<boolean> {
  if (activeDoc) activeDoc.state = view.state;
  writeSession();
  const dirty = docs.filter((d) => d.path && d.dirty);
  if (!dirty.length) return true;
  if (settings.autosave) {
    for (const d of dirty) await save(d, true);
    return true;
  }
  const r = await modal({
    title: t('dlg.unsaved.title'),
    body:
      dirty.length === 1
        ? t('dlg.unsaved.text', { name: displayName(dirty[0]) })
        : t('dlg.unsaved_many.text', { n: dirty.length }),
    buttons: [
      { label: t('dlg.discard_all'), value: 'discard' },
      { label: t('dlg.cancel'), value: 'cancel' },
      { label: t('dlg.save_all'), value: 'save', kind: 'primary' },
    ],
  });
  if (r === 'save') {
    for (const d of dirty) if (!(await save(d, true))) return false;
    return true;
  }
  return r === 'discard';
}

// ───────────────────────── změny na disku ─────────────────────────

function replaceContent(doc: Doc, content: string, mtime: number): void {
  const text = content.replace(/\r\n?/g, '\n');
  doc.eol = content.includes('\r\n') ? '\r\n' : '\n';
  doc.mtime = mtime;
  doc.saved = makeState(text, 'txt').doc;
  if (doc === activeDoc) {
    const pos = Math.min(view.state.selection.main.head, text.length);
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, selection: { anchor: pos } });
    applyView();
  } else {
    doc.state = makeState(text, doc.kind);
  }
  doc.dirty = false;
  emit('docs');
}

export async function checkDisk(): Promise<void> {
  for (const doc of [...docs]) {
    if (!doc.path || doc.saving || doc.mtime == null) continue;
    const m = await backend.stat(doc.path);
    if (m == null || m <= doc.mtime + 1 || !docs.includes(doc)) continue;
    let data;
    try {
      data = await backend.readFile(doc.path);
    } catch {
      continue;
    }
    if (data.content.replace(/\r\n?/g, '\n') === docText(doc).toString()) {
      doc.mtime = data.mtime;
      continue;
    }
    if (!doc.dirty) {
      replaceContent(doc, data.content, data.mtime);
      if (doc === activeDoc) toast(t('toast.reloaded', { name: displayName(doc) }));
    } else if (doc.conflictAt !== m) {
      doc.conflictAt = m;
      const reload = await confirmDialog(
        t('dlg.changed.title'),
        t('dlg.changed.text', { name: displayName(doc) }),
        t('dlg.changed.reload'),
      );
      if (reload) replaceContent(doc, data.content, data.mtime);
      else doc.mtime = data.mtime;
    }
  }
}

// ───────────────────────── operace se soubory ─────────────────────────

function validName(name: string): boolean {
  if (/[\\/]/.test(name) || name === '.' || name === '..') {
    toast(t('toast.invalid_name'), 'error');
    return false;
  }
  return true;
}

function reportFsError(e: unknown): void {
  const msg = errText(e);
  toast(msg === 'exists' ? t('toast.exists') : t('toast.err.generic', { msg }), 'error');
}

export async function createFileIn(dir: string, name: string): Promise<boolean> {
  if (!validName(name)) return false;
  if (!extname(name)) name += settings.defaultKind === 'md' ? '.md' : '.txt';
  const path = join(dir, name);
  try {
    await backend.createFile(path);
  } catch (e) {
    reportFsError(e);
    return false;
  }
  emit('tree');
  await openPath(path);
  return true;
}

export async function createFolderIn(dir: string, name: string): Promise<boolean> {
  if (!validName(name)) return false;
  const path = join(dir, name);
  try {
    await backend.createDir(path);
  } catch (e) {
    reportFsError(e);
    return false;
  }
  if (!settings.expanded.includes(path)) settings.expanded.push(path);
  saveSettings();
  emit('tree');
  return true;
}

export async function renameEntry(path: string, newName: string): Promise<boolean> {
  if (!validName(newName) || newName === basename(path)) return false;
  const target = join(dirname(path), newName);
  // Rozpracované změny se nejdřív uloží, ať se přejmenuje aktuální obsah.
  for (const d of docs) if (d.path && isInside(d.path, path) && d.dirty) await save(d, true);
  try {
    await backend.rename(path, target);
  } catch (e) {
    reportFsError(e);
    return false;
  }
  const remap = (p: string) => (isInside(p, path) ? target + p.slice(path.length) : p);
  for (const d of docs) {
    if (!d.path || !isInside(d.path, path)) continue;
    d.path = remap(d.path);
    if (kindOf(d.path) !== d.kind) setKind(d, kindOf(d.path));
  }
  settings.expanded = settings.expanded.map(remap);
  settings.recentFiles = settings.recentFiles.map(remap);
  if (settings.root && isInside(settings.root, path)) settings.root = remap(settings.root);
  saveSettings();
  emit('tree');
  emit('docs');
  applyView();
  persistSession();
  return true;
}

export async function trashEntry(path: string): Promise<void> {
  const ok = await confirmDialog(t('dlg.delete.title'), t('dlg.delete.text', { name: basename(path) }), t('dlg.delete'), true);
  if (!ok) return;
  try {
    await backend.trash(path);
  } catch (e) {
    reportFsError(e);
    return;
  }
  for (const d of [...docs]) if (d.path && isInside(d.path, path)) await closeDoc(d, true);
  settings.recentFiles = settings.recentFiles.filter((p) => !isInside(p, path));
  settings.expanded = settings.expanded.filter((p) => !isInside(p, path));
  saveSettings();
  emit('tree');
}

export async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast(t('toast.copied'));
  } catch (e) {
    toast(t('toast.err.generic', { msg: errText(e) }), 'error');
  }
}

export function openLink(url: string): void {
  if (/^(https?:|mailto:)/i.test(url)) {
    void backend.openUrl(url).catch(reportFsError);
    return;
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('#') || !activeDoc?.path) return;
  let rel = url.split('#')[0];
  try {
    rel = decodeURIComponent(rel);
  } catch {
    /* ponechat, jak je */
  }
  const dir = resolvePath(dirname(activeDoc.path), rel);
  void openPath(dir);
}

// ───────────────────────── obrázky ─────────────────────────

/** Adresa obrázku z Markdownu → adresa zobrazitelná v okně (soubory z disku jdou přes backend). */
export function imageUrl(url: string, doc: Doc | null = activeDoc): string | null {
  if (/^(https?:|data:|blob:|asset:)/i.test(url)) return url;
  if (/^[a-z][a-z0-9+.-]*:/i.test(url) && !isAbsolute(url)) return null;
  let rel = url.split('#')[0].split('?')[0];
  try {
    rel = decodeURIComponent(rel);
  } catch {
    /* ponechat, jak je */
  }
  if (!rel) return null;
  if (isAbsolute(rel)) return backend.fileUrl(rel);
  if (!doc?.path) return null;
  return backend.fileUrl(resolvePath(dirname(doc.path), rel));
}

function localizeImages(root: HTMLElement): void {
  root.querySelectorAll('img').forEach((img) => {
    const src = img.getAttribute('src');
    const local = src ? imageUrl(src) : null;
    if (local) img.setAttribute('src', local);
  });
}

/** Složka na obrázky vedle poznámky a volný název souboru v ní. */
async function imageTarget(doc: Doc, base: string, ext: string): Promise<{ abs: string; rel: string } | null> {
  if (!doc.path && !(await saveAs(doc))) return null;
  if (!doc.path) return null;
  const dir = join(dirname(doc.path), 'assets');
  await backend.createDir(dir).catch(() => {});
  const clean = base.replace(/[\\/:*?"<>|#%\s]+/g, '-').replace(/^-+|-+$/g, '') || 'obrazek';
  for (let i = 0; i < 500; i++) {
    const name = `${clean}${i ? '-' + (i + 1) : ''}.${ext}`;
    const abs = join(dir, name);
    if ((await backend.stat(abs)) == null) return { abs, rel: `assets/${name}` };
  }
  return null;
}

function insertImageMarkdown(rel: string, alt = ''): void {
  if (settings.mode === 'read') setMode('live');
  insertText(view, `![${alt}](${encodeURI(rel)})`);
}

function stamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** Obrázek ze schránky: uloží se do složky assets vedle poznámky a vloží se na něj odkaz. */
export async function insertImageFile(file: File): Promise<void> {
  const doc = activeDoc;
  if (!doc || doc.kind !== 'md') return;
  const ext = (file.type.split('/')[1] ?? 'png').replace('jpeg', 'jpg').replace('svg+xml', 'svg');
  try {
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
    const named = file.name && !/^image\.\w+$/i.test(file.name) ? stem(file.name) : `obrazek-${stamp()}`;
    const target = await imageTarget(doc, named, ext);
    if (!target || activeDoc !== doc) return;
    await backend.writeBase64(target.abs, data);
    insertImageMarkdown(target.rel);
    emit('tree');
  } catch (e) {
    toast(t('toast.err.generic', { msg: errText(e) }), 'error');
  }
}

/** Obrázek z disku (přetažení, výběr souboru): zkopíruje se k poznámce, pokud už u ní není. */
export async function insertImageFromPath(path: string): Promise<void> {
  const doc = activeDoc;
  if (!doc || doc.kind !== 'md') {
    toast(t('toast.image_needs_note'), 'error');
    return;
  }
  try {
    if (!doc.path && !(await saveAs(doc))) return;
    const dir = dirname(doc.path!);
    if (isInside(path, dir)) {
      insertImageMarkdown(path.slice(dir.length + 1).replace(/\\/g, '/'), '');
      return;
    }
    const target = await imageTarget(doc, stem(path), extname(path));
    if (!target || activeDoc !== doc) return;
    await backend.copyFile(path, target.abs);
    insertImageMarkdown(target.rel);
    emit('tree');
  } catch (e) {
    toast(t('toast.err.generic', { msg: errText(e) }), 'error');
  }
}

export async function pickAndInsertImages(): Promise<void> {
  const doc = activeDoc;
  if (!doc || doc.kind !== 'md') return;
  const paths = await backend.pickImages(doc.path ? dirname(doc.path) : (settings.root ?? settings.lastDir));
  for (const p of paths) {
    await insertImageFromPath(p);
    if (paths.length > 1) insertText(view, '\n\n');
  }
}

// ───────────────────────── export a tisk ─────────────────────────

function renderedHtml(doc: Doc): string {
  const text = docText(doc).toString();
  return doc.kind === 'md' ? renderMarkdown(text) : renderPlain(text);
}

export async function exportAsHtml(): Promise<void> {
  const doc = activeDoc;
  if (!doc) return;
  const title = doc.path ? stem(doc.path) : displayName(doc);
  const dir = doc.path ? dirname(doc.path) : (settings.root ?? settings.lastDir);
  let path = await backend.pickSave(dir ? join(dir, title + '.html') : title + '.html', [
    { name: 'HTML', extensions: ['html'] },
  ]);
  if (!path) return;
  if (!extname(path)) path += '.html';
  try {
    await backend.writeFile(path, exportHtml(title, renderedHtml(doc), lang()));
    toast(t('toast.exported', { name: basename(path) }));
    emit('tree');
  } catch (e) {
    toast(t('toast.err.write', { msg: errText(e) }), 'error');
  }
}

export function printDoc(): void {
  if (!activeDoc) return;
  $('#print-root').innerHTML = renderedHtml(activeDoc);
  localizeImages($('#print-root'));
  window.print();
}

// ───────────────────────── nativní menu ─────────────────────────

export function menuLabels(): Record<string, string> {
  const ids = [
    'new_md', 'new_txt', 'open_file', 'open_folder', 'save', 'save_as', 'export_html', 'print', 'close_tab',
    'find', 'find_in_folder', 'mode_live', 'mode_source', 'mode_read', 'cycle_mode', 'toggle_sidebar', 'zen',
    'zoom_in', 'zoom_out', 'zoom_reset', 'palette', 'settings', 'check_update',
  ];
  const out: Record<string, string> = {};
  for (const id of ids) out[id] = t('cmd.' + id);
  for (const id of [
    'm_file', 'm_edit', 'm_view', 'm_window', 'undo', 'redo', 'cut', 'copy', 'paste', 'select_all', 'about',
    'services', 'hide', 'hide_others', 'show_all', 'quit', 'minimize', 'zoom_window', 'fullscreen',
  ]) {
    out[id] = t('menu.' + id);
  }
  return out;
}
