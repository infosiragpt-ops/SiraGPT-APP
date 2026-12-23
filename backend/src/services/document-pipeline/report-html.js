'use strict';

// A self-contained, printable report. All user-supplied values are text.
// Links only target sections generated here. Never convert a reference,
// a model answer or an example snippet into executable markup.
const STYLE = `
:root{color-scheme:light;--ink:#172438;--sub:#50617a;--rule:#dbe3ef;--brand:#1454bd}
*{box-sizing:border-box}html{scroll-padding-top:3rem}
body{margin:0;color:var(--ink);background:#f3f6fb;font:16px/1.67 system-ui,sans-serif;overflow-wrap:anywhere}
a:focus-visible,[tabindex="0"]:focus-visible{outline:3px solid var(--brand);outline-offset:3px}
main{max-width:57rem;margin:2.6rem auto;background:#fff;border:1px solid var(--rule);border-radius:1rem;padding:clamp(1.3rem,6vw,4.8rem)}
header{border-top:4px solid var(--brand);padding-top:2rem}
h1,h2,h3{line-height:1.18;text-wrap:balance;break-after:avoid}
h1{font:600 clamp(2.15rem,4.7vw,3.6rem)/1.09 Georgia,serif;letter-spacing:-.035em;margin:.05em 0 .7em}
h2{font-size:1.45rem;letter-spacing:-.02em;margin:0 0 .85rem}h3{font-size:1.1rem}
nav{display:flex;flex-wrap:wrap;gap:.25rem 1.35rem;margin:.6rem 0 1.9rem}
a{color:var(--brand);font-weight:540;font-size:.92rem;text-underline-offset:.24em;text-decoration-thickness:1px}
section{border-top:1px solid var(--rule);padding:1.65rem 0 .3rem}
section:target h2{color:var(--brand)}li+li{margin-top:.36rem}
pre{white-space:pre-wrap;overflow:auto;max-width:100%;padding:1rem;line-height:1.5;background:#f4f7fb;border-radius:.5rem;tab-size:4}
blockquote{margin:1rem 0;padding:.6rem 1.2rem;border-left:3px solid #88b1ef;color:var(--sub)}
.scroll{overflow:auto;margin:1.2rem 0}table{width:100%;border-collapse:collapse;line-height:1.42;font-size:.93rem;font-variant-numeric:tabular-nums}
th,td{min-width:5rem;max-width:32rem;overflow-wrap:break-word;padding:.75rem;text-align:left;vertical-align:top;border-bottom:1px solid var(--rule);white-space:pre-wrap}
th{background:#e8f0ff;color:#123f88}tr:nth-child(even){background:#f7f9fc}tr{break-inside:avoid}
footer{border-top:1px solid var(--rule);padding-top:1rem;margin-top:1.5rem}
@media(max-width:60rem){main{margin:0;border:0;border-radius:0}}
@media print{pre{white-space:pre-wrap;overflow:visible}body{font-size:11pt;background:#fff}main{max-width:none;padding:0;border:0;margin:0}.scroll{overflow:visible}th,td{min-width:0;overflow-wrap:anywhere;padding:.4em}table{table-layout:fixed}footer,nav{display:none}}
`;

const escape = value => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
  .replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function renderBlock(block) {
  if (block.type === 'code') return '<pre tabindex="0"><code>' + escape(block.text) + '</code></pre>';
  if (block.type === 'table') {
    const headers = block.headers.map(cell => '<th scope="col">' + escape(cell) + '</th>').join('');
    const rows = block.rows.map(row => '<tr>' + row.map(cell => '<td>' + escape(cell) + '</td>').join('') + '</tr>').join('');
    return '<div class="scroll" tabindex="0"><table><thead><tr>' + headers + '</tr></thead><tbody>' + rows + '</tbody></table></div>';
  }
  const tag = block.type === 'heading' ? 'h3' : block.type === 'note' ? 'blockquote' : 'p';
  return '<' + tag + '>' + escape(block.text) + '</' + tag + '>';
}

function renderSections(blocks) {
  let list = false;
  let content = '';
  for (const block of blocks) {
    if (block.type === 'bullet') {
      if (!list) content += '<ul>';
      list = true;
      content += '<li>' + escape(block.text) + '</li>';
    } else {
      if (list) content += '</ul>';
      list = false;
      content += renderBlock(block);
    }
  }
  return content + (list ? '</ul>' : '');
}

// Use the source's outermost headings as real navigation destinations.
// Deeper headings stay inside their parent. Never derive IDs from text.
function sourceSections(blocks) {
  if (!blocks.length) return [];
  const level = blocks.reduce((min, b) => b.type === 'heading' ? Math.min(min, b.level) : min, Infinity);
  const sections = [];
  let current = { heading: 'Contenido', blocks: [] };
  for (const block of blocks) {
    if (block.type === 'heading' && block.level === level) {
      if (current.blocks.length || current.fromHeading) sections.push(current);
      current = { heading: block.text, blocks: [], fromHeading: true };
    } else current.blocks.push(block);
  }
  sections.push(current);
  return sections;
}

function renderReportHtml(title, sections, draft = false) {
  const nav = sections.map((s, i) => '<a href="#s' + i + '">' + escape(s.heading) + '</a>').join('');
  const body = sections.map((s, i) => '<section id="s' + i + '" tabindex="-1"><h2>' + escape(s.heading) + '</h2>'
    + renderSections(s.blocks) + '</section>').join('\n');
  return '<!doctype html><html lang="es"><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width, initial-scale=1">'
    + '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'">'
    + '<title>' + escape(title) + '</title><style>' + STYLE + '</style></head><body>'
    + '<main id="inicio" tabindex="-1"><header>' + (draft ? '<p>Plantilla para completar</p>' : '') + '<h1>' + escape(title) + '</h1>'
    + (sections.length > 1 ? '<nav aria-label="Índice">' + nav + '</nav>' : '') + '</header>'
    + body + '<footer><a href="#inicio">Volver al inicio</a></footer></main></body></html>';
}

module.exports = { renderReportHtml, sourceSections };
