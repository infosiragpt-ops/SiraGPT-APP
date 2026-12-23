'use strict';

// A long read may keep the HTTP/1.1 rewrite idle past its socket timeout.
// 102 is informational: no status or body of the final reply is committed.
// Only the verified upload routes opt in, never the ordinary status/complete.
async function withUploadVerificationPulse(res, operation) {
  const done = () => res.headersSent || res.destroyed || res.writableEnded;
  if (typeof res.writeProcessing !== 'function' || res.req?.httpVersion === '1.0' || done()) return operation();

  let active = true;
  function stop() {
    if (!active) return;
    active = false;
    clearInterval(timer);
    res.removeListener('close', stop);
    res.removeListener('finish', stop);
  }
  const timer = setInterval(() => {
    if (!active || done()) return stop();
    try {
      res.writeProcessing(err => { if (err) stop(); });
    } catch {
      stop(); // A transport without interim replies can still send the final one.
    }
  }, 10_000);
  timer.unref?.();
  res.once('close', stop);
  res.once('finish', stop);
  try {
    return await operation();
  } finally {
    stop();
  }
}

module.exports = { withUploadVerificationPulse };
