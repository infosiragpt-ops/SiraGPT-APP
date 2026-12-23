'use strict';

// Every progress stream can carry private conversation or workspace data.
// Proxies must not store, re-encode or coalesce individual events.
const SSE_HEADERS = Object.freeze({
  'Content-Type': 'text/event-stream; charset=utf-8',
  'Cache-Control': 'private, no-store, no-cache, no-transform, must-revalidate',
  'X-Accel-Buffering': 'no',
  Connection: 'keep-alive',
});

function setSseHeaders(res) {
  for (const [name, value] of Object.entries(SSE_HEADERS)) res.setHeader(name, value);
}

module.exports = { SSE_HEADERS, setSseHeaders };
