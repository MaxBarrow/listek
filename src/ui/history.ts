import * as app from '../app';
import { backend, errText, type Version } from '../backend';
import { h } from '../dom';
import { lang, t } from '../i18n';
import { modal, toast } from './dialogs';

function when(id: number): { main: string; sub: string } {
  const d = new Date(id);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  const time = d.toLocaleTimeString(lang(), { hour: '2-digit', minute: '2-digit' });
  const date = d.toLocaleDateString(lang(), { day: 'numeric', month: 'long', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
  return { main: sameDay ? t('hist.today', { time }) : `${date}, ${time}`, sub: '' };
}

/** Okno s historií verzí aktivního souboru: vlevo seznam, vpravo náhled, dole obnovení. */
export async function openHistory(): Promise<void> {
  const doc = app.active();
  if (!doc) return;
  if (!doc.path) return void toast(t('hist.unsaved'));
  app.snapshot(doc, true);
  let versions: Version[];
  try {
    versions = await backend.historyList(doc.path);
  } catch (e) {
    return void toast(t('toast.err.generic', { msg: errText(e) }), 'error');
  }
  if (!versions.length) return void toast(t('hist.none'));

  const path = doc.path;
  const current = app.docText(doc).toString();
  let selected = versions[0];
  let content: string | null = null;

  const preview = h('pre.hist-preview');
  const info = h('div.hist-info');
  const list = h('div.hist-list');

  const show = async (v: Version) => {
    selected = v;
    content = null;
    list.querySelectorAll('.hist-item').forEach((el) => el.classList.toggle('active', (el as HTMLElement).dataset.id === String(v.id)));
    try {
      const text = await backend.historyGet(path, v.id);
      if (selected !== v) return;
      content = text;
      preview.textContent = text || ' ';
      preview.scrollTop = 0;
      const lines = text ? text.split('\n').length : 0;
      const same = text.replace(/\r\n?/g, '\n') === current;
      info.textContent = same ? t('hist.same') : t('hist.info', { lines, chars: text.length });
    } catch (e) {
      preview.textContent = errText(e);
    }
  };

  list.append(
    ...versions.map((v) =>
      h(
        'button.hist-item',
        { dataset: { id: String(v.id) }, onclick: () => void show(v) },
        h('span', null, when(v.id).main),
        h('small', null, t('status.chars', { n: v.size })),
      ),
    ),
  );
  void show(selected);

  const result = await modal({
    title: t('hist.title', { name: app.displayName(doc) }),
    wide: true,
    body: h('div.history', null, list, h('div.hist-right', null, preview, info)),
    buttons: [
      { label: t('dlg.close'), value: 'close' },
      { label: t('hist.restore'), value: 'restore', kind: 'primary' },
    ],
  });
  if (result !== 'restore' || content == null || !app.docs.includes(doc)) return;
  app.restoreVersion(doc, content);
  toast(t('hist.restored'));
}
