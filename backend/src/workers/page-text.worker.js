'use strict';

// Reads one web page away from the thread that answers people (services/web/page-text.js).

const { parentPort, workerData } = require('node:worker_threads');

const compact = (text) => text.replace(/\n{3,}/g, '\n\n').trim();

function openPage(html, options) {
  const { JSDOM } = require('jsdom');
  const { quietVirtualConsole } = require('../utils/jsdom-quiet');
  return new JSDOM(html, { ...options, virtualConsole: quietVirtualConsole() });
}

function toMarkdown(html, options, remove = []) {
  const TurndownService = require('turndown');
  const turndown = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', ...options });
  turndown.remove(remove);
  return compact(turndown.turndown(html));
}

const READERS = {
  /** Everything that the page says, without looking for its article: { title, text }. */
  everything(html) {
    try {
      const $ = require('cheerio').load(html);
      $('script, style, noscript, template, svg, iframe').remove();
      return { title: $('title').first().text().trim() || null, text: compact($('body').text().replace(/[ \t]+/g, ' ')) };
    } catch {
      return { title: null, text: html.replace(/<[^<>]*>/g, ' ').replace(/\s+/g, ' ').trim() };
    }
  },

  /** The article of the page, or everything that it says: { title, text }. */
  article(html, url) {
    try {
      const { Readability } = require('@mozilla/readability');
      const article = new Readability(openPage(html, { url }).window.document).parse();
      const text = article?.content && toMarkdown(article.content);
      if (text) return { title: article.title || null, text };
    } catch { /* everything that it says */ }
    return READERS.everything(html);
  },

  /** The same for read_url, with its author: { title, byline, text, readable }. */
  markdown(html, url) {
    const { Readability, isProbablyReaderable } = require('@mozilla/readability');
    // No script of the page runs. The address is for its relative links.
    const doc = openPage(html, { url, contentType: 'text/html', runScripts: 'outside-only', pretendToBeVisual: false }).window.document;
    // A page that is only `<div id="root"/>` has no article to look for.
    let article = null;
    if (isProbablyReaderable(doc)) {
      try { article = new Readability(doc.cloneNode(true), { charThreshold: 200, keepClasses: false }).parse(); } catch { /* its body */ }
    }
    const found = article?.content ? article : null;
    return {
      title: found?.title || doc.title || '',
      byline: found?.byline || '',
      text: toMarkdown(found ? found.content : doc.body?.innerHTML || '', { bulletListMarker: '-', emDelimiter: '_' },
        ['script', 'style', 'iframe', 'noscript', 'svg', 'video', 'audio']),
      readable: Boolean(article),
    };
  },
};

if (parentPort) parentPort.postMessage(READERS[workerData.reader](workerData.html, workerData.url));

module.exports = { READERS };
