import type { ChildProcess } from "node:child_process"

/** The isolated Express server chooses its own ephemeral port. Wait for
 * its IPC listener notification, separately from any browser interaction.
 * Exiting with a numeric code cannot be mistaken for a listening socket. */
export function fixturePort(child: ChildProcess, timeout = 45_000): Promise<number> {
  return new Promise((resolve, reject) => {
    const expired = setTimeout(() => fail(new Error("Local HTTP fixture did not report a listener")), timeout)
    function detach() {
      clearTimeout(expired)
      child.off("message", receive)
      child.off("exit", exit)
      child.off("error", fail)
    }
    function fail(error: Error) {
      detach()
      reject(error)
    }
    function exit() {
      fail(new Error("Local HTTP fixture exited before listening"))
    }
    function receive(message: unknown) {
      if (!message || typeof message !== "object" || !("port" in message)) return
      const { port } = message
      if (typeof port !== "number" || !Number.isInteger(port) || port < 2 || port > 65535) {
        return fail(new Error("Invalid HTTP fixture port"))
      }
      detach()
      resolve(port)
    }
    child.on("message", receive)
    child.once("exit", exit)
    child.once("error", fail)
    if (child.exitCode !== null || child.signalCode !== null) exit()
  })
}
