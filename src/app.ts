import type { EditorState, Text } from '@codemirror/state';
import { backend, errText, IMAGE_EXT } from './backend';
import { $, debounce } from './dom';
import { gotoLine, languageFor, makeState, refreshView, setViewLanguage, syncState, view, withLanguage } from './editor';
import { commitTableEdit } from './livePreview';
import { insertText } from './mdCommands';
import { applyLang, lang, t } from './i18n';
import { basename, dirname, extname, isAbsolute, isInside, join, type Kind, kindOf, resolvePath, stem, suggestName } from './paths';
import { exportHtml, highlightCodeBlocks, renderCsv, renderMarkdown, renderPlain } from './render';
import { emit, type Mode, pushRecent, saveSettings, type SessionTab, settings } from './store';
import { confirmDialog, modal, toast } from './ui/dialogs';
import { askSavePath } from './ui/saveDialog';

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
  /** Rychlá poznámka: bez ptaní se uloží do výchozí složky. */
  quick: boolean;
  /** Kdy se naposledy uložila verze do historie. */
  lastSnap: number;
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
export function isCsv(doc: Doc | null): boolean {
  return !!doc?.path && ['csv', 'tsv'].includes(extname(doc.path));
}

/** Soubory jako JSON, YAML nebo CSV se píší strojopisem; poznámky v .txt písmem dokumentu. */
function isCodeLike(doc: Doc): boolean {
  return doc.kind === 'txt' && !!doc.path && !['txt', 'text', ''].includes(extname(doc.path));
}

/** Dokument se právě jen prohlíží (režim Čtení u Markdownu, tabulka u CSV). */
export function isReading(doc: Doc | null = activeDoc): boolean {
  if (!doc) return false;
  return doc.kind === 'md' ? settings.mode === 'read' : isCsv(doc) && settings.csvTable;
}

export function applyView(): void {
  const doc = activeDoc;
  const reading = isReading(doc);
  const stage = $('#stage');
  stage.dataset.view = !doc ? 'welcome' : reading ? 'reader' : 'editor';
  stage.dataset.kind = doc?.kind ?? '';
  stage.dataset.mode = doc?.kind === 'md' ? settings.mode : 'source';
  stage.dataset.code = doc && isCodeLike(doc) ? '1' : '';
  if (reading && doc) {
    const article = $('#reader .prose');
    const text = docText(doc).toString();
    article.classList.toggle('wide', doc.kind !== 'md');
    if (doc.kind === 'md') {
      article.innerHTML = renderMarkdown(text);
      localizeImages(article);
      void highlightCodeBlocks(article);
    } else {
      article.innerHTML = renderCsv(text, extname(doc.path!) === 'tsv' ? '\t' : undefined, t('csv.more'));
    }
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

export function setCsvTable(on: boolean): void {
  settings.csvTable = on;
  saveSettings();
  applyView();
  emit('mode');
  if (!on) view.focus();
}

export function cycleMode(): void {
  if (activeDoc && activeDoc.kind !== 'md') {
    if (isCsv(activeDoc)) setCsvTable(!settings.csvTable);
    return;
  }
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
    quick: false,
    lastSnap: 0,
  };
  docs.push(doc);
  return doc;
}

export function activate(doc: Doc | null): void {
  if (activeDoc && docs.includes(activeDoc)) {
    activeDoc.state = view.state;
    activeDoc.scroll = view.scrollDOM.scrollTop;
  }
  const prev = activeDoc;
  activeDoc = doc;
  if (prev && prev !== doc && docs.includes(prev)) void materialize(prev);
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
  doc.quick = !!settings.notesDir;
  activate(doc);
  return doc;
}

/** Zvýraznění syntaxe podle přípony (JSON, YAML, CSS, JavaScript…); načítá se, až je potřeba. */
function applyLanguage(doc: Doc): void {
  if (doc.kind !== 'txt' || !doc.path) return;
  const path = doc.path;
  void languageFor(path).then((ext) => {
    if (!ext || !docs.includes(doc) || doc.path !== path || doc.kind !== 'txt') return;
    if (doc === activeDoc) setViewLanguage(ext);
    else doc.state = withLanguage(doc.state, ext);
  });
}

// ───────────────────────── rychlé poznámky ─────────────────────────

const materializing = new Set<number>();

/**
 * Rychlá poznámka dostane soubor ve výchozí složce, pojmenovaný podle prvního řádku.
 * Děje se to samo: po dopsání prvního řádku, při přepnutí jinam nebo při uložení.
 */
export async function materialize(doc: Doc): Promise<boolean> {
  const dir = settings.notesDir;
  if (!dir || !doc.quick || doc.path || materializing.has(doc.id)) return false;
  const text = docText(doc);
  if (!text.sliceString(0, 400).trim()) return false;
  materializing.add(doc.id);
  try {
    await backend.createDir(dir).catch(() => {});
    const base = suggestName(text.sliceString(0, 200), t('quick.default_name'));
    const ext = doc.kind === 'md' ? 'md' : 'txt';
    let path = '';
    for (let i = 0; i < 500; i++) {
      path = join(dir, `${base}${i ? ' ' + (i + 1) : ''}.${ext}`);
      if ((await backend.stat(path)) == null && !docs.some((d) => d.path === path)) break;
    }
    if (doc.path || !docs.includes(doc)) return false;
    doc.path = path;
    if (!(await save(doc, true))) {
      doc.path = null;
      return false;
    }
    pushRecent(settings.recentFiles, path);
    saveSettings();
    emit('tree');
    emit('docs');
    if (doc === activeDoc) applyView();
    persistSession();
    return true;
  } finally {
    materializing.delete(doc.id);
  }
}

/** Okno ztratilo fokus nebo se zavírá: rozepsané rychlé poznámky dostanou svůj soubor. */
export async function flushQuick(): Promise<void> {
  if (activeDoc) activeDoc.state = view.state;
  for (const d of [...docs]) await materialize(d);
}

export function setNotesDir(dir: string | null): void {
  settings.notesDir = dir;
  saveSettings();
  if (dir && !settings.root) setRoot(dir);
  emit('settings');
}

export async function chooseNotesDir(): Promise<void> {
  const dir = await backend.pickFolder(settings.notesDir ?? settings.root ?? settings.lastDir);
  if (dir) setNotesDir(dir);
}

// ───────────────────────── historie verzí ─────────────────────────

const SNAP_EVERY = 5 * 60 * 1000;

/** Uloží verzi do historie; bez `force` nejvýš jednou za pět minut. Stejný obsah se neukládá dvakrát. */
export function snapshot(doc: Doc, force = false): void {
  if (!doc.path) return;
  const now = Date.now();
  if (!force && now - doc.lastSnap < SNAP_EVERY) return;
  doc.lastSnap = now;
  void backend.historyAdd(doc.path, docText(doc).toString()).catch(() => {});
}

/** Vrátí do dokumentu starší verzi. V editoru jde o běžnou úpravu, takže ji lze vzít zpět. */
export function restoreVersion(doc: Doc, content: string): void {
  const text = content.replace(/\r\n?/g, '\n');
  snapshot(doc, true);
  if (doc === activeDoc) {
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, selection: { anchor: 0 }, scrollIntoView: true });
    applyView();
    view.focus();
  } else {
    doc.state = makeState(text, doc.kind);
    doc.dirty = !doc.state.doc.eq(doc.saved);
    emit('docs');
    if (doc.dirty) void save(doc, true);
  }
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
      snapshot(doc, true);
      applyLanguage(doc);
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
  if (!doc.path) {
    if (doc.quick && settings.notesDir && docText(doc).sliceString(0, 400).trim()) {
      const ok = await materialize(doc);
      if (ok && !quiet) toast(t('toast.saved'));
      if (ok || doc.path) return ok;
    }
    return saveAs(doc);
  }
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
  snapshot(doc);
  emit('docs');
  if (!quiet) toast(t('toast.saved'));
  return true;
}

export async function saveAs(doc: Doc | null = activeDoc): Promise<boolean> {
  if (!doc) return false;
  const ext = doc.kind === 'md' ? 'md' : 'txt';
  const dir = doc.path ? dirname(doc.path) : (settings.root ?? settings.lastDir);
  const name = doc.path ? basename(doc.path) : `${displayName(doc)}.${ext}`;
  const old = doc.path;
  const inNotes = !!old && !!settings.notesDir && isInside(old, settings.notesDir);
  const choice = await askSavePath({ name, kind: doc.kind, dir, current: old, moveDefault: inNotes });
  if (!choice) return false;
  const { path } = choice;
  if (path === old) return save(doc);

  const other = docs.find((d) => d !== doc && d.path === path);
  if (other) docs.splice(docs.indexOf(other), 1);
  doc.path = path;
  doc.quick = false;
  doc.lastSnap = 0;
  if (kindOf(path) !== doc.kind) setKind(doc, kindOf(path));
  const ok = await save(doc, true);
  if (ok) {
    pushRecent(settings.recentFiles, path);
    settings.lastDir = dirname(path);
    // Přesun: původní soubor jde do koše a historie verzí pokračuje u nového.
    if (old && choice.move) {
      await backend.historyMove(old, path).catch(() => {});
      await backend.trash(old).catch(() => {});
      settings.recentFiles = settings.recentFiles.filter((p) => p !== old);
    }
    saveSettings();
    toast(t('toast.saved'));
  } else {
    doc.path = old;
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
  applyLanguage(doc);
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
  // Rychlá poznámka se založí na disku, jakmile je dopsaný první řádek.
  if (doc.quick && !doc.path && view.state.doc.lines >= 2 && view.state.doc.line(1).text.trim()) void materialize(doc);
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
  if (!force && !doc.path && doc.quick) await materialize(doc);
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
  if (!force) snapshot(doc, true);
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
    d.path ? { path: d.path } : { kind: d.kind, text: docText(d).toString(), quick: d.quick || undefined },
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
        const doc = createDoc(tab.path, kindOf(tab.path), data.content, data.mtime);
        snapshot(doc, true);
        applyLanguage(doc);
        restored.push(doc);
      } catch {
        restored.push(null);
      }
    } else if (tab.text) {
      const doc = createDoc(null, tab.kind ?? 'md', tab.text, null, '');
      doc.quick = !!tab.quick && !!settings.notesDir;
      restored.push(doc);
    } else {
      restored.push(null);
    }
  }
  activate(restored[index] ?? docs[0] ?? null);
}

/** Před zavřením okna: uloží, co jde, a zeptá se jen tehdy, kdyby se něco ztratilo. */
export async function beforeQuit(): Promise<boolean> {
  await flushQuick();
  writeSession();
  const dirty = docs.filter((d) => d.path && d.dirty);
  if (!dirty.length) {
    for (const d of docs) snapshot(d, true);
    return true;
  }
  if (settings.autosave) {
    for (const d of dirty) await save(d, true);
    for (const d of docs) snapshot(d, true);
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

/** Přejmenování i přesun jsou totéž: položka dostane novou cestu a otevřené dokumenty jdou s ní. */
async function relocate(path: string, target: string): Promise<boolean> {
  // Rozpracované změny se nejdřív uloží, ať se přesune aktuální obsah.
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
    const before = d.path;
    d.path = remap(d.path);
    void backend.historyMove(before, d.path).catch(() => {});
    if (kindOf(d.path) !== d.kind) setKind(d, kindOf(d.path));
  }
  if (!docs.some((d) => d.path === target)) void backend.historyMove(path, target).catch(() => {});
  settings.expanded = settings.expanded.map(remap);
  settings.recentFiles = settings.recentFiles.map(remap);
  settings.favorites = settings.favorites.map((f) => ({ ...f, path: remap(f.path) }));
  if (settings.root && isInside(settings.root, path)) settings.root = remap(settings.root);
  if (settings.notesDir && isInside(settings.notesDir, path)) settings.notesDir = remap(settings.notesDir);
  saveSettings();
  emit('tree');
  emit('docs');
  applyView();
  persistSession();
  return true;
}

export async function renameEntry(path: string, newName: string): Promise<boolean> {
  if (!validName(newName) || newName === basename(path)) return false;
  return relocate(path, join(dirname(path), newName));
}

/** Přesune soubor nebo složku do jiné složky (přetažení v postranním panelu). */
export async function moveEntry(path: string, targetDir: string): Promise<boolean> {
  if (dirname(path) === targetDir || isInside(targetDir, path)) return false;
  // Cílová složka se rozbalí, ať je vidět, kam položka dopadla.
  if (targetDir !== settings.root && !settings.expanded.includes(targetDir)) settings.expanded.push(targetDir);
  return relocate(path, join(targetDir, basename(path)));
}

// ───────────────────────── oblíbené ─────────────────────────

export const isFavorite = (path: string): boolean => settings.favorites.some((f) => f.path === path);

export function toggleFavorite(path: string, dir: boolean): void {
  if (isFavorite(path)) settings.favorites = settings.favorites.filter((f) => f.path !== path);
  else settings.favorites.push({ path, dir });
  settings.favoritesOpen = true;
  saveSettings();
  emit('favorites');
}

export function moveFavorite(path: string, delta: number): void {
  const list = settings.favorites;
  const i = list.findIndex((f) => f.path === path);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j], list[i]];
  saveSettings();
  emit('favorites');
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
  settings.favorites = settings.favorites.filter((f) => !isInside(f.path, path));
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
  if (doc.kind === 'md') return renderMarkdown(text);
  if (isCsv(doc)) return renderCsv(text, extname(doc.path!) === 'tsv' ? '\t' : undefined, t('csv.more'));
  return renderPlain(text);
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
    const box = document.createElement('div');
    box.innerHTML = renderedHtml(doc);
    await highlightCodeBlocks(box);
    await backend.writeFile(path, exportHtml(title, box.innerHTML, lang()));
    toast(t('toast.exported', { name: basename(path) }));
    emit('tree');
  } catch (e) {
    toast(t('toast.err.write', { msg: errText(e) }), 'error');
  }
}

/** Načte obrázek (i z disku) a převede ho na PNG, které umí PDF vložit. */
async function loadPdfImage(src: string): Promise<{ data: string; width: number; height: number } | null> {
  const url = imageUrl(src);
  if (!url) return null;
  try {
    const blob = url.startsWith('data:') ? await (await fetch(url)).blob() : await (await fetch(url)).blob();
    const objectUrl = URL.createObjectURL(blob);
    try {
      const img = new Image();
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('image'));
        img.src = objectUrl;
      });
      const scale = Math.min(1, 1800 / Math.max(img.naturalWidth, 1));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
      return { data: canvas.toDataURL('image/png'), width: img.naturalWidth, height: img.naturalHeight };
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  } catch {
    return null;
  }
}

export async function exportAsPdf(): Promise<void> {
  const doc = activeDoc;
  if (!doc) return;
  if (doc === activeDoc) commitTableEdit();
  const title = doc.path ? stem(doc.path) : displayName(doc);
  const dir = doc.path ? dirname(doc.path) : (settings.root ?? settings.lastDir);
  let path = await backend.pickSave(dir ? join(dir, title + '.pdf') : title + '.pdf', [{ name: 'PDF', extensions: ['pdf'] }]);
  if (!path) return;
  if (!extname(path)) path += '.pdf';
  try {
    toast(t('toast.pdf_working'));
    const { makePdf, imageSources } = await import('./pdf');
    const text = docText(doc).toString();
    let data: string;
    if (doc.kind === 'md') {
      const images = new Map<string, { data: string; width: number; height: number }>();
      await Promise.all(
        imageSources(text).map(async (src) => {
          const img = await loadPdfImage(src);
          if (img) images.set(src, img);
        }),
      );
      data = await makePdf(title, { type: 'md', text, images });
    } else if (isCsv(doc)) {
      data = await makePdf(title, { type: 'csv', text, delimiter: extname(doc.path!) === 'tsv' ? '\t' : undefined });
    } else {
      data = await makePdf(title, { type: 'txt', text });
    }
    await backend.writeBase64(path, data, true);
    toast(t('toast.exported', { name: basename(path) }));
    emit('tree');
  } catch (e) {
    toast(t('toast.err.write', { msg: errText(e) }), 'error');
  }
}

export function printDoc(): void {
  if (!activeDoc) return;
  const root = $('#print-root');
  root.innerHTML = renderedHtml(activeDoc);
  localizeImages(root);
  void highlightCodeBlocks(root).then(() => window.print());
}

// ───────────────────────── nativní menu ─────────────────────────

export function menuLabels(): Record<string, string> {
  const ids = [
    'new_md', 'new_txt', 'open_file', 'open_folder', 'save', 'save_as', 'export_html', 'print', 'close_tab',
    'find', 'find_in_folder', 'mode_live', 'mode_source', 'mode_read', 'cycle_mode', 'toggle_sidebar', 'zen',
    'zoom_in', 'zoom_out', 'zoom_reset', 'palette', 'settings', 'check_update', 'history', 'export_pdf',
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
