import DOMPurify from 'dompurify';
import MarkdownIt from 'markdown-it';
import taskLists from 'markdown-it-task-lists';

const mdi = new MarkdownIt({ html: true, linkify: true }).use(taskLists, { label: true });

export function renderMarkdown(src: string): string {
  return DOMPurify.sanitize(mdi.render(src), { ADD_ATTR: ['target'] });
}

/** Vykreslí Markdown uvnitř jednoho řádku (tučné, odkazy, kód…), např. pro buňku tabulky. */
export function renderInline(src: string): string {
  return DOMPurify.sanitize(mdi.renderInline(src));
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

export function renderPlain(src: string): string {
  return `<pre class="plain">${escapeHtml(src)}</pre>`;
}

const EXPORT_CSS = `
:root{color-scheme:light dark}
body{font:17px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;max-width:760px;margin:48px auto;padding:0 24px;color:#22201d;background:#fff}
h1,h2,h3,h4{line-height:1.25;margin:1.6em 0 .5em}h1{font-size:2em}h2{font-size:1.5em}h3{font-size:1.2em}
a{color:#b4511a}code,pre{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.9em}
code{background:rgba(127,127,127,.15);padding:.1em .35em;border-radius:4px}
pre{background:rgba(127,127,127,.12);padding:14px 16px;border-radius:8px;overflow:auto}pre code{background:none;padding:0}
pre.plain{background:none;padding:0;white-space:pre-wrap;font-size:1em}
blockquote{margin:1em 0;padding:.1em 1em;border-left:3px solid #d9a27c;color:#6b645c}
table{border-collapse:collapse}th,td{border:1px solid rgba(127,127,127,.35);padding:6px 12px;text-align:left}
hr{border:0;border-top:1px solid rgba(127,127,127,.35);margin:2em 0}img{max-width:100%}
ul.contains-task-list{list-style:none;padding-left:.4em}
@media (prefers-color-scheme:dark){body{background:#1c1b1a;color:#e8e4de}a{color:#f0935a}blockquote{color:#a39c92}}
`;

export function exportHtml(title: string, bodyHtml: string, lang: string): string {
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${EXPORT_CSS}</style>
</head>
<body>
${bodyHtml}
</body>
</html>
`;
}
