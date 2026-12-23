'use strict';

// Observe the SAME Chrome as the VNC panel. No input values or credentials
// are read. Coordinates let text-only models operate ordinary forms too.
const { resolveOrchConfig, orchFetch } = require('./orch-client');
const { rewriteCdpWs } = require('./cdp-client');

// One Chrome relaunch per desktop per cooldown: the browser poll runs every
// 4 s and must not turn a dead desktop into a relaunch storm.
const chromeRecoveryBySession = new Map();
const CHROME_RECOVERY_COOLDOWN_MS = 20_000;
const CHROME_RECOVERY_WAIT_MS = 8000;
const MAX_RECOVERY_SESSIONS = 1000;
let recoveryTimer;

function expireRecoveries(now) {
  for (const [id, until] of chromeRecoveryBySession) {
    if (until <= now) chromeRecoveryBySession.delete(id);
  }
}

// One unref'ed timer for all cooldowns, including desktops that never poll
// again. Never evict an active cooldown to make room for another relaunch.
function scheduleRecoveryExpiry() {
  if (recoveryTimer || !chromeRecoveryBySession.size) return;
  const next = Math.min(...chromeRecoveryBySession.values());
  recoveryTimer = setTimeout(() => {
    recoveryTimer = null;
    expireRecoveries(Date.now());
    scheduleRecoveryExpiry();
  }, Math.max(1, next - Date.now()));
  recoveryTimer.unref?.();
}

// Target.getTargets is an unordered inventory. Keep only opaque IDs so a poll
// or a newly opened tab cannot shuffle the strip. Bound retained state even
// when desktops disappear without an explicit close callback.
const tabOrderBySession = new Map();
const TAB_ORDER_IDLE_MS = 30 * 60_000;
const MAX_TAB_ORDER_SESSIONS = 128;
const MAX_TAB_ORDER_IDS = 1024;

function stableTabOrder(session, tabs) {
  const now = Date.now();
  for (const [id, entry] of tabOrderBySession) {
    if (now - entry.lastSeen >= TAB_ORDER_IDLE_MS) tabOrderBySession.delete(id);
  }
  const previous = tabOrderBySession.get(session.sessionId);
  tabOrderBySession.delete(session.sessionId);
  if (!tabs.length) return tabs;
  // Do not retain an unbounded inventory. Large desktops still get a stable
  // order on every poll and every tab remains visible.
  if (tabs.length > MAX_TAB_ORDER_IDS) return tabs.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const remaining = new Map(tabs.map(tab => [tab.id, tab]));
  const ordered = [];
  for (const id of previous?.ids || []) {
    const tab = remaining.get(id);
    if (tab) { ordered.push(tab); remaining.delete(id); }
  }
  ordered.push(...remaining.values());
  tabOrderBySession.set(session.sessionId, { ids: ordered.map(tab => tab.id), lastSeen: now });
  while (tabOrderBySession.size > MAX_TAB_ORDER_SESSIONS) tabOrderBySession.delete(tabOrderBySession.keys().next().value);
  return ordered;
}

function unavailableError(code, message, cause) {
  const error = new Error(code);
  error.code = code;
  error.status = code === 'desktop_unavailable' ? 503 : 502;
  error.publicMessage = message;
  if (cause) error.cause = cause;
  return error;
}

async function cdpVersion(base, headers, signal) {
  const response = await fetch(`${base}/json/version`, {
    headers, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error(`cdp_http_${response.status}`);
  return response.json();
}

// CDP is unreachable (Chrome closed by the user, crashed under load). Relaunch
// Chrome inside the SAME desktop with the DevTools port and wait for the port
// to answer. A desktop whose container is gone cannot be repaired from here:
// that is `desktop_unavailable`, and the panel asks the user to reopen it.
async function recoverLiveChrome(session, env, base, headers, signal, cause) {
  const now = Date.now();
  expireRecoveries(now);
  if (chromeRecoveryBySession.has(session.sessionId) || chromeRecoveryBySession.size >= MAX_RECOVERY_SESSIONS) {
    throw unavailableError('browser_observation_unavailable', 'El navegador de la computadora no responde. Inténtalo de nuevo en unos segundos.', cause);
  }
  chromeRecoveryBySession.set(session.sessionId, now + CHROME_RECOVERY_COOLDOWN_MS);
  scheduleRecoveryExpiry();
  try {
    const { dockerExec } = require('./persistent');
    const { chromeMaximizeOrLaunch } = require('./chrome-desktop-flags');
    await dockerExec(session, chromeMaximizeOrLaunch({ xdotool: 'xdotool' }), { signal, timeoutMs: 12_000 });
  } catch (error) {
    const detail = `${error && error.message} ${error && error.stderr}`;
    if (/No such container|is not running|Cannot connect to the Docker daemon|not found|container_missing/i.test(detail)) {
      throw unavailableError('desktop_unavailable', 'El escritorio de esta conversación no está disponible. Vuelve a abrir la computadora e inténtalo de nuevo.', error);
    }
    throw unavailableError('browser_observation_unavailable', 'No se pudo reabrir el navegador de la computadora. Vuelve a abrir la computadora e inténtalo de nuevo.', error);
  }
  const { setTimeout: sleep } = require('node:timers/promises');
  const deadline = Date.now() + CHROME_RECOVERY_WAIT_MS;
  let lastError = cause;
  for (;;) {
    signal?.throwIfAborted();
    try { return await cdpVersion(base, headers, signal); } catch (error) { lastError = error; }
    if (Date.now() >= deadline) break;
    await sleep(500, undefined, signal ? { signal } : undefined);
  }
  throw unavailableError('browser_observation_unavailable', 'El navegador de la computadora no responde. Vuelve a abrir la computadora e inténtalo de nuevo.', lastError);
}

async function connectLiveBrowser(session, env, signal, { recover = true } = {}) {
  const cfg = resolveOrchConfig(env);
  const base = `${cfg.url}/sessions/${encodeURIComponent(session.sessionId)}/cdp`;
  const headers = cfg.secret ? { Authorization: `Bearer ${cfg.secret}` } : {};
  let version;
  try {
    version = await cdpVersion(base, headers, signal);
  } catch (cause) {
    if (signal?.aborted || !recover) throw cause;
    version = await recoverLiveChrome(session, env, base, headers, signal, cause);
  }
  const { chromium } = require('playwright');
  const browser = await chromium.connectOverCDP(rewriteCdpWs(version.webSocketDebuggerUrl, base), { headers, timeout: 8000, noDefaults: true });
  if (signal?.aborted) { await browser.close().catch(() => {}); signal.throwIfAborted(); }
  return browser;
}

async function withLiveBrowser(session, env, signal, run, options) {
  signal = signal ? AbortSignal.any([signal, AbortSignal.timeout(25000)]) : AbortSignal.timeout(25000);
  signal.throwIfAborted();
  touchViewportLease(session);
  const browser = await connectLiveBrowser(session, env, signal, options);
  const disconnect = () => { void browser.close().catch(() => {}); };
  signal?.addEventListener('abort', disconnect, { once: true });
  try {
    signal?.throwIfAborted();
    return await run(browser);
  } finally {
    signal?.removeEventListener('abort', disconnect);
    // Disconnect CDP; never destroy the user's persistent browser.
    await browser.close().catch(() => {});
    touchViewportLease(session);
  }
}

function browserError(code, status = 400) {
  const error = new Error(code);
  error.code = code;
  error.status = status;
  error.publicMessage = code === 'browser_tab_missing'
    ? 'La pestaña ya no está disponible. Selecciona otra pestaña.'
    : 'No se pudo completar la acción del navegador. Vuelve a intentarlo.';
  return error;
}

function validateTabId(tabId, required = false) {
  if (tabId === undefined && !required) return;
  if (typeof tabId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(tabId)) throw browserError('browser_action_invalid');
}

async function targetId(page) {
  const cdp = await page.context().newCDPSession(page);
  try { return (await cdp.send('Target.getTargetInfo')).targetInfo.targetId; }
  finally { await cdp.detach().catch(() => {}); }
}

async function selectPage(browser, tabId, createPage = false) {
  const pages = browser.contexts().flatMap(context => context.pages());
  if (tabId !== undefined) {
    validateTabId(tabId, true);
    for (const page of pages) if (await targetId(page) === tabId) return page;
    // Never redirect a stale/foreign target to another tab in this session.
    throw browserError('browser_tab_missing', 404);
  }
  // CDP attachment must preserve native focus. A background Chrome window can
  // have a visible tab without document focus; the focused window takes priority.
  // Read the current document directly, avoiding BFCache utility-context state.
  let visiblePage;
  for (const page of pages) {
    const cdp = await page.context().newCDPSession(page);
    try {
      const data = await cdp.send('Runtime.evaluate', {
        expression: '({ focused: document.hasFocus(), visible: document.visibilityState === "visible" })',
        returnByValue: true,
      });
      const state = data?.result?.value;
      if (data?.exceptionDetails || typeof state?.focused !== 'boolean' || typeof state?.visible !== 'boolean') {
        throw browserError('browser_document_unavailable', 502);
      }
      if (state.focused) return page;
      if (state.visible && !visiblePage) visiblePage = page;
    } finally { await cdp.detach().catch(() => {}); }
  }
  if (visiblePage) return visiblePage;
  if (pages[0]) return pages[0];
  if (createPage && browser.contexts()[0]) return browser.contexts()[0].newPage();
  return null;
}

async function withLivePage(session, env, signal, run, { createPage = false, tabId, recover = true } = {}) {
  validateTabId(tabId);
  return withLiveBrowser(session, env, signal, async browser => {
    const page = await selectPage(browser, tabId, createPage);
    if (!page) throw new Error('browser_page_missing');
    return run(page);
  }, { recover });
}

// Native Chromium input can change tabs outside our command queue. Bind both
// ends of a read to the same foreground document, including same-URL reloads.
// Neither focus nor navigate. Only the URL or search result leaves the guard.
async function readFocusedDocument(page, signal, read) {
  const cdp = await page.context().newCDPSession(page);
  const snapshot = async () => {
    signal.throwIfAborted();
    const data = await cdp.send('Runtime.evaluate', {
      expression: 'document.visibilityState === "visible" && document.hasFocus() && document.readyState !== "loading" ? [location.href, performance.timeOrigin] : null',
      returnByValue: true,
    });
    signal.throwIfAborted();
    const value = data?.result?.value;
    if (data?.exceptionDetails || !Array.isArray(value) || typeof value[0] !== 'string' || !Number.isFinite(value[1])) return null;
    return value;
  };
  try {
    const before = await snapshot();
    if (!before) return null;
    const result = read ? await read() : before[0];
    if (!result) return null;
    const after = await snapshot();
    return after && before[0] === after[0] && before[1] === after[1] ? result : null;
  } finally { await cdp.detach().catch(() => {}); }
}

async function activePageAddress(session, tabId, env = process.env, signal) {
  validateTabId(tabId, true);
  signal = signal ? AbortSignal.any([signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000);
  return readInBrowserOrder(session, signal, () => withLivePage(session, env, signal,
    page => readFocusedDocument(page, signal), { tabId, recover: false }));
}

async function findActiveText(session, input, signal, paused, env = process.env) {
  const { validSearch, findOnPage } = require('./find-in-page');
  if (!validSearch(input)) throw browserError('browser_action_invalid');
  signal = signal ? AbortSignal.any([signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000);
  return readInBrowserOrder(session, signal, async () => {
    if (paused()) return null;
    requireConfirmedViewport(session);
    const result = await withLivePage(session, env, signal, page => readFocusedDocument(page, signal,
      () => paused() ? null : findOnPage(page, input, signal, paused)), { tabId: input.tabId, recover: false });
    return paused() ? null : result;
  });
}

// Only presentation changes are retained, never browsing content or credentials.
// Session commands are serialized so repeated present/restore cannot overwrite
// the original window bounds. Read-only inventories do not create a session/tab.
const presentationBySession = new Map();
const viewportBySession = new Map();
const pendingBySession = new Map();
// Emulation belongs to its CDP session: detaching it immediately restores the
// native desktop size. A dedicated connection owns only these overrides, so
// cancelling a short-lived observation cannot tear down the visible viewport.
const viewportLeases = new Map();
const VIEWPORT_IDLE_MS = 5 * 60_000;
const MAX_VIEWPORT_TARGETS = 128;

// Chromium can open its own tabs. Keep every one visible and closable, but
// do not create a tab that the embedded viewport cannot subsequently own.
function canCreateTab(session, count) {
  return count < MAX_VIEWPORT_TARGETS && (viewportLeases.get(session.sessionId)?.targets.size || 0) < MAX_VIEWPORT_TARGETS;
}

function tabCapacityError() {
  const error = browserError('browser_presentation_capacity', 503);
  error.publicMessage = 'Se alcanzó el límite de pestañas. Cierra una para abrir otra.';
  return error;
}

async function requireTargetCapacity(session, page) {
  const targets = viewportLeases.get(session.sessionId)?.targets;
  if (targets && targets.size >= MAX_VIEWPORT_TARGETS && !targets.has(await targetId(page))) throw tabCapacityError();
}

function invalidateViewport(session) {
  const viewport = viewportBySession.get(session.sessionId);
  if (viewport) viewport.confirmed = false;
}

function touchViewportLease(session) {
  const lease = viewportLeases.get(session.sessionId);
  if (!lease || lease.closed) return;
  clearTimeout(lease.timer);
  const timer = setTimeout(() => {
    void inBrowserOrder(session, undefined, async () => {
      if (viewportLeases.get(session.sessionId) !== lease || lease.timer !== timer) return;
      const signal = AbortSignal.timeout(25000);
      try {
        await withLiveBrowser(session, lease.env, signal, browser => restorePresentation(session, browser, lease.env, signal));
      } catch (_) {
        // A partial restore must remain explicitly repairable. Release sockets,
        // but retain the original bounds and unconfirmed framebuffer state.
        invalidateViewport(session);
        await releaseViewportLease(session, false);
      }
    }).catch(() => {});
  }, VIEWPORT_IDLE_MS);
  lease.timer = timer;
  timer.unref?.();
}

function viewportOperation(session, lease, signal, run) {
  signal = signal || AbortSignal.timeout(25000);
  return new Promise((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener('abort', abort);
      invalidateViewport(session);
      // Only a cancelled mutation closes this dedicated connection. Closing it
      // also interrupts an unresponsive renderer's pending CDP commands.
      void lease.browser.close().catch(() => {});
      reject(browserError('browser_viewport_failed', 502));
    };
    if (signal.aborted) { abort(); return; }
    signal.addEventListener('abort', abort, { once: true });
    Promise.resolve().then(run).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

async function releaseViewportLease(session, clear = true, signal = AbortSignal.timeout(25000)) {
  const lease = viewportLeases.get(session.sessionId);
  if (!lease) return;
  lease.closed = true;
  clearTimeout(lease.timer);
  viewportLeases.delete(session.sessionId);
  lease.browser.off('disconnected', lease.onDisconnect);
  let failed = false;
  for (const entry of lease.targets.values()) {
    entry.page.off('close', entry.onClose);
    if (clear) await viewportOperation(session, lease, signal, () => entry.cdp.send('Emulation.clearDeviceMetricsOverride')).catch(() => { failed = true; });
  }
  lease.targets.clear();
  // Closing the owner connection detaches all target sessions, even when a
  // renderer no longer acknowledges individual detach/clear commands.
  await lease.browser.close().catch(() => { failed = true; });
  if (failed && clear) throw browserError('browser_viewport_failed', 502);
}

async function viewportLease(session, env, signal) {
  let lease = viewportLeases.get(session.sessionId);
  if (lease) return lease;
  if (viewportLeases.size >= 1000) throw browserError('browser_presentation_capacity', 503);
  const browser = await connectLiveBrowser(session, env, signal);
  lease = { browser, targets: new Map(), env, closed: false, timer: null };
  lease.onDisconnect = () => {
    if (lease.closed) return;
    lease.closed = true;
    clearTimeout(lease.timer);
    for (const entry of lease.targets.values()) entry.page.off('close', entry.onClose);
    lease.targets.clear();
    if (viewportLeases.get(session.sessionId) === lease) {
      viewportLeases.delete(session.sessionId);
      invalidateViewport(session);
    }
  };
  browser.on('disconnected', lease.onDisconnect);
  viewportLeases.set(session.sessionId, lease);
  touchViewportLease(session);
  return lease;
}
const BROWSER_ACTIONS = new Set([
  'browser_tab_create', 'browser_tab_select', 'browser_tab_close',
  'browser_back', 'browser_forward', 'browser_reload', 'browser_present', 'browser_restore', 'browser_resize',
]);

function validateBrowserAction(action) {
  if (!action || !BROWSER_ACTIONS.has(action.type)) throw browserError('browser_action_invalid');
  validateTabId(action.tabId, action.type === 'browser_tab_select' || action.type === 'browser_tab_close');
  if (action.type === 'browser_resize' && (!Number.isInteger(action.width) || !Number.isInteger(action.height)
    || action.width < 32 || action.height < 32 || action.width > 1920 || action.height > 1080)) throw browserError('browser_action_invalid');
}

async function inBrowserOrder(session, signal, run) {
  const key = session.sessionId;
  const previous = pendingBySession.get(key) || Promise.resolve();
  const next = previous.catch(() => {}).then(() => { signal?.throwIfAborted(); return run(); });
  pendingBySession.set(key, next);
  try { return await next; }
  finally { if (pendingBySession.get(key) === next) pendingBySession.delete(key); }
}

// Cancel only the reader's wait. Keep the queue barrier until the real work
// settles so later commands cannot overtake a preceding CDP operation.
function readInBrowserOrder(session, signal, run) {
  signal.throwIfAborted();
  const observation = inBrowserOrder(session, signal, run);
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    observation.then(value => signal.aborted ? reject(signal.reason) : resolve(value), reject)
      .finally(() => signal.removeEventListener('abort', abort));
  });
}

async function presentPage(session, page) {
  const cdp = await page.context().newCDPSession(page);
  try {
    const id = (await cdp.send('Target.getTargetInfo')).targetInfo.targetId;
    const { windowId, bounds } = await cdp.send('Browser.getWindowForTarget', { targetId: id });
    let windows = presentationBySession.get(session.sessionId);
    if (!windows) {
      // Refuse additional retained state rather than evicting an active user's
      // restoration data. Closed panels release their entries via restore.
      if (presentationBySession.size >= 1000) throw browserError('browser_presentation_capacity', 503);
      windows = new Map();
      presentationBySession.set(session.sessionId, windows);
    }
    if (!windows.has(windowId)) windows.set(windowId, { ...bounds });
    if (bounds.windowState !== 'fullscreen') {
      await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'fullscreen' } });
    }
  } finally { await cdp.detach().catch(() => {}); }
}

async function setPageViewport(session, page, viewport, env, signal) {
  const lease = await viewportLease(session, env, signal);
  try {
    await viewportOperation(session, lease, signal, async () => {
      const id = await targetId(page);
      let entry = lease.targets.get(id);
      const attachTarget = async () => {
        if (!lease.targets.has(id) && lease.targets.size >= MAX_VIEWPORT_TARGETS) throw tabCapacityError();
        const ownedPage = await selectPage(lease.browser, id);
        if (!ownedPage) throw browserError('browser_tab_missing', 404);
        const cdp = await ownedPage.context().newCDPSession(ownedPage);
        const nextEntry = { cdp, page: ownedPage, onClose: null };
        nextEntry.onClose = () => {
          if (lease.targets.get(id) === nextEntry) lease.targets.delete(id);
          void cdp.detach().catch(() => {});
        };
        ownedPage.once('close', nextEntry.onClose);
        lease.targets.set(id, nextEntry);
        return nextEntry;
      };
      if (!entry) entry = await attachTarget();
      try {
        await entry.cdp.send('Emulation.setDeviceMetricsOverride', { ...viewport, deviceScaleFactor: 1, mobile: false });
      } catch (err) {
        if (lease.closed || signal?.aborted) throw err;
        entry.page?.off?.('close', entry.onClose);
        lease.targets.delete(id);
        void entry.cdp.detach().catch(() => {});
        entry = await attachTarget();
        await entry.cdp.send('Emulation.setDeviceMetricsOverride', { ...viewport, deviceScaleFactor: 1, mobile: false });
      }
      signal?.throwIfAborted();
      if (lease.closed) throw browserError('browser_viewport_failed', 502);
      lease.lastTargetId = id;
    });
  } catch (cause) {
    invalidateViewport(session);
    const error = browserError('browser_viewport_failed', 502);
    error.cause = cause;
    throw error;
  }
}

async function clipViewport(session, viewport, env, signal) {
  try {
    const data = await orchFetch('/sessions/' + encodeURIComponent(session.sessionId) + '/agent/action', {
      method: 'POST', env,
      body: viewport ? { type: 'browser_viewport', ...viewport } : { type: 'browser_restore_viewport' },
      fetchImpl: (url, init) => fetch(url, { ...init, signal: signal ? AbortSignal.any([signal, init.signal]) : init.signal }),
    });
    if (data?.ok !== true) throw browserError('browser_viewport_failed', 502);
  } catch (cause) {
    const error = browserError('browser_viewport_failed', 502);
    error.cause = cause;
    throw error;
  }
}

function requireConfirmedViewport(session, allowTabRecovery = false) {
  const viewport = viewportBySession.get(session.sessionId);
  if (viewport && (!viewport.confirmed || (viewport.unmanaged && !allowTabRecovery))) throw browserError('browser_viewport_failed', 502);
}

async function restorePresentation(session, browser, env, signal) {
  if (viewportBySession.has(session.sessionId)) {
    // Clearing Chrome metrics and resetting RFB are one presentation change.
    // A partial restore remains failed, even if Chrome alone now has its old size.
    viewportBySession.get(session.sessionId).confirmed = false;
    await releaseViewportLease(session, true, signal);
    await clipViewport(session, null, env, signal);
    viewportBySession.delete(session.sessionId);
  }
  const saved = presentationBySession.get(session.sessionId);
  if (!saved) return;
  const visited = new Set();
  for (const page of browser.contexts().flatMap(context => context.pages())) {
    const cdp = await page.context().newCDPSession(page);
    try {
      const id = (await cdp.send('Target.getTargetInfo')).targetInfo.targetId;
      const { windowId } = await cdp.send('Browser.getWindowForTarget', { targetId: id });
      if (visited.has(windowId) || !saved.has(windowId)) continue;
      visited.add(windowId);
      const bounds = saved.get(windowId);
      // CDP forbids geometry and a non-normal windowState in the same call.
      const restore = bounds.windowState && bounds.windowState !== 'normal'
        ? { windowState: bounds.windowState } : { ...bounds, windowState: 'normal' };
      if (restore.windowState === 'normal') {
        await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
      }
      await cdp.send('Browser.setWindowBounds', { windowId, bounds: restore });
      saved.delete(windowId);
    } finally { await cdp.detach().catch(() => {}); }
  }
  // Entries for windows closed by the user are no longer restorable.
  presentationBySession.delete(session.sessionId);
}

// A BFCache restore does not emit a new DOMContentLoaded and can leave the
// temporary Playwright connection's utility context waiting for a new document.
// Read only fixed, visible metadata directly from the actual document instead.
async function readPageDocument(cdp) {
  const data = await cdp.send('Runtime.evaluate', {
    expression: '({ title: document.title, url: location.href, readyState: document.readyState, viewport: { width: innerWidth, height: innerHeight } })',
    returnByValue: true,
  });
  const value = data?.result?.value;
  if (data?.exceptionDetails || !value || typeof value.title !== 'string' || typeof value.url !== 'string'
    || !['loading', 'interactive', 'complete'].includes(value.readyState)
    || !Number.isFinite(value.viewport?.width) || !Number.isFinite(value.viewport?.height)) {
    throw browserError('browser_document_unavailable', 502);
  }
  return value;
}

// Chromium can temporarily detach the previous renderer while committing
// back/forward navigation. Only read-only confirmation may tolerate the gap.
// Never retry the history command itself, a closed target or an unknown error.
async function confirmedHistoryEntry(cdp, entryId) {
  try {
    const current = await cdp.send('Page.getNavigationHistory');
    const active = current.entries[current.currentIndex];
    if (active?.id !== entryId) return false;
    const document = await readPageDocument(cdp);
    if (document.readyState === 'loading' || document.url !== active.url) return false;
    const confirmed = await cdp.send('Page.getNavigationHistory');
    const final = confirmed.entries[confirmed.currentIndex];
    return final?.id === entryId && final.url === document.url;
  } catch (error) {
    if (/not attached to an active page|execution context was destroyed|cannot find context with specified id/i.test(error?.message || '')) return false;
    throw error;
  }
}

async function navigateHistory(page, delta, signal) {
  const { setTimeout: delay } = require('node:timers/promises');
  const cdp = await page.context().newCDPSession(page);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
  // Closing this CDP session also rejects a pending protocol command at the
  // existing deadline; it never closes Chrome or repeats the navigation.
  const abort = () => { void cdp.detach().catch(() => {}); };
  deadline.addEventListener('abort', abort, { once: true });
  try {
    deadline.throwIfAborted();
    const history = await cdp.send('Page.getNavigationHistory');
    const entry = history.entries[history.currentIndex + delta];
    if (!entry) return;
    await cdp.send('Page.navigateToHistoryEntry', { entryId: entry.id });
    for (;;) {
      deadline.throwIfAborted();
      if (await confirmedHistoryEntry(cdp, entry.id)) {
        deadline.throwIfAborted();
        return;
      }
      // Confirmation polling only; navigateToHistoryEntry is sent exactly once.
      await delay(25, undefined, { signal: deadline });
    }
  } catch (error) {
    signal.throwIfAborted();
    if (deadline.aborted) throw browserError('browser_history_timeout', 504);
    throw error;
  } finally {
    deadline.removeEventListener('abort', abort);
    await cdp.detach().catch(() => {});
  }
}

// A native navigation can commit between Runtime.evaluate and the history
// sample. Re-read that pair once on conflict. Never retry an action, compare
// a redirect with userTypedURL or treat stale background metadata as current.
async function readInventoryPage(cdp) {
  const newTab = url => /^chrome:\/\/(?:newtab|new-tab-page)\/?$/i.test(url);
  for (let attempt = 0; attempt < 2; attempt++) {
    const document = await readPageDocument(cdp);
    const history = await cdp.send('Page.getNavigationHistory');
    const index = history?.currentIndex;
    const entries = history?.entries;
    if (!Array.isArray(entries) || !Number.isInteger(index) || index < -1 || index >= entries.length) {
      throw browserError('browser_document_unavailable', 502);
    }
    const current = entries[index];
    if (index >= 0 && (!current || typeof current !== 'object' || Array.isArray(current))) {
      throw browserError('browser_document_unavailable', 502);
    }
    if (current?.url == null || current.url === '') {
      // A new page can have no committed native entry. Its live address is
      // still readable, but there is no verified history to traverse yet.
      return { document, canGoBack: false, canGoForward: false };
    }
    if (typeof current.url !== 'string') throw browserError('browser_document_unavailable', 502);
    if (document.url === current.url || (newTab(document.url) && newTab(current.url))) {
      return { document, canGoBack: index > 0, canGoForward: index < entries.length - 1 };
    }
  }
  throw browserError('browser_document_unavailable', 502);
}

async function readBrowserState(session, browser, selected, confirmingViewport = false) {
  if (!confirmingViewport) requireConfirmedViewport(session, true);
  const page = selected || await selectPage(browser);
  const tabs = [];
  let activeTabId = null;
  let canGoBack = false, canGoForward = false, viewport = null, presentation = 'desktop';
  if (page) {
    const cdp = await page.context().newCDPSession(page);
    try {
      activeTabId = (await cdp.send('Target.getTargetInfo')).targetInfo.targetId;
      // Chrome already publishes background tab metadata. Do not attach to and
      // evaluate every background renderer on each inventory poll: a suspended
      // tab must not delay the active browser. The connection is scoped to this
      // chat's Chrome, and only top-level page targets are included.
      const { targetInfos } = await cdp.send('Target.getTargets');
      if (!Array.isArray(targetInfos)) throw browserError('browser_document_unavailable', 502);
      const inventory = await readInventoryPage(cdp);
      const { document } = inventory;
      let activeFound = false;
      for (const target of targetInfos) {
        if (target.type !== 'page' || target.subtype) continue;
        if (typeof target.targetId !== 'string' || typeof target.title !== 'string' || typeof target.url !== 'string') {
          throw browserError('browser_document_unavailable', 502);
        }
        const active = target.targetId === activeTabId;
        activeFound ||= active;
        // The active document is authoritative across redirects and BFCache;
        // TargetInfo can lag behind its URL/title while navigation completes.
        const url = active ? document.url : target.url;
        const rawTitle = (active ? document.title : target.title).slice(0, 300);
        const title = !rawTitle || (/^chrome:\/\/(?:newtab|new-tab-page)\b/i.test(url) && /^new tab$/i.test(rawTitle.trim()))
          ? 'Nueva pestaña' : rawTitle;
        tabs.push({ id: target.targetId, title, url });
      }
      if (!activeFound) throw browserError('browser_tab_missing', 404);
      if (presentationBySession.has(session.sessionId)) {
        const { bounds } = await cdp.send('Browser.getWindowForTarget');
        if (bounds.windowState === 'fullscreen') presentation = 'embedded';
      }
      canGoBack = inventory.canGoBack;
      canGoForward = inventory.canGoForward;
      viewport = document.viewport;
    } finally { await cdp.detach().catch(() => {}); }
  }
  const expected = viewportBySession.get(session.sessionId);
  const lease = viewportLeases.get(session.sessionId);
  if (!confirmingViewport && expected?.confirmed && lease && activeTabId && !lease.targets.has(activeTabId)) {
    // A native popup took focus. Expose its inventory, never its unverified
    // coordinates. Retain the confirmed desktop clip for switching back.
    expected.unmanaged = true;
    viewport = null;
  } else if (expected && (!viewport || viewport.width !== expected.size.width || viewport.height !== expected.size.height || !lease)) {
    expected.confirmed = false;
    throw browserError('browser_viewport_failed', 502);
  } else if (expected) expected.unmanaged = false;
  return { tabs: stableTabOrder(session, tabs), activeTabId, canCreateTab: canCreateTab(session, tabs.length),
    canGoBack, canGoForward, viewport, presentation };
}

async function browserState(session, env = process.env, signal) {
  signal = signal ? AbortSignal.any([signal, AbortSignal.timeout(25000)]) : AbortSignal.timeout(25000);
  // Capture and validate dimensions in the same session order as resize. A
  // delayed inventory must never compare an old document with a newer viewport.
  return readInBrowserOrder(session, signal, () => withLiveBrowser(session, env, signal, browser => readBrowserState(session, browser)));
}

async function browserAction(session, action, env = process.env, signal) {
  validateBrowserAction(action);
  signal = signal ? AbortSignal.any([signal, AbortSignal.timeout(25000)]) : AbortSignal.timeout(25000);
  return inBrowserOrder(session, signal, () => withLiveBrowser(session, env, signal, async browser => {
    let page;
    if (action.type === 'browser_restore') {
      await restorePresentation(session, browser, env, signal);
      return readBrowserState(session, browser);
    }
    // Only an explicit resize or restore may repair an unconfirmed framebuffer.
    // Tab changes must not acknowledge DOM dimensions that RFB never applied.
    if (action.type !== 'browser_resize') requireConfirmedViewport(session, action.type.startsWith('browser_tab_'));
    if (action.type === 'browser_tab_create') {
      const context = browser.contexts()[0];
      if (!context) throw browserError('browser_page_missing', 503);
      const count = browser.contexts().reduce((n, ctx) => n + ctx.pages().length, 0);
      if (!canCreateTab(session, count)) throw tabCapacityError();
      page = await context.newPage();
    } else {
      page = await selectPage(browser, action.tabId, action.type === 'browser_present' || action.type === 'browser_resize');
    }
    if (!page) throw browserError('browser_tab_missing', 404);
    if (action.type === 'browser_tab_close') {
      const active = await selectPage(browser);
      const lease = viewportLeases.get(session.sessionId);
      if (!active || active === page) {
        const pages = browser.contexts().flatMap(context => context.pages());
        // Closing a popup should return to the previously embedded target,
        // even if that was not the first tab in Chromium's inventory.
        const last = lease?.lastTargetId;
        const previous = last && last !== action.tabId && lease.targets.has(last) ? await selectPage(browser, last) : null;
        const next = previous || pages.find(candidate => candidate !== page) || await page.context().newPage();
        // Opening the replacement first keeps the last Chrome window/profile alive.
        await next.bringToFront();
      }
      await page.close();
      // Closing a background tab must preserve the browser's native selection.
      page = await selectPage(browser);
      if (!page) throw browserError('browser_tab_missing', 404);
      if (active !== null && active === page && lease && !lease.targets.has(await targetId(page))) {
        // A background close must not focus, fullscreen or resize a popup.
        return readBrowserState(session, browser, page);
      }
    } else {
      await requireTargetCapacity(session, page);
      await page.bringToFront();
      const options = { waitUntil: 'domcontentloaded', timeout: 15000 };
      if (action.type === 'browser_back' || action.type === 'browser_forward') {
        await navigateHistory(page, action.type === 'browser_back' ? -1 : 1, signal);
      } else if (action.type === 'browser_reload') await page.reload(options);
    }
    if (action.type === 'browser_present' || action.type === 'browser_resize' || presentationBySession.has(session.sessionId)) await presentPage(session, page);
    const previousViewport = viewportBySession.get(session.sessionId);
    if (action.type === 'browser_resize') {
      const viewport = { size: { width: action.width, height: action.height }, confirmed: false };
      // Retain cleanup information before either mutation, but do not expose the
      // requested size as applied until both Chrome and the RFB server accept it.
      viewportBySession.set(session.sessionId, viewport);
      await setPageViewport(session, page, viewport.size, env, signal);
      await clipViewport(session, viewport.size, env, signal);
      const state = await readBrowserState(session, browser, page, true);
      signal.throwIfAborted();
      viewport.confirmed = true;
      return state;
    } else if (previousViewport) await setPageViewport(session, page, previousViewport.size, env, signal);
    return readBrowserState(session, browser, page);
  }));
}

// A short-lived opaque capability joins the login check to the original
// tab, frame and DOM nodes over ONE CDP attachment. Never return page handles,
// form values or the input text to a caller or put them into stored state.
const inputTargets = new WeakMap();

function staleInput() {
  const error = browserError('browser_context_changed', 409);
  error.publicMessage = 'La pestaña o el campo cambió. Observa de nuevo la página antes de continuar.';
  return error;
}

function markInputTarget(page, point, reviewing = false) {
  return page.evaluateHandle(({ point, reviewing }) => {
    const focus = document.activeElement;
    const hit = point && document.elementFromPoint(point.x, point.y);
    const url = location.href;
    const width = innerWidth, height = innerHeight;
    const signature = el => el && JSON.stringify([
      el.tagName, el.id, el.getAttribute('name'), el.getAttribute('type'),
      el.getAttribute('autocomplete'), el.getAttribute('aria-label'), el.getAttribute('aria-labelledby'),
      el.getAttribute('role'), el.getAttribute('placeholder'), el.getAttribute('title'),
      el.getAttribute('href'), el.getAttribute('target'), el.getAttribute('contenteditable'), el.disabled, el.readOnly,
      el.getAttribute('formaction'), el.getAttribute('formmethod'), el.getAttribute('formtarget'),
      el.form?.getAttribute('action'), el.form?.getAttribute('method'), el.form?.getAttribute('target'),
    ]);
    const control = hit?.closest('button,a,[role="button"],[role="link"],input,select,label') || hit;
    // Enter may activate a separate submitter with its own URL, method
    // or target. Include associated buttons outside the form as well.
    const submitter = () => {
      if (!focus?.form || point) return null;
      for (const el of document.querySelectorAll('button:default,input[type=submit]:default,input[type=image]:default')) {
        if (el.form === focus.form) return el;
      }
      return null;
    };
    const submit = submitter();
    const before = [control, focus, hit, submit].map(signature);
    let changed = false;
    const watch = new AbortController();
    if (reviewing) {
      // A person may type or change focus and then return to the same field.
      // Invalidate without inspecting the input's contents.
      const invalidate = () => { changed = true; };
      for (const event of ['input', 'blur', 'pagehide', 'visibilitychange']) {
        window.addEventListener(event, invalidate, { capture: true, signal: watch.signal });
      }
      // A new label or "default" action changes what the person reviewed.
      // Observe changes without collecting values, label text or HTML.
      const observer = new MutationObserver(invalidate);
      const captions = new Set();
      for (const el of [focus, control, submit]) {
        if (!el) continue;
        if (el.matches('button,a,[role="button"],[role="link"],label,input[type=submit],input[type=image]')) {
          captions.add(el);
        }
        for (const label of el.labels || []) captions.add(label);
        for (const id of (el.getAttribute('aria-labelledby') || '').split(/\s+/)) {
          if (id) captions.add(document.getElementById(id));
        }
      }
      for (const node of captions) {
        if (!node) continue;
        observer.observe(node, { subtree: true, childList: true, characterData: true,
          attributeFilter: ['aria-label', 'formaction', 'formmethod', 'formtarget', 'for', 'href', 'title', 'value'] });
      }
      watch.signal.addEventListener('abort', () => observer.disconnect(), { once: true });
      // Fallback when the CDP socket is lost before explicit disposal.
      const timer = window.setTimeout(() => watch.abort(), 125000);
      watch.signal.addEventListener('abort', () => window.clearTimeout(timer), { once: true });
    }
    let inserted = 0;
    const onInput = event => {
      // A cancelled beforeinput or a field length cap must not be
      // reported as a full write. Never read or export an input value.
      if (event.isTrusted && event.target === focus && event.inputType === 'insertText') {
        inserted += event.data?.length || 0;
      }
    };
    const editable = () => {
      if (focus.matches(':disabled,[readonly]') ||
          focus.closest('[aria-disabled="true"],[aria-readonly="true"],[aria-hidden="true"],[inert]') ||
          !focus.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
      if (focus instanceof HTMLInputElement) return ['text', 'search', 'tel', 'email', 'url', 'number'].includes(focus.type);
      return focus instanceof HTMLTextAreaElement || focus.isContentEditable;
    };
    return {
      hit,
      width, height,
      endReview: () => watch.abort(),
      canInput: kind => {
        if (kind !== 'type' && kind !== 'keypress') return true;
        // The focused element inside nested/closed contexts wasn't
        // observed. Leave its keyboard to the person using the panel.
        if (!focus || focus.shadowRoot || focus.localName.includes('-') ||
            focus.matches('iframe,frame,embed,object')) return false;
        return kind === 'keypress' || editable();
      },
      watch: () => window.addEventListener('input', onInput, true),
      finish: () => {
        window.removeEventListener('input', onInput, true);
        return inserted;
      },
      valid: () => !changed && document.visibilityState === 'visible' && document.hasFocus() &&
        location.href === url && innerWidth === width && innerHeight === height &&
        focus?.isConnected && document.activeElement === focus && submitter() === submit &&
        [control, focus, hit, submit].every((el, i) => signature(el) === before[i]) &&
        (!point || (hit?.isConnected && document.elementFromPoint(point.x, point.y) === hit &&
          control?.isConnected && control.contains(hit))),
    };
  }, { point, reviewing });
}

// Keep a single opaque, short-lived reference to the observed renderer per
// desktop. Never hold the browser queue while the person decides, never
// relaunch a closed browser to approve input, and never store typed values.
const reviews = new Map();
const REVIEW_TTL_MS = 90_000;

async function prepareInputTarget(session, action, env, signal) {
  const setup = signal ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000);
  return inBrowserOrder(session, setup, async () => {
    requireConfirmedViewport(session);
    const key = session.sessionId;
    if (!key || reviews.has(key) || reviews.size >= 64) throw staleInput();
    const token = {};
    let browser, mark, timer, closed;
    const dispose = () => {
      if (closed) return closed;
      if (reviews.get(key)?.token === token) reviews.delete(key);
      signal?.removeEventListener('abort', onAbort);
      setup.removeEventListener('abort', onAbort);
      clearTimeout(timer);
      closed = (async () => {
        if (mark) void mark.evaluate(state => state.endReview()).catch(() => {});
        if (browser) await browser.close().catch(() => {});
      })();
      return closed;
    };
    const onAbort = () => { void dispose(); };
    reviews.set(key, { token });
    try {
      browser = await connectLiveBrowser(session, env, setup, { recover: false });
      setup.addEventListener('abort', onAbort, { once: true });
      setup.throwIfAborted();
      const page = await selectPage(browser);
      if (!page) throw staleInput();
      const point = action.type === 'click' ? { x: action.x, y: action.y } : null;
      mark = await markInputTarget(page, point, true);
      const observation = await visiblePageContent(page);
      const bounds = point ? { tabId: await targetId(page),
        ...await mark.evaluate(state => ({ width: state.width, height: state.height })) } : null;
      if (!await mark.evaluate(state => state.valid())) throw staleInput();
      setup.throwIfAborted();
      setup.removeEventListener('abort', onAbort);
      signal?.addEventListener('abort', onAbort, { once: true });
      timer = setTimeout(onAbort, REVIEW_TTL_MS + 30000);
      timer.unref?.();
      reviews.set(key, { token, page, mark, point, type: action.type, expires: Date.now() + REVIEW_TTL_MS });
      return { token, observation, bounds, dispose, ttlMs: REVIEW_TTL_MS };
    } catch (err) {
      await dispose();
      throw err;
    }
  });
}

async function withBrowserInput(session, action, env, signal, run, reviewToken) {
  signal = signal ? AbortSignal.any([signal, AbortSignal.timeout(25000)]) : AbortSignal.timeout(25000);
  return inBrowserOrder(session, signal, async () => {
    requireConfirmedViewport(session);
    const apply = async ({ page, mark, point }) => {
      const token = {};
      inputTargets.set(token, { page, mark, point, signal, session, type: action.type, observed: false });
      try {
        signal.throwIfAborted();
        return await run(token);
      } finally {
        inputTargets.delete(token);
        await mark.dispose().catch(() => {});
      }
    };
    if (reviewToken) {
      const state = reviews.get(session.sessionId);
      if (!state || state.token !== reviewToken || state.type !== action.type || state.used ||
          state.expires <= Date.now()) throw staleInput();
      state.used = true;
      const valid = await state.mark.evaluate(target => {
        target.endReview();
        return target.valid();
      }).catch(() => false);
      if (!valid) throw staleInput();
      return apply(state);
    }
    return withLivePage(session, env, signal, async page => {
      const point = action.type === 'click' ? { x: action.x, y: action.y } : null;
      return apply({ page, mark: await markInputTarget(page, point), point });
    });
  });
}

async function observePage(session, env = process.env, signal, token) {
  if (token) {
    const target = inputTargets.get(token);
    if (!target || target.session !== session || target.observed) throw staleInput();
    target.signal.throwIfAborted();
    const data = await visiblePageContent(target.page);
    target.observed = true;
    return data;
  }
  signal = signal ? AbortSignal.any([signal, AbortSignal.timeout(25000)]) : AbortSignal.timeout(25000);
  return inBrowserOrder(session, signal, () => withLivePage(session, env, signal, visiblePageContent));
}

function visiblePageContent(page) {
  return page.evaluate(() => {
    // A rendered document can include a person's draft in contenteditable,
    // textarea, select and custom textbox subtrees. Never copy innerText from
    // the page, a wrapping label or any of these controls. Walk the DOM once
    // for the main text, with smaller independent budgets for visible labels.
    const editors = 'input,textarea,select,option,[role="textbox"],[role="searchbox"],[role="combobox"],[contenteditable]:not([contenteditable="false" i])';
    const skip = 'script,style,template,noscript,iframe,frame,object,embed,[hidden],[aria-hidden="true"]';
    const interactive = editors + ',button,a,[role="button"],[role="link"]';
    const controls = [];
    const read = (root, limit, budget, includeControls = false) => {
      if (!root || root.parentElement?.closest(skip + ',' + editors)) return '';
      const fragments = [];
      let node = root, length = 0;
      while (node && budget-- > 0) {
        let descend = true;
        if (node.nodeType === Node.ELEMENT_NODE) {
          const style = getComputedStyle(node);
          if (node.matches(skip) || style.display === 'none' || style.visibility !== 'visible' ||
              style.opacity === '0' || style.contentVisibility === 'hidden') {
            descend = false;
          } else {
            if (includeControls && controls.length < 60 && node.matches(interactive)) addControl(node);
            descend = !node.isContentEditable && !node.matches(editors);
          }
        } else if (node.nodeType === Node.TEXT_NODE && length < limit) {
          const fragment = node.data.slice(0, limit - length + 128).replace(/\s+/g, ' ').trim();
          if (fragment) {
            fragments.push(fragment);
            length += fragment.length + 1;
            if (length >= limit && !includeControls) break;
          }
        }
        if (includeControls && controls.length >= 60 && length >= limit) break;
        if (descend && node.firstChild) {
          node = node.firstChild;
        } else {
          while (node !== root && !node.nextSibling) node = node.parentNode;
          if (node === root) break;
          node = node.nextSibling;
        }
      }
      return fragments.join(' ').slice(0, limit);
    };
    const metadata = el => el ? {
      type: (el.getAttribute('type') || el.localName).slice(0, 60),
      name: (el.getAttribute('name') || el.id || '').slice(0, 160),
      autocomplete: (el.getAttribute('autocomplete') || '').slice(0, 80),
      label: (el.getAttribute('aria-label') || read(el.labels?.[0], 120, 100) || el.getAttribute('placeholder') || '').slice(0, 120),
    } : null;
    const addControl = el => {
      const r = el.getBoundingClientRect();
      const left = Math.max(r.left, 0), right = Math.min(r.right, innerWidth);
      const top = Math.max(r.top, 0), bottom = Math.min(r.bottom, innerHeight);
      if (left >= right || top >= bottom) return;
      const x = Math.floor((left + right) / 2), y = Math.floor((top + bottom) / 2);
      if (!el.contains(document.elementFromPoint(x, y))) return;
      const m = metadata(el);
      const label = (m.label || read(el, 100, 100) || m.name || m.type).slice(0, 100);
      controls.push({ label, type: m.type, x, y });
    };
    return {
      url: location.href, title: document.title.slice(0, 240),
      text: read(document.body, 5000, 8000, true),
      focused: metadata(document.activeElement), controls,
      center: { x: Math.round(innerWidth / 2), y: Math.round(innerHeight / 2) },
    };
  });
}

async function navigatePage(session, url, env = process.env, signal, { tabId } = {}) {
  validateTabId(tabId);
  signal = signal ? AbortSignal.any([signal, AbortSignal.timeout(25000)]) : AbortSignal.timeout(25000);
  return inBrowserOrder(session, signal, () => {
    requireConfirmedViewport(session);
    return withLivePage(session, env, signal, async (page) => {
      await requireTargetCapacity(session, page);
      await page.bringToFront();
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 15000 });
      if (presentationBySession.has(session.sessionId)) await presentPage(session, page);
      const previousViewport = viewportBySession.get(session.sessionId);
      if (previousViewport) await setPageViewport(session, page, previousViewport.size, env, signal);
      return { ok: true, url: page.url() };
    }, { createPage: true, tabId });
  });
}

async function actPage(session, action, _env, signal, token, allowed) {
  const target = inputTargets.get(token);
  if (!target || !target.observed || target.session !== session || target.type !== action.type) throw staleInput();
  // Consume before the first await, also on errors or cancellation.
  inputTargets.delete(token);
  const { page, mark, point } = target;
  const check = async () => {
    const status = await mark.evaluate((state, kind) => {
      if (!state.valid()) return 'stale';
      if (!state.canInput(kind)) return 'blocked';
      if (kind === 'type') state.watch();
      return 'ready';
    }, action.type).catch(() => 'stale');
    signal?.throwIfAborted();
    target.signal.throwIfAborted();
    if (status === 'stale' || !allowed?.()) throw staleInput();
    if (status !== 'ready') {
      const error = browserError('browser_input_unavailable', 409);
      error.publicMessage = 'Selecciona un campo de texto visible y editable en la página antes de escribir.';
      throw error;
    }
  };
  if (action.type === 'click') {
    if (point.x !== action.x || point.y !== action.y) throw staleInput();
    await check();
    const handle = await mark.getProperty('hit').catch(() => null);
    const element = handle?.asElement();
    if (!element) throw staleInput();
    try {
      const offset = await element.evaluate((el, pos) => {
        const rect = el.getBoundingClientRect();
        return { x: pos.x - rect.left - el.clientLeft, y: pos.y - rect.top - el.clientTop };
      }, point);
      await check();
      // Keep Playwright's hit testing. Never force a click through an overlay
      // and never fall back to a new node occupying the old coordinates.
      await element.click({ position: offset, button: action.button || 'left', timeout: 8000 });
    } finally { await handle.dispose().catch(() => {}); }
  } else if (action.type === 'type') {
    let count;
    try {
      await check();
      await page.keyboard.insertText(action.text);
    } finally {
      count = await mark.evaluate(state => state.finish()).catch(() => null);
    }
    if (count !== action.text.length) {
      const error = browserError('browser_input_unconfirmed', 409);
      error.publicMessage = 'No se confirmó la escritura completa. Revisa el campo antes de continuar y evita repetir la entrada.';
      throw error;
    }
  } else if (action.type === 'keypress') {
    await check();
    await page.keyboard.press(action.keys.join('+'));
  } else if (action.type === 'scroll') {
    await check();
    const center = await page.evaluate(() => ({ x: innerWidth / 2, y: innerHeight / 2 }));
    await page.mouse.move(center.x, center.y);
    await check();
    await page.mouse.wheel(action.scrollX || 0, action.scrollY || 0);
  } else {
    throw new Error('browser_action_unsupported');
  }
  return { ok: true, type: action.type };
}

async function restoreBrowserPresentation(session, env = process.env, signal) {
  signal = signal ? AbortSignal.any([signal, AbortSignal.timeout(25000)]) : AbortSignal.timeout(25000);
  return inBrowserOrder(session, signal, async () => {
    // A preceding present may still be connecting and has not saved its bounds
    // yet. Check only after it settles, before another desktop app is focused.
    if (!presentationBySession.has(session.sessionId) && !viewportBySession.has(session.sessionId)) return;
    return withLiveBrowser(session, env, signal, browser => restorePresentation(session, browser, env, signal));
  });
}

module.exports = { prepareInputTarget, withBrowserInput, observePage, navigatePage, actPage, activePageAddress, findActiveText, browserState, browserAction, validateBrowserAction, restoreBrowserPresentation, connectLiveBrowser };
