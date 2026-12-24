import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import { imageSettingsFromText } from '@/lib/chat/composer-auto-mode'
import { adoptCloudTask, cloudTaskReceipt, localTaskCard } from '@/lib/chat/cloud-task'

// Exercise the actual async handlers while keeping unrelated UI/services out.
const source = readFileSync('components/chat-interface-enhanced.tsx', 'utf8')
const tree = ts.createSourceFile('chat.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
function handler(name: string, host: Record<string, unknown>) {
  let expression = ''
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && node.name.getText(tree) === name && node.initializer) expression = node.initializer.getText(tree)
    ts.forEachChild(node, visit)
  }
  visit(tree)
  if (!expression) throw new Error(`Missing handler ${name}`)
  const js = ts.transpileModule(`const callback = ${expression}`, { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.None } }).outputText
  return new Function(...Object.keys(host), `${js}; return callback`)(...Object.values(host))
}

const receipt = { taskId: 'task-1', chatId: 'chat-a', userMessageId: 'saved-question', assistantMessageId: 'saved-answer', content: 'saved card' }

function fixture() {
  let files = [{ id: 'new-draft-file', name: 'pending.png' }]
  const host: Record<string, any> = {
    currentChat: { id: 'chat-a', messages: [] }, currentChatIdRef: { current: 'chat-a' },
    selectedModel: 'text-a', selectProvider: 'provider-a', imageSettingsFromText,
    imageJobsRef: { current: new Map() }, withRows: handler('withRows', {}), isGeneratingImageRef: { current: false },
    setIsGeneratingImage: vi.fn(), setChatType: vi.fn(),
    setCurrentChat: vi.fn(), selectChat: vi.fn(), markLocalJobBusy: vi.fn(), markLocalJobIdle: vi.fn(),
    toast: { error: vi.fn(), success: vi.fn() },
    setUploadedFiles: vi.fn((next) => { files = next }), uploadedFiles: files,
    attachmentHashesRef: { current: new Set(['new-draft-hash']) },
    buildProfessionalCapabilityPrompt: (_kind: string, text: string) => text,
    collectUploadFileIds: (items: { id: string }[]) => items.map(item => item.id),
    safeUUID: () => 'stream-id', devLog: vi.fn(),
    shouldRecoverImageGenerationViaPolling: () => false,
    describeGenerateFailure: () => ({ kind: 'provider' }), friendlyGenerateError: () => 'No disponible',
    apiClient: { generateImage: vi.fn(async () => {}), generateWebPage: vi.fn(async (): Promise<any> => receipt) },
    console: { error: vi.fn(), warn: vi.fn() },
    // A voice, a song or a web page made by the server.
    adoptCloudTask, cloudTaskReceipt, localTaskCard, snapshotComposerFilesForMessage: (items: unknown[]) => items.length ? items : undefined,
    deriveSmartChatTitle: (text: string) => text, agentTaskService: { cancelTask: vi.fn(async () => ({ ok: true })) },
    localJobControllersRef: { current: new Map() }, agentTaskIdsByChatRef: { current: new Map() }, manualTaskTargetsRef: { current: new Map() },
    setAgentTaskRecoveryHydrationNonce: vi.fn(), returnToComposer: vi.fn(),
  }
  host.followCloudTask = (...args: unknown[]) => handler('followCloudTask', host)(...args)
  host.makeInCloud = (...args: unknown[]) => handler('makeInCloud', host)(...args)
  return { host, files: () => files }
}

describe('queued generation keeps the independent composer draft', () => {
  it('keeps new attachments when the picture request completes after the send', async () => {
    const f = fixture()
    let resolve!: (value?: unknown) => void
    f.host.apiClient.generateImage = vi.fn(() => new Promise(done => { resolve = done }))
    const sent = handler('handleImageGeneration', f.host)('Edita la referencia', ['queued-reference'])
    resolve()
    expect(await sent).toBe(true)
    expect(f.host.apiClient.generateImage).toHaveBeenCalledWith(expect.objectContaining({ fileId: 'queued-reference', referenceFileIds: ['queued-reference'] }), expect.anything())
    expect(f.files()).toEqual([{ id: 'new-draft-file', name: 'pending.png' }])
    expect(f.host.attachmentHashesRef.current.has('new-draft-hash')).toBe(true)
    expect(f.host.setUploadedFiles).not.toHaveBeenCalled()
  })

  it('sends the words alone: no model, format or amount picked on screen', async () => {
    const f = fixture()
    await handler('handleImageGeneration', f.host)('genera 3 fotos de un bosque en 4k, formato vertical', undefined)
    // Only the quality is read here; the server reads the rest from the words.
    expect(f.host.apiClient.generateImage.mock.lastCall[0]).toEqual({ prompt: 'genera 3 fotos de un bosque en 4k, formato vertical', chatId: 'chat-a', streamId: 'stream-id', quality: '4K' })
    const placeholder = f.host.setCurrentChat.mock.calls[0][0](f.host.currentChat).messages.at(-1)
    expect(JSON.parse(placeholder.metadata)).toMatchObject({ aspectRatio: '9:16', imageCount: 3 })
  })

  it('edits the picture the user points at, in its own format', async () => {
    const f = fixture()
    await handler('handleImageGeneration', f.host)('ponle un sombrero', [], { fileId: 'cat', operation: 'edit', replyToImage: true, aspectRatio: '16:9' })
    expect(f.host.apiClient.generateImage.mock.lastCall[0]).toEqual({ prompt: 'ponle un sombrero', chatId: 'chat-a', streamId: 'stream-id', fileId: 'cat', operation: 'edit', replyToImage: true })
    const placeholder = f.host.setCurrentChat.mock.calls[0][0](f.host.currentChat).messages.at(-1)
    expect(JSON.parse(placeholder.metadata)).toMatchObject({ aspectRatio: '16:9', imageCount: 1 })
  })

  it('draws again what failed or was stopped, with the same picture and the same words', async () => {
    const f = fixture()
    const target = { fileId: 'cat', operation: 'edit', replyToImage: true }
    await handler('handleImageGeneration', f.host)('ponle un sombrero', ['cat'], target)
    const failed = { ...f.host.setCurrentChat.mock.calls[0][0](f.host.currentChat).messages.at(-1), id: 'failed', content: '', error: 'Generación de imagen detenida.' }
    const question = { id: 'question', role: 'USER' }
    const chat = { id: 'chat-a', messages: [question, failed, { id: 'answer', error: 'Sin respuesta', metadata: '{}' }] }
    const host: Record<string, any> = {
      ...f.host, currentChat: chat, setCurrentChat: vi.fn(), handleImageGeneration: vi.fn(), parseAgentTaskMessageMetadata: (value: string) => JSON.parse(value || '{}'),
      isCurrentChatStreaming: false, isCurrentChatLocalJobBusy: false, sendInFlightChatsRef: { current: new Set() },
    }
    const again = handler('drawAgain', host)
    // Any other answer, and a picture that did not fail, take the usual way.
    expect(again('answer')).toBe(false)
    expect(again('question')).toBe(false)
    expect(host.handleImageGeneration).not.toHaveBeenCalled()
    expect(again('failed')).toBe(true)
    // With its question, which goes back in place if the chat is loaded again.
    expect(host.handleImageGeneration).toHaveBeenCalledWith('ponle un sombrero', ['cat'], target, { question })
    expect(host.setCurrentChat.mock.calls[0][0](chat).messages.map((message: any) => message.id)).toEqual(['question', 'answer'])
    // Never two at once in the same chat.
    host.toast = { info: vi.fn() }
    host.handleImageGeneration.mockClear()
    expect(handler('drawAgain', { ...host, isCurrentChatLocalJobBusy: true })('failed')).toBe(true)
    expect(host.handleImageGeneration).not.toHaveBeenCalled()
    expect(host.toast.info).toHaveBeenCalled()
  })

  it('opens a text conversation for a first picture and follows the person who left it', async () => {
    const f = fixture()
    f.host.currentChat = null
    f.host.currentChatIdRef.current = 'chat-new'
    f.host.bindCreatedChat = vi.fn()
    f.host.createNewChat = vi.fn(async (_type, _text, _files, options) => { options.onCreated('chat-new', true); return { id: 'chat-new' } })
    expect(await handler('handleImageGeneration', f.host)('crea un burro', undefined, undefined, { question: { id: 'q' }, temporaryChatId: 'temp-chat-1' })).toBe(true)
    expect(f.host.createNewChat).toHaveBeenCalledWith('text', 'crea un burro', undefined, expect.objectContaining({ skipInitialProcessing: true, temporaryChatId: 'temp-chat-1' }))
    // What was queued behind it goes to the created chat, wherever the person is.
    expect(f.host.bindCreatedChat).toHaveBeenCalledWith('chat-new', 'temp-chat-1', true)
  })

  it('gives the message back when its chat cannot be created', async () => {
    const f = fixture()
    f.host.currentChat = null
    f.host.createNewChat = vi.fn(async () => { throw new Error('Failed to fetch') })
    const takeBack = vi.fn()
    expect(await handler('handleImageGeneration', f.host)('crea un burro', undefined, undefined, { question: { id: 'q' }, temporaryChatId: 'temp-chat-1', takeBack })).toBe(false)
    expect(takeBack).toHaveBeenCalledTimes(1)
    expect(f.host.apiClient.generateImage).not.toHaveBeenCalled()
  })

  it('uses web-development attachments captured with the queued prompt', async () => {
    const f = fixture()
    const result = await handler('handleWebDevGeneration', f.host)('Mejora esta web', [{ id: 'queued-source', name: 'source.html' }])
    expect(result).toBe(true)
    expect(f.host.apiClient.generateWebPage).toHaveBeenCalledWith(expect.objectContaining({ files: ['queued-source'], model: 'text-a' }))
    expect(f.files()).toEqual([{ id: 'new-draft-file', name: 'pending.png' }])
    expect(f.host.attachmentHashesRef.current.has('new-draft-hash')).toBe(true)
  })

  it('reports image failure so the pending prompt is retained', async () => {
    const f = fixture()
    f.host.apiClient.generateImage.mockRejectedValue(new Error('Provider unavailable'))
    expect(await handler('handleImageGeneration', f.host)('Edita la referencia', ['queued-reference'])).toBe(false)
    expect(f.host.toast.error).toHaveBeenCalled()
  })

  it('reports a web page that could not start, with its card closed', async () => {
    const f = fixture()
    f.host.setCurrentChat = vi.fn((change) => { f.host.currentChat = change(f.host.currentChat) })
    f.host.apiClient.generateWebPage.mockRejectedValue(new Error('Ya tienes 3 tareas en curso'))
    expect(await handler('handleWebDevGeneration', f.host)('Mejora esta web', [{ id: 'queued-source' }], 'msg-assistant')).toBe(false)
    expect(f.host.toast.error).toHaveBeenCalledWith('Ya tienes 3 tareas en curso')
    expect(f.host.currentChat.messages).toHaveLength(1)
    expect(f.host.currentChat.messages[0].content).toBe(localTaskCard('Creando la página web', 'Ya tienes 3 tareas en curso'))
    expect(f.host.markLocalJobIdle).toHaveBeenCalled()
    expect(f.host.manualTaskTargetsRef.current.size).toBe(0)
  })
})

describe('a voice, a song or a web page is made in its chat, not in this page', () => {
  // The chat as the page keeps it, with the bookkeeping of its running work.
  function open(messages: any[] = []) {
    const { host } = fixture()
    host.currentChat = { id: 'chat-a', messages }
    host.setCurrentChat = vi.fn((change) => { host.currentChat = change(host.currentChat) })
    host.markLocalJobBusy = vi.fn((chat, controller) => { if (controller) host.localJobControllersRef.current.set(chat, controller) })
    host.markLocalJobIdle = vi.fn((chat, controller) => { if (host.localJobControllersRef.current.get(chat) === controller) host.localJobControllersRef.current.delete(chat) })
    let answer!: (value: unknown) => void
    const launch = vi.fn((_chat: string) => new Promise<any>(done => { answer = done }))
    const send = (fields = {}) => handler('makeInCloud', host)('Buenos días', { label: 'Generando audio', launch, ...fields })
    return { host, launch, send, answer: (value: unknown = receipt) => answer(value), ids: () => host.currentChat.messages.map((m: any) => m.id) }
  }

  it('shows the question and its card at Send, then follows the saved task', async () => {
    const { host, send, answer, launch, ids } = open([{ id: 'old', role: 'ASSISTANT', content: 'Hola' }])
    const sent = send({ files: [{ id: 'f' }] })
    const [, question, card] = host.currentChat.messages
    expect([question.role, question.content, question.files]).toEqual(['USER', 'Buenos días', [{ id: 'f' }]])
    expect(card.content).toBe(localTaskCard('Generando audio'))
    expect(host.localJobControllersRef.current.has('chat-a')).toBe(true) // Stop is there from the start
    expect(launch).toHaveBeenCalledWith('chat-a')
    answer()
    expect(await sent).toBe(true)
    expect(ids()).toEqual(['old', 'saved-question', 'saved-answer'])
    expect(host.currentChat.messages[2].content).toBe('saved card')
    expect(host.manualTaskTargetsRef.current.get('chat-a')).toEqual({ taskId: 'task-1', after: 0, messageId: 'saved-answer' })
    expect(host.agentTaskIdsByChatRef.current.get('chat-a')).toBe('task-1')
    expect(host.markLocalJobBusy).toHaveBeenLastCalledWith('chat-a')
    expect(host.agentTaskService.cancelTask).not.toHaveBeenCalled()
  })

  it('stops the task when Stop was pressed while the request was on its way', async () => {
    const { host, send, answer } = open()
    const sent = send()
    host.localJobControllersRef.current.get('chat-a').abort()
    answer()
    await sent
    expect(host.agentTaskService.cancelTask).toHaveBeenCalledWith('task-1')
    expect(host.manualTaskTargetsRef.current.has('chat-a')).toBe(true) // its end is what the server says
  })

  it('does not follow it here when another chat was opened, nor over a newer message', async () => {
    for (const change of [(host: any) => { host.currentChatIdRef.current = 'chat-b' },
      (host: any) => { host.localJobControllersRef.current.set('chat-a', new AbortController()) }]) {
      const { host, send, answer } = open()
      const sent = send()
      change(host)
      answer()
      expect(await sent).toBe(true)
      expect(host.manualTaskTargetsRef.current.size).toBe(0)
      expect(host.agentTaskIdsByChatRef.current.size).toBe(0)
    }
  })

  it('keeps an edited question in its place', async () => {
    const { send, answer, ids } = open([{ id: 'saved-question', role: 'USER', content: 'Buenos días' }])
    const sent = send({ asked: true })
    answer()
    await sent
    expect(ids()).toEqual(['saved-question', 'saved-answer'])
  })

  it('opens a chat for the first one', async () => {
    const { host, launch, send, answer } = open()
    host.currentChat = null
    host.apiClient.createChat = vi.fn(async () => ({ chat: { id: 'chat-a' } }))
    host.selectChat = vi.fn(async () => { host.currentChat = { id: 'chat-a', messages: [] } })
    const sent = send()
    await vi.waitFor(() => expect(launch).toHaveBeenCalledWith('chat-a'))
    answer()
    expect(await sent).toBe(true)
    // Without a chat nothing was sent, so what was written is not lost.
    host.currentChat = null
    host.apiClient.createChat = vi.fn(async () => { throw new Error('offline') })
    launch.mockClear()
    expect(await send({ files: [{ id: 'f' }] })).toBe(false)
    expect(launch).not.toHaveBeenCalled()
    expect(host.returnToComposer).toHaveBeenCalledWith('Buenos días', [{ id: 'f' }])
  })

  it('gives the text back when no voice or music model is active', async () => {
    for (const name of ['handleVoiceGeneration', 'handleMusicGeneration']) {
      const { host } = open()
      Object.assign(host, { selectedVoiceModel: 'off', voiceCatalogModels: [], selectedMusicModel: 'off', musicCatalogModels: [] })
      await handler(name, host)('Buenos días', [])
      expect(host.toast.error).toHaveBeenCalled()
      expect(host.returnToComposer).toHaveBeenCalledWith('Buenos días', [])
      expect(host.currentChat.messages).toEqual([])
    }
  })

  it('takes the place of the empty reply painted at Send', async () => {
    const { send, answer, ids } = open([{ id: 'msg-user', role: 'USER', content: 'Crea una web' }, { id: 'msg-assistant', role: 'ASSISTANT', content: '' }])
    const sent = send({ asked: true, placeholderId: 'msg-assistant' })
    expect(ids()).toEqual(['msg-user', 'msg-assistant'])
    answer()
    await sent
    expect(ids()).toEqual(['saved-question', 'saved-answer'])
  })

  it('shows an answer that came in the request itself', async () => {
    const { host, send, answer } = open()
    const sent = send()
    answer({ content: 'the finished audio' })
    await sent
    expect(host.currentChat.messages.at(-1).content).toBe('the finished audio')
    expect(host.manualTaskTargetsRef.current.size).toBe(0)
  })
})
