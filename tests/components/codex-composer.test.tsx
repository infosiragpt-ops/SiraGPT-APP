import { act } from '@testing-library/react'
import { describe, it, expect, vi } from 'vitest'
import { renderWithIntl as render, screen, fireEvent } from '../lib/codex/intl-test-utils'
import { Composer } from '@/components/codex/composer'

function type(text: string) {
  fireEvent.change(screen.getByRole('textbox'), { target: { value: text } })
}

describe('Composer', () => {
  it('sends the prompt with default tier (eco) and planOnly false', () => {
    const onSend = vi.fn()
    render(<Composer onSend={onSend} />)
    type('haz una landing')
    fireEvent.click(screen.getByLabelText('Enviar'))
    expect(onSend).toHaveBeenCalledTimes(1)
    expect(onSend.mock.calls[0][0]).toMatchObject({ prompt: 'haz una landing', planOnly: false, tier: 'eco' })
  })

  it('does not render a Plan toggle and always sends planOnly false', () => {
    const onSend = vi.fn()
    render(<Composer onSend={onSend} />)
    type('x')
    expect(screen.queryByText('Plan')).toBeNull()
    fireEvent.click(screen.getByLabelText('Enviar'))
    expect(onSend.mock.calls[0][0].planOnly).toBe(false)
  })

  it('renders the Plan toggle when enabled and sends planOnly true', () => {
    const onSend = vi.fn()
    render(<Composer onSend={onSend} showPlanToggle />)
    expect(screen.getByRole('textbox').getAttribute('placeholder')).toBe('Describe lo que quieres construir o cambiar…')
    expect(screen.getByText('Plan').closest('button')?.getAttribute('title')).toContain('Espera tu aprobación')
    type('solo planifica')
    fireEvent.click(screen.getByText('Plan'))
    fireEvent.click(screen.getByLabelText('Enviar'))
    expect(onSend.mock.calls[0][0]).toMatchObject({ prompt: 'solo planifica', planOnly: true })
  })

  it('the selected Power tier travels in the payload', () => {
    const onSend = vi.fn()
    render(<Composer onSend={onSend} />)
    type('x')
    // Open the Power dropdown (button shows the current tier label "Eco") and pick "Power".
    fireEvent.click(screen.getByText('Eco'))
    fireEvent.click(screen.getByText('Power'))
    fireEvent.click(screen.getByLabelText('Enviar'))
    expect(onSend.mock.calls[0][0].tier).toBe('power')
  })

  it('shows Stop and calls onStop while a run is active (not onSend)', () => {
    const onSend = vi.fn()
    const onStop = vi.fn()
    render(<Composer onSend={onSend} onStop={onStop} active />)
    const btn = screen.getByLabelText('Detener')
    fireEvent.click(btn)
    expect(onStop).toHaveBeenCalled()
    expect(onSend).not.toHaveBeenCalled()
  })

  it('Enter submits, Shift+Enter does not', () => {
    const onSend = vi.fn()
    render(<Composer onSend={onSend} />)
    const ta = screen.getByRole('textbox')
    fireEvent.change(ta, { target: { value: 'go' } })
    fireEvent.keyDown(ta, { key: 'Enter', shiftKey: true })
    expect(onSend).not.toHaveBeenCalled()
    fireEvent.keyDown(ta, { key: 'Enter' })
    expect(onSend).toHaveBeenCalledTimes(1)
  })

  it('does not send an empty prompt with no attachments', () => {
    const onSend = vi.fn()
    render(<Composer onSend={onSend} />)
    fireEvent.click(screen.getByLabelText('Enviar'))
    expect(onSend).not.toHaveBeenCalled()
  })
})

describe('attachment and draft handoff', () => {
  const files = (view: ReturnType<typeof render>, picked: unknown[]) =>
    fireEvent.change(view.container.querySelector('input[type=file]')!, { target: { files: picked } })
  const note = (name: string, text: string) => {
    const bytes = new TextEncoder().encode(text)
    return { name, size: bytes.length, arrayBuffer: async () => bytes.buffer, text: async () => text }
  }

  it('never starts a turn while an attachment is still being read', async () => {
    const onSend = vi.fn()
    const view = render(<Composer onSend={onSend} />)
    const waiting = Promise.withResolvers<ArrayBuffer>()
    type('Usa la tabla adjunta')
    files(view, [{ ...note('tabla.csv', 'fecha,categoría'), arrayBuffer: () => waiting.promise }])
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' })
    expect(onSend).not.toHaveBeenCalled()
    expect(screen.getByLabelText('Enviar')).toBeDisabled()
    await act(async () => waiting.resolve(new TextEncoder().encode('fecha,categoría').buffer))
    await screen.findByText('tabla.csv')
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' })
    expect(onSend).toHaveBeenCalledOnce()
    expect(onSend.mock.calls[0][0].attachments).toEqual([{ name: 'tabla.csv', content: 'fecha,categoría' }])
  })

  it('rejects the entire selection on an oversized, misencoded or binary file without losing existing work', async () => {
    const onSend = vi.fn()
    const view = render(<Composer onSend={onSend} />)
    const add = async (items: unknown[]) => act(async () => { files(view, items) })
    await add([note('old.txt', 'Texto completo')])
    type('Conserva mi borrador')
    const big = { ...note('large.txt', 'preflight'), size: 100_000, arrayBuffer: vi.fn() }
    for (const bad of [big, note('too-long.ts', 'a'.repeat(20_001)),
      { ...note('broken.py', 'broken'), arrayBuffer: async () => Uint8Array.of(255).buffer },
      note('binary.txt', 'abc\u0000data')]) {
      await add([note('extra.txt', 'batch'), bad])
      expect(screen.queryByText('extra.txt')).toBeNull()
      expect(screen.queryByText(bad.name)).toBeNull()
      expect(screen.getByText('old.txt')).toBeTruthy()
      expect(screen.getByRole('textbox')).toHaveValue('Conserva mi borrador')
    }
    expect(big.arrayBuffer).not.toHaveBeenCalled()
    expect(onSend).not.toHaveBeenCalled()
  })

  it('lets the owner cycle and exchange pending drafts with their files and no new POST', async () => {
    const onSend = vi.fn().mockResolvedValue('unconfirmed')
    const view = render(<Composer onSend={onSend} />)
    for (const name of ['primero', 'segundo']) {
      await act(async () => { files(view, [note(name + '.ts', name)]) })
      type(' ' + name + ' ')
      await act(async () => { fireEvent.click(screen.getByLabelText('Enviar')) })
    }
    const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
    expect(screen.getByText(/Hay 2 borradores pendientes/)).toBeTruthy()
    click('Siguiente borrador')
    type('tercero')
    click('Intercambiar borradores')
    expect(screen.getByRole('textbox')).toHaveValue(' segundo ')
    expect(screen.getByText('segundo.ts')).toBeTruthy()
    click('Intercambiar borradores')
    expect(screen.getByRole('textbox')).toHaveValue(' primero ')
    expect(screen.getByText('primero.ts')).toBeTruthy()
    expect(screen.queryByText('segundo.ts')).toBeNull()
    expect(screen.getByText(/Tienes otro borrador/)).toBeTruthy()
    click('Intercambiar borradores')
    expect(screen.getByRole('textbox')).toHaveValue('tercero')
    expect(screen.getByText(/Envío sin confirmar/)).toBeTruthy()
    expect(onSend).toHaveBeenCalledTimes(2)
  })

  it('restores a definitively rejected payload, including all its attachments, without auto-resubmitting', async () => {
    const onSend = vi.fn().mockResolvedValue('not-started')
    const view = render(<Composer onSend={onSend} />)
    await act(async () => { files(view, [note('schema.ts', 'type Name = string')]) })
    type('  Conserva mis espacios  ')
    await act(async () => { fireEvent.click(screen.getByLabelText('Enviar')) })
    expect(onSend).toHaveBeenCalledOnce()
    expect(screen.getByRole('textbox')).toHaveValue('  Conserva mis espacios  ')
    expect(screen.getByText('schema.ts')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Quitar schema.ts' }))
    expect(screen.queryByText('schema.ts')).toBeNull()
  })
})
