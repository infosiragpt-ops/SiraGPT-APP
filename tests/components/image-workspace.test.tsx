import { act, render, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({ props: null as any, save: vi.fn(), hide: vi.fn(), push: vi.fn() }))
vi.mock('@/components/ui/image-modal', () => ({ ImageModal: (props: any) => { mocks.props = props; return <div data-testid="image-workspace" /> } }))
vi.mock('@/lib/api', () => ({ apiClient: { saveImageAsset: mocks.save, hideImageAsset: mocks.hide } }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: mocks.push }) }))
import ImageWorkspace from '@/components/images/ImageWorkspace'
import { leavePictureEdit, takePictureEdit } from '@/lib/chat/pending-picture-edit'

const beach = { id: 'beach', fileId: 'beach', url: '/beach.png', name: 'Playa.png', chatId: 'chat', messageId: 'm1', model: 'original', provider: 'OpenAI', aspectRatio: '16:9' }
beforeEach(() => vi.clearAllMocks())

describe('image workspace integration', () => {
  it('hands an edit to the conversation at once, with the words of the person and the picture it works on', async () => {
    const onDraw = vi.fn()
    render(<ImageWorkspace assets={[beach]} initialAssetId="beach" onClose={vi.fn()} onDraw={onDraw} />)
    await act(() => mocks.props.onEdit(beach, { operation: 'edit', prompt: 'Más luz\n\nZona marcada: 10 %', words: 'Más luz', quality: '2K' }))
    expect(onDraw).toHaveBeenLastCalledWith({
      chatId: 'chat', words: 'Más luz', prompt: 'Más luz\n\nZona marcada: 10 %', source: beach,
      target: { fileId: 'beach', operation: 'edit', aspectRatio: '16:9', quality: '2K' },
    })
    await act(() => mocks.props.onEdit(beach, { operation: 'remove-background', prompt: 'Quita el fondo', quality: '1K' }))
    expect(onDraw.mock.lastCall![0].target).toMatchObject({ operation: 'edit', background: 'transparent', quality: '1K' })
    const selection = { x: 10, y: 20, width: 30, height: 40 }
    await act(() => mocks.props.onEdit(beach, { operation: 'erase', prompt: 'Borra', selection, maskDataUrl: 'data:image/png;base64,AA' }))
    expect(onDraw.mock.lastCall![0].target).toMatchObject({ operation: 'edit', selection, maskDataUrl: 'data:image/png;base64,AA' })
    expect(mocks.save).not.toHaveBeenCalled()
  })

  it('keeps the draft in the viewer when the conversation cannot start it', async () => {
    const onClose = vi.fn()
    render(<ImageWorkspace assets={[beach]} initialAssetId="beach" onClose={onClose} onDraw={() => 'Espera a que termine la respuesta en curso.'} />)
    await act(async () => { await expect(mocks.props.onEdit(beach, { prompt: 'Vertical' })).rejects.toThrow(/Espera a que termine/) })
    expect(onClose).not.toHaveBeenCalled()
  })

  it('from the library opens the chat of the picture, which draws it once', async () => {
    const onClose = vi.fn()
    render(<ImageWorkspace assets={[beach]} initialAssetId="beach" onClose={onClose} />)
    await act(() => mocks.props.onEdit(beach, { operation: 'edit', prompt: 'De noche', words: 'De noche' }))
    expect(onClose).toHaveBeenCalledOnce()
    expect(mocks.push).toHaveBeenCalledWith('/agentes?id=chat')
    expect(takePictureEdit('otro')).toBeNull()
    expect(takePictureEdit('chat')).toMatchObject({ chatId: 'chat', words: 'De noche' })
    expect(takePictureEdit('chat')).toBeNull()
  })

  it('forgets an edit whose chat never opened', async () => {
    vi.useFakeTimers()
    try {
      leavePictureEdit({ chatId: 'chat', words: 'De noche', prompt: 'De noche', target: { operation: 'edit' }, source: beach })
      vi.advanceTimersByTime(61_000)
      expect(takePictureEdit('chat')).toBeNull()
    } finally { vi.useRealTimers() }
  })

  it('fills a named format with the image model and keeps exact pixels local', async () => {
    const onDraw = vi.fn()
    mocks.save.mockResolvedValue({ chatId: 'chat', messageId: 'm2', files: [{ type: 'image', fileId: 'next', parentFileId: 'beach', url: '/next.png' }] })
    render(<ImageWorkspace assets={[beach]} initialAssetId="beach" onClose={vi.fn()} onDraw={onDraw} />)
    await act(() => mocks.props.onEdit(beach, { operation: 'resize', prompt: '', words: 'Cambia el formato a 1:1', aspectRatio: '1:1', width: 900, height: 900, sourceRatio: 16 / 9 }))
    expect(onDraw).toHaveBeenCalledWith(expect.objectContaining({ words: 'Cambia el formato a 1:1', target: expect.objectContaining({ operation: 'reframe', aspectRatio: '1:1' }) }))
    expect(mocks.save).not.toHaveBeenCalled()
    await act(() => mocks.props.onEdit(beach, { operation: 'resize', prompt: '', aspectRatio: '900:1600', width: 900, height: 1600, sourceRatio: 16 / 9 }))
    expect(mocks.save).toHaveBeenCalledWith('beach', expect.objectContaining({ operation: 'resize', width: 900, height: 1600 }))
    expect(onDraw).toHaveBeenCalledOnce()
    expect(mocks.props.images[mocks.props.selectedIndex]).toMatchObject({ fileId: 'next', parentFileId: 'beach', messageId: 'm2' })
  })

  it('persists comments without spending an image generation', async () => {
    const comments = [{ id: 'note', text: 'Mantener el horizonte', x: 50, y: 30 }]
    mocks.save.mockResolvedValue({ chatId: 'chat', messageId: 'm1', files: [{ ...beach, type: 'image', comments }] })
    render(<ImageWorkspace assets={[beach]} initialAssetId="beach" onClose={vi.fn()} />)
    await act(() => mocks.props.onEdit(beach, { operation: 'comment', prompt: '', comments }))
    expect(mocks.save).toHaveBeenCalledWith('beach', expect.objectContaining({ operation: 'comment', messageId: 'm1', comments }))
    expect(mocks.push).not.toHaveBeenCalled()
    expect(mocks.props.images).toHaveLength(1)
  })

  it('rejects a picture whose source is missing', async () => {
    render(<ImageWorkspace assets={[beach]} initialAssetId="beach" onClose={vi.fn()} />)
    await expect(mocks.props.onEdit({ ...beach, fileId: undefined }, { prompt: 'Vertical' })).rejects.toThrow(/referencia/)
    expect(mocks.push).not.toHaveBeenCalled()
  })

  it('removes only the selected asset after the server confirms', async () => {
    mocks.hide.mockResolvedValue({ ok: true })
    const mountain = { ...beach, id: 'mountain', fileId: 'mountain' }
    render(<ImageWorkspace assets={[beach, mountain]} initialAssetId="beach" onClose={vi.fn()} />)
    await act(() => mocks.props.onDelete(beach))
    await waitFor(() => expect(mocks.props.images).toEqual([mountain]))
    expect(mocks.hide).toHaveBeenCalledWith('beach', { chatId: 'chat', messageId: 'm1' })
  })

  it('retains the source message on comments and never opens a document sibling as an image', async () => {
    mocks.save.mockResolvedValue({ files: [
      { type: 'document', fileId: 'report', url: '/report.pdf' },
      { type: 'image', fileId: 'beach', url: '/beach.png', comments: [{ id: 'note', x: 10, y: 20, text: 'Conservar' }] },
      { type: 'image', fileId: 'deleted', url: '/deleted.png', deletedAt: '2026-09-17' },
    ] })
    render(<ImageWorkspace assets={[beach]} initialAssetId="beach" onClose={vi.fn()} />)
    await act(() => mocks.props.onEdit(beach, { operation: 'comment', prompt: 'Conservar', comments: [] }))
    expect(mocks.props.images).toHaveLength(1)
    expect(mocks.props.images[0]).toMatchObject({ id: 'beach', fileId: 'beach', chatId: 'chat', messageId: 'm1', model: 'original', provider: 'OpenAI', name: 'Playa.png' })
  })

  it('does not fabricate a valid image from a malformed result', async () => {
    mocks.save.mockResolvedValue({ files: [{ type: 'document', fileId: 'pdf', url: '/report.pdf' }] })
    render(<ImageWorkspace assets={[beach]} initialAssetId="beach" onClose={vi.fn()} />)
    await act(async () => { await expect(mocks.props.onEdit(beach, { operation: 'annotate', prompt: '' })).rejects.toThrow(/archivo verificable/) })
    expect(mocks.props.images).toEqual([beach])
  })

  it('does not resurrect a hidden image when an earlier library response arrives', async () => {
    mocks.hide.mockResolvedValue({ ok: true })
    const sibling = { ...beach, id: 'sibling', fileId: 'sibling' }
    const onClose = vi.fn()
    const { rerender } = render(<ImageWorkspace assets={[beach, sibling]} initialAssetId="beach" onClose={onClose} />)
    await act(() => mocks.props.onDelete(beach))
    rerender(<ImageWorkspace assets={[{ ...beach }, { ...sibling }]} initialAssetId="beach" onClose={onClose} />)
    expect(mocks.props.images).toEqual([sibling])
  })
})
