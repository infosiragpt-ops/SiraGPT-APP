'use strict';

const fs = require('node:fs');
const path = require('node:path');

// A successful webpack exit alone does not mean that the emitted CSS
// includes the updated workspace. A stale loader cache previously left
// mobile controls white on white. Browser tests also measure the result.
const required = [
  '.sira-workspace .workspace-home', '.studio-chart-plot', '.analysis-panel',
  '[data-apps-shell]', '[data-apps-profile]', '[data-apps-submit]',
  '.studio-pivot-table', '.studio-pivot-fields', '.studio-picture', '.studio-append-table',
  '.sheet-number-status', '.sheet-view-summary', '.studio-text-versions',
];

// Both the initial stage and the active dock use the same bottom spacing
// while typing. A stale bundle can include the former but omit the latter.
function checkKeyboardDock(text) {
  const keyboard = /\.chat-viewport\[data-chat-keyboard=["']?open["']?\]\s+\.chat-composer-dock\s*\{([^}]+)\}/g;
  for (const [, rule] of text.matchAll(keyboard)) {
    if (/padding-bottom\s*:\s*calc\(\s*0?\.375rem\s*\+\s*var\(--chat-mobile-bottom-clearance\b/.test(rule)) return;
  }
  throw Error('Missing keyboard clearance for the active chat composer. Rebuild from a clean webpack cache.');
}

function checkStyles(text) {
  checkKeyboardDock(text);
  const missing = required.filter(selector => !text.includes(selector));
  if (missing.length) throw Error('Missing workspace styles ' + missing.join(', ') + '. Rebuild from a clean webpack cache.');
}

if (require.main === module) {
  const root = path.resolve(__dirname, '../../.next/static/css');
  const styles = fs.readdirSync(root, { recursive: true }).filter(file => file.endsWith('.css'))
    .map(file => fs.readFileSync(path.join(root, file), 'utf8')).join('\n');
  checkStyles(styles);
}

module.exports = { checkStyles, checkKeyboardDock };
