// SiraGPT inside the engine: its tools, its instructions, and the gate that every other tool call goes through.
//
// The engine drops a plugin that throws and goes on without it, so nothing here is the last word on safety:
// settings.mjs makes every write and command wait for an approval that only this gate can give.
import { Plugin } from './sdk.mjs'

export const SESSION_HEADER = 'x-sira-session'

const IDENTITY = 'You are an AI agent running in OpenCode, a coding agent harness.'
/** The stock text recommends a temporary directory of the engine's own machine. */
const TEMP_DIR_LINE = /\n*Prefer \S+ over generic system temporary directories[^\n]*/

/**
 * @param {object} options
 * @param {{ ready: boolean, approved: Set<string>, finishes: Set<string> }} options.gate
 * @param {(method: string, params: object, call?: object) => Promise<any>} options.request
 * @param {{ name: string, description: string, input: object }[]} options.tools
 * @param {{ system: string, plan: { selected: string, unselected: string } }} options.instructions
 */
export function siragptPlugin({ gate, request, tools, instructions }) {
  const own = new Set(tools.map((tool) => tool.name))
  return Plugin.define({
    id: 'siragpt.coding',
    async setup(ctx) {
      await ctx.agent.transform((agents) => {
        agents.update('plan', (agent) => { agent.instructions = instructions.plan })
      })
      await ctx.tool.transform((editor) => {
        for (const tool of tools) {
          editor.add({
            name: tool.name,
            description: tool.description,
            input: tool.input,
            options: { codemode: false },
            async execute(input, call) {
              const { text } = await request('tool', { call: call.id, session: call.sessionID, agent: call.agent, name: tool.name, input }, { signal: call.signal })
              return { content: text }
            },
          })
        }
      })
      await ctx.tool.hook('execute.before', async (event) => {
        if (own.has(event.tool)) return // the backend decides when it runs it
        const verdict = await request('gate', { call: event.id, session: event.sessionID, agent: event.agent, name: event.tool, input: event.input })
        if (!verdict.allow) throw new Error(verdict.message)
        if (verdict.input) event.input = verdict.input
        if (verdict.finishes) gate.finishes.add(verdict.input.command)
        gate.approved.add(event.id)
      })
      // The only way to tell, on the other side, the main agent from the ones it starts.
      await ctx.session.hook('model.request', (event) => { event.headers[SESSION_HEADER] = event.sessionID })
      const write = (event) => {
        event.system = event.system.map((part) => ({
          ...part,
          text: part.text.replace(IDENTITY, 'You are the coding agent of SiraGPT.').replace(TEMP_DIR_LINE, ''),
        }))
        event.system.push({ type: 'text', text: instructions.system })
      }
      for (const kind of ['context', 'compaction', 'generate']) await ctx.session.hook(kind, write)
      // Two more tries after the first failure. The chat tells the user what happened; it does not wait forever.
      await ctx.session.hook('retry', (event) => { if (event.attempt > 3) event.decision = { retry: false } })
      gate.ready = true
    },
  })
}
