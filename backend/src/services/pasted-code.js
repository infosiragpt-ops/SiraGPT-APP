'use strict';

/**
 * Code that somebody pastes in a message without fences. Its lines are what
 * the message is about, never what it says: «return oz * 28.35» orders
 * nothing. The page reads messages with it too.
 */

const LONGEST_LINE = 400; // of a longer one, its beginning tells

// A line that is code whatever comes around it.
const IS_CODE = [
  /^\s*(?:async\s+)?def\s+\w+\s*\(/, /^\s*class\s+\w+\s*(?:\([^)]*\)|extends\s+\w+)?\s*[:{]/,
  /^\s*from\s+[\w.]+\s+import\s+\S/, /^\s*import\s+(?:[\w.]+(?:\s*,\s*[\w.]+)*(?:\s+as\s+\w+)?|[\w*{}\s,]+\s+from\s+['"][^'"]+['"]);?\s*$/,
  /^\s*(?:export\s+|default\s+|async\s+)*function\s*\*?\s*\w*\s*\(/, /^\s*(?:export\s+)?(?:const|let|var)\s+[\w$[\]{}\s,:]+=/, /^\s*#include\s*[<"]/,
  /^\s*(?:public|private|protected)\s+(?:static\s+)?[\w<>[\]]+\s+\w+\s*[(={;]/, /^\s*(?:for|while|with|if|elif)\s+[^:]*[()=<>[\].'"][^:]*:\s*(?:#.*)?$/, /^\s*for\s+\w+(?:\s*,\s*\w+)*\s+in\s+\S+.*:\s*$/,
  /^\s*(?:for|while|if|switch)\s*\([^)]*\)\s*\{?\s*$/, /^\s*(?:print|console\.\w+|System\.out\.\w+|printf|echo)\s*\(/, /^\s*(?:>>>|\$)\s+\S/, /^\s*#!\//,
  /^\s*SELECT\s.*\sFROM\s/i, /^\s*(?:INSERT\s+INTO|DELETE\s+FROM|CREATE\s+(?:TABLE|VIEW|INDEX)|ALTER\s+TABLE)\s+\w/i, /^\s*UPDATE\s+\w+\s+SET\s/i,
  /^\s*\{%.*%\}/, /^\s*<(?:!doctype|html|head|body|div|span|script|style|button|form|input|table|svg|section|main|ul|ol|a|p|h[1-6])\b[^>]*>/i,
];
// One that is code next to another.
const CAN_BE_CODE = [
  /^\s*(?:else|try|finally)\s*:\s*$/, /^\s*except\b[^:]*:\s*$/, /^\s*(?:return|assert|raise|yield|await|throw|break|continue|pass)\b/, /^\s*@\w[\w.]*(?:\(.*\))?\s*$/,
  /^\s*[A-Za-z_$][\w$.]*(?:\[[^\]]*\])*\s*(?:[+\-*/%|&^]|\*\*|\/\/)?=\s*[^=\s]/, /^\s*[A-Za-z_$][\w$.]*\([^)]*\)\s*;?\s*$/, /^\s*[})\]]+[;,)]*\s*$/, /[{;]\s*$/, /^\s*(?:\/\/|#)\s*\S/, /^\s*<\/?[a-z][\w-]*\b[^>]*>/i, /^(?: {2,}|\t)\s*\S/,
];
const some = (patterns, line) => patterns.some((pattern) => pattern.test(line));

/**
 * @param {string} text
 * @returns {{ code: string, rest: string }} the lines of code that are pasted
 *   bare, and the message without them
 */
function splitPastedCode(text) {
  const lines = String(text || '').split('\n');
  if (lines.length < 2) return { code: '', rest: String(text || '') };
  const read = lines.map((line) => line.slice(0, LONGEST_LINE));
  const kinds = read.map((line) => (!line.trim() ? 'blank' : some(IS_CODE, line) ? 'code' : some(CAN_BE_CODE, line) ? 'maybe' : 'words'));
  const code = [];
  const rest = [];
  for (let from = 0; from < lines.length;) {
    if (kinds[from] === 'words' || kinds[from] === 'blank') { rest.push(lines[from]); from += 1; continue; }
    let to = from;
    while (to < lines.length && kinds[to] !== 'words') to += 1;
    while (kinds[to - 1] === 'blank') to -= 1;
    const block = kinds.slice(from, to).filter((kind) => kind !== 'blank');
    if (block.includes('code') || block.length > 2) { code.push(...lines.slice(from, to)); rest.push(' «» '); } else rest.push(...lines.slice(from, to));
    from = to;
  }
  return { code: code.join('\n'), rest: rest.join('\n') };
}

module.exports = { splitPastedCode };
