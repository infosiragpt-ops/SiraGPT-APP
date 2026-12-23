'use strict';

const { readTable } = require('./markdown-table');

function parseSourceContentBlocks(sourceContent = '') {
  const lines = String(sourceContent || '').replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let paragraph = [];
  const flush = () => {
    if (paragraph.length) blocks.push({ type: 'paragraph', text: paragraph.join(' ') });
    paragraph = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) { flush(); continue; }
    const fence = /^(\x60{3,}|~{3,})[^~\x60]*$/.exec(line);
    if (fence) {
      flush();
      const mark = fence[1];
      const body = [];
      while (++i < lines.length) {
        const part = lines[i].trim();
        if (part.startsWith(mark) && !part.split('').some(ch => ch !== mark[0])) break;
        body.push(lines[i]);
      }
      // Leave an unmatched opening fence visible for further editing.
      if (i === lines.length) body.unshift(line);
      blocks.push({ type: 'code', text: body.join('\n') });
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.+)$/);
    const bullet = line.match(/^[-*]\s+(.+)$/);
    const numbered = /^\d+[.)]\s+\S/.test(line);
    if (heading || bullet || numbered) {
      flush();
      if (heading) blocks.push({ type: 'heading', level: Math.min(3, heading[1].length), text: heading[2].trim() });
      else if (bullet) blocks.push({ type: 'bullet', text: bullet[1].trim() });
      else blocks.push({ type: 'numbered', text: line });
      continue;
    }
    const table = readTable(lines, i);
    if (table) {
      flush();
      blocks.push(table.block);
      i = table.end - 1;
    } else paragraph.push(line);
  }
  flush();
  return blocks;
}

function sourceBody(plan) {
  const blocks = parseSourceContentBlocks(plan.sourceContent);
  // The cover already renders this exact title. Never remove a later
  // heading, including one that happens to repeat the title.
  if (blocks[0]?.type === 'heading' && blocks[0].text === plan.title) blocks.shift();
  return blocks;
}

module.exports = { parseSourceContentBlocks, sourceBody };
