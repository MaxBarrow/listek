import './styles.css';
import * as app from './app';
import { backend, initBackend } from './backend';
import { initKeyboard, run, uiActions } from './commands';
import { $ } from './dom';
import { initEditor } from './editor';
import { setImageResolver } from './livePreview';
import { emit, isMac, settings } from './store';
import { initChrome } from './ui/chrome';
import { openHistory } from './ui/history';
import { initPalette } from './ui/palette';
import { initSidebar } from './ui/sidebar';
import { checkForUpdate, initUpdates } from './ui/update';

async function start(): Promise<void> {
  await initBackend();
  app.applyTheme();
  app.applyLook();
  document.body.classList.toggle('desktop', backend.isDesktop);
  // macOS: záhlaví okna splývá s obsahem, semafor leží přes levý horní roh.
  if (backend.isDesktop && isMac) {
    document.body.classList.add('mac-overlay');
    backend.onFullscreen((on) => document.body.classList.toggle('fullscreen', on));
  }

  initEditor($('#editor'), {
    onChange: app.onEditorChange,
    onCursor: () => emit('cursor'),
    openLink: app.openLink,
    pasteImage: (file) => void app.insertImageFile(file),
  });
  setImageResolver((url) => app.imageUrl(url));
  window.addEventListener('listek-open-link', (e) => {
    const href = (e as CustomEvent<string | null>).detail;
    if (href) app.openLink(href);
  });
  initPalette();
  initKeyboard();
  initSidebar();
  initChrome();

  // Nativní menu posílá stejná ID, jaká mají příkazy.
  void backend.setMenu(app.menuLabels());
  backend.onMenu(run);
  backend.onDrop((paths) => void app.openExternal(paths));
  backend.onOpenFiles(() => void backend.takePending().then(app.openExternal));
  backend.onCloseRequested(app.beforeQuit);

  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', app.applyTheme);

  // Odkazy v režimu čtení se neotevírají uvnitř okna aplikace.
  $('#reader').addEventListener('click', (e) => {
    const a = (e.target as HTMLElement).closest('a');
    if (!a) return;
    e.preventDefault();
    const href = a.getAttribute('href');
    if (href) app.openLink(href);
  });

  // Výchozí kontextová nabídka prohlížeče má smysl jen tam, kde se píše.
  document.addEventListener('contextmenu', (e) => {
    const el = e.target as HTMLElement;
    if (!el.closest('.cm-content, input, textarea, .prose')) e.preventDefault();
  });

  uiActions.checkUpdate = () => void checkForUpdate(true);
  uiActions.history = () => void openHistory();
  // Při odchodu z okna dostanou rozepsané rychlé poznámky svůj soubor.
  window.addEventListener('blur', () => void app.flushQuick());
  initUpdates();

  await app.restoreSession();
  await app.openExternal(await backend.takePending());

  // Ukázka v prohlížeči (bez nativní aplikace) začne s připravenou složkou.
  if (!backend.isDesktop && !settings.root && !app.docs.length) {
    app.setRoot('/Poznámky');
    await app.openPath('/Poznámky/Vítejte.md');
  }
}

void start();
