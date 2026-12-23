'use strict';

// A browser disconnect can be followed by a resume. Only the explicit
// user action seals the text. Signal alone also covers timeouts and errors.
const STOPPED_FRAME = 'data: {"type":"turn_stopped","stoppedByUser":true}\n\n';

// A durable approval may outlive a socket, a provider timeout or a tool
// deadline. Only explicit Stop may settle it on behalf of the user.
const explicitStops = new WeakMap();
function explicitStopSignal(signal) {
  return explicitStops.get(signal) || null;
}

function createTurnStop(controller) {
  let write;
  const requested = () => Boolean(controller.signal.aborted && controller.__siraStopReason);
  const stop = new AbortController();
  explicitStops.set(controller.signal, stop.signal);
  const notify = () => { if (requested()) stop.abort(); };
  controller.signal.addEventListener('abort', notify, { once: true });
  if (controller.signal.aborted) notify();

  function checkpoint() {
    if (!requested()) return;
    throw Object.assign(new Error('Generation stopped'), { name: 'AbortError' });
  }

  function guard(res) {
    // Install outside the resume/cache writers so a provider which ignores
    // its AbortSignal cannot publish, rewrite or replay a subsequent chunk.
    write = res.write.bind(res);
    res.write = (chunk, ...args) => {
      if (!requested()) return write(chunk, ...args);
      const callback = args.at(-1);
      if (typeof callback === 'function') queueMicrotask(() => callback());
      // A discarded write must not leave a producer waiting for "drain".
      return true;
    };
  }

  // Only the outer owner may close its stream. Keep the original writer
  // chain, including follow-up subscribers, after late data has been sealed.
  function writeTerminal(res, frame) {
    if (res.writableEnded) return;
    if (write && requested()) write(frame);
    else res.write(frame);
  }

  return { requested, checkpoint, guard, writeTerminal };
}

module.exports = { createTurnStop, explicitStopSignal, STOPPED_FRAME };
