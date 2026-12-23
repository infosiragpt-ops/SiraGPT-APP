// A DNS resolver or adapter can ignore signals. Stop waiting for it and
// never start the next step or deliver its late result after cancellation.
export function cancellable<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    function cleanup() {
      signal.removeEventListener("abort", stop)
    }
    function stop() {
      cleanup()
      reject(signal.reason)
    }
    signal.addEventListener("abort", stop, { once: true })
    try {
      work().then(value => { cleanup(); resolve(value) }, error => { cleanup(); reject(error) })
    } catch (error) {
      cleanup()
      reject(error)
    }
  })
}
