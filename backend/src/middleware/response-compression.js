'use strict';

const compression = require('compression');
const { SSE_HEADERS } = require('../utils/sse-headers');

// The compression package calls its filter just before sending the headers,
// including responses that use writeHead directly. Never infer that a JSON
// error is a stream solely from the request's Accept header.
function responseCompression({ filter = compression.filter, ...options } = {}) {
  return compression({
    ...options,
    filter(req, res) {
      const type = String(res.getHeader('Content-Type') || '').split(';', 1)[0].trim().toLowerCase();
      if (type === 'text/event-stream') {
        res.setHeader('Cache-Control', SSE_HEADERS['Cache-Control']);
        res.setHeader('X-Accel-Buffering', 'no');
        return false;
      }
      // Preserve the byte count promised by original document downloads
      // and other byte-verified attachments, even under a custom filter.
      const disposition = String(res.getHeader('Content-Disposition') || '');
      if (type === 'application/octet-stream' || type === 'application/zip' || /^attachment\b/i.test(disposition)) return false;
      if (type === 'video/mp4' || req.headers?.accept === 'text/event-stream') return false;
      return filter(req, res);
    },
  });
}

module.exports = { responseCompression };
