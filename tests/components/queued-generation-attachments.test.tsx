import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import { resolveCatalogModel } from '@/lib/chat/catalog-model'
import { imageAssetsFromMessages, pictureEdit } from '@/lib/image-workspace'
import { classifyIntentFastPath } from '@/lib/ai-service'
import { academicSearchSize } from '@/lib/chat/academic-search'
import { answeredPiece, askedWith, asksForModel, besidePiece, pieceFor, PIECE_LABELS } from '@/lib/chat/cloud-pieces'
import { isDrawn, pictureCard, pictureFor, pictureInProgress, savedPicture } from '@/lib/chat/cloud-picture'
import { adoptCloudTask, cloudTaskReceipt, localTaskCard } from '@/lib/chat/cloud-task'
import { collectImageUploadFileIds } from '@/lib/chat/image-references'
import { researchQueryIssue } from '@/lib/chat/composer-command'
import { parseMessageFilesForRender } from '@/lib/chat/message-rendering'
import { describeGenerateFailure } from '@/lib/generate-retry-policy'
import { readPictureTurn } from '@/lib/chat/picture-intent'
import { namesItsTopic, readArticlesTurn, shouldUseDedicatedAcademicSearch } from '@/lib/academic-search-intent'

// Exercise the actual async handlers while keeping unrelated UI/services out.
const source = readFileSync('components/chat-interface-enhanced.tsx', 'utf8')
const tree = ts.createSourceFile('chat.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
const declared = new Map<string, ts.Expression>()
const visit = (node: ts.Node) => {
  if (ts.isVariableDeclaration(node) && node.initializer) declared.set(node.name.getText(tree), node.initializer)
  // What an edited message does.
  if (ts.isBinaryExpression(node) && node.left.getText(tree) === 'editRegenRef.current') declared.set('editMessage', node.right)
  ts.forEachChild(node, visit)
}
visit(tree)
function handler(name: string, host: Record<string, unknown>) {
  const expression = declared.get(name)?.getText(tree)
  if (!expression) throw new Error(`Missing handler ${name}`)
  const js = ts.transpileModule(`const callback = ${expression}`, { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.None } }).outputText
  return new Function(...Object.keys(host), `${js}; return callback`)(...Object.values(host))
}

const receipt = { taskId: 'task-1', chatId: 'chat-a', userMessageId: 'saved-question', assistantMessageId: 'saved-answer', content: 'saved card' }

function fixture() {
  let files = [{ id: 'new-draft-file', name: 'pending.png' }]
  const host: Record<string, any> = {
    currentChat: { id: 'chat-a', messages: [] }, currentChatIdRef: { current: 'chat-a' },
    selectedModel: 'text-a', selectProvider: 'provider-a', availableModels: [], resolveCatalogModel,
    imageAssetsFromMessages, isDrawn, pictureCard, pictureEdit, pictureFor, savedPicture, collectImageUploadFileIds, parseMessageFilesForRender,
    closeImageWorkspace: vi.fn(), scrollToBottom: vi.fn(), setSubscribeOpen: vi.fn(),
    setCurrentChat: vi.fn(), selectChat: vi.fn(), markLocalJobBusy: vi.fn(), markLocalJobIdle: vi.fn(),
    toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
    setUploadedFiles: vi.fn((next) => { files = next }), uploadedFiles: files,
    buildProfessionalCapabilityPrompt: (_kind: string, text: string) => text,
    collectUploadFileIds: (items: { id: string }[]) => items.map(item => item.id),
    devLog: vi.fn(), describeGenerateFailure,
    apiClient: {
      generateImage: vi.fn(async (): Promise<any> => receipt), generateWebPage: vi.fn(async (): Promise<any> => receipt),
      makePiece: vi.fn(async (): Promise<any> => receipt), makeModel3d: vi.fn(async (): Promise<any> => receipt), generateSpeechMessage: vi.fn(async (): Promise<any> => receipt),
      generateMusicMessage: vi.fn(async (): Promise<any> => receipt), searchAcademicSources: vi.fn(async (): Promise<any> => receipt), editUserMessage: vi.fn(async () => ({})), pictureIntent: vi.fn(async (): Promise<any> => null),
      articlesIntent: vi.fn(async (): Promise<any> => null),
    },
    console: { error: vi.fn(), warn: vi.fn() },
    isCurrentChatStreaming: false, isCurrentChatLocalJobBusy: false, sendInFlightChatsRef: { current: new Set() },
    editAndRegenerate: vi.fn(), classifyIntentFastPath, readPictureTurn, answeredPiece, askedWith, asksForModel, besidePiece, pieceFor, PIECE_LABELS,
    // A voice, a song, a web page or a chart made by the server.
    adoptCloudTask, cloudTaskReceipt, localTaskCard, snapshotComposerFilesForMessage: (items: unknown[]) => items.length ? items : undefined,
    deriveSmartChatTitle: (text: string) => text, agentTaskService: { cancelTask: vi.fn(async () => ({ ok: true })) },
    localJobControllersRef: { current: new Map() }, agentTaskIdsByChatRef: { current: new Map() }, manualTaskTargetsRef: { current: new Map() },
    setAgentTaskRecoveryHydrationNonce: vi.fn(), returnToComposer: vi.fn(),
    // An edited message, and what it takes to search.
    queueOwnerId: 'person', currentChatId: 'chat-a', isQuoteTurn: () => false, documentRevision: () => null, isVoiceGenerationActive: false,
    academicSearchSize, shouldUseDedicatedAcademicSearch, namesItsTopic, readArticlesTurn, researchQueryIssue, SEARCH_NOT_ALLOWED: 'not allowed',
    readComposerPermission: () => 'auto', composerDisablesAgentic: (permission: string) => permission === 'read',
  }
  for (const name of ['followCloudTask', 'makeInCloud', 'launchPiece', 'pieceCard', 'makePiece', 'goBackTo', 'askAgain', 'makePieceAgain', 'launchPicture', 'paintedAs', 'drawPicture', 'drawAgain', 'drawHere', 'drawEdit', 'resendPieceQuestion', 'answerInProgress', 'searchIssue', 'onPicture']) {
    host[name] = (...args: unknown[]) => handler(name, host)(...args)
  }
  return { host, files: () => files }
}

describe('queued generation keeps the independent composer draft', () => {
  it('uses web-development attachments captured with the queued prompt', async () => {
    const f = fixture()
    const result = await handler('makePiece', f.host)('webdev', 'Mejora esta web', { files: [{ id: 'queued-source', name: 'source.html' }] })
    expect(result).toBe(true)
    expect(f.host.apiClient.generateWebPage).toHaveBeenCalledWith(expect.objectContaining({ files: ['queued-source'], model: 'text-a' }))
    expect(f.files()).toEqual([{ id: 'new-draft-file', name: 'pending.png' }])
  })

  it('reports a web page that could not start, with its card closed', async () => {
    const f = fixture()
    const question = { id: 'msg-user', role: 'USER', content: 'Mejora esta web' }
    f.host.currentChat.messages = [question, { id: 'msg-assistant', role: 'ASSISTANT', content: '' }]
    f.host.setCurrentChat = vi.fn((change) => { f.host.currentChat = change(f.host.currentChat) })
    f.host.apiClient.generateWebPage.mockRejectedValue(new Error('Ya tienes 3 tareas en curso'))
    expect(await handler('makePiece', f.host)('webdev', 'Mejora esta web', { files: [{ id: 'queued-source' }] }, { question, placeholderId: 'msg-assistant' })).toBe(false)
    expect(f.host.toast.error).toHaveBeenCalledWith('Ya tienes 3 tareas en curso')
    expect(f.host.currentChat.messages).toHaveLength(2)
    expect(f.host.currentChat.messages[1].content).toBe(localTaskCard('Creando la página web', 'Ya tienes 3 tareas en curso'))
    expect(f.host.markLocalJobIdle).toHaveBeenCalled()
    expect(f.host.manualTaskTargetsRef.current.size).toBe(0)
  })
})

describe('a picture, a voice, a song or a web page is made in its chat, not in this page', () => {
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

  const chart = { id: 'chart', role: 'ASSISTANT', content: '**Ventas**', files: [{ type: 'viz', format: 'mermaid', title: 'Ventas', code: 'graph TD' }] }
  const asked = { id: 'saved-question', role: 'USER', content: 'haz un gráfico de mis ventas' }

  it('a chart, a calculation, a plan or a mini app: made by the picked model in its chat', async () => {
    for (const kind of ['viz', 'math', 'plan', 'artifact'] as const) {
      const question = { id: 'msg-user', role: 'USER', content: 'hazlo' }
      const { host, ids } = open([question, { id: 'msg-assistant', role: 'ASSISTANT', content: '' }])
      let card = ''
      host.apiClient.makePiece = vi.fn(async () => { card = host.currentChat.messages[1].content; return receipt })
      expect(await handler('makePiece', host)(kind, 'hazlo', {}, { question, placeholderId: 'msg-assistant' })).toBe(true)
      expect(host.apiClient.makePiece).toHaveBeenCalledWith(kind, { prompt: 'hazlo', chatId: 'chat-a', provider: 'provider-a', model: 'text-a' })
      expect(card).toBe(localTaskCard(PIECE_LABELS[kind]))
      expect(ids()).toEqual(['saved-question', 'saved-answer'])
    }
  })

  it('«Regenerar» makes the same chart again from its question, also after a failure', async () => {
    const failed = { id: 'chart', role: 'ASSISTANT', content: 'GPT 6 Luna no pudo responder', metadata: { source: 'agent-task', kind: 'viz', status: 'error' } }
    for (const answer of [chart, failed]) {
      const { host, ids } = open([asked, answer, { id: 'later', role: 'USER', content: 'gracias' }])
      const order: string[] = []
      host.apiClient.editUserMessage = vi.fn(async () => { order.push('question') })
      host.apiClient.makePiece = vi.fn(async () => { order.push('chart'); return receipt })
      handler('againFrom', host)('chart')()
      expect(ids()[0]).toBe('saved-question') // and its new card, with nothing of what came after
      expect(ids()).toHaveLength(2)
      await vi.waitFor(() => expect(ids()).toEqual(['saved-question', 'saved-answer']))
      expect(order).toEqual(['question', 'chart'])
      expect(host.apiClient.makePiece).toHaveBeenCalledWith('viz', expect.objectContaining({ prompt: asked.content, regenerate: true, userMessageId: 'saved-question' }))
    }
    // Any other answer takes the usual way, and never two at once.
    const { host } = open([asked, { id: 'text', role: 'ASSISTANT', content: 'Hola' }, asked, chart])
    expect(handler('againFrom', host)('text')).toBeNull()
    host.isCurrentChatStreaming = true
    handler('againFrom', host)('chart')()
    expect(host.toast.info).toHaveBeenCalled()
    expect(host.apiClient.makePiece).not.toHaveBeenCalled()
  })

  // Each is asked for with what the person had chosen, and with that it is made again.
  const voice = { model: 'ElevenLabs', language: 'Español', stability: 40, voiceId: 'v-1', voiceSettings: { stability: 0.4 } }
  const song = { model: 'Suno V4', durationSeconds: 60, style: 'Cumbia' }
  const articles = { topK: 25, target: 300, batchSize: 20 }

  it('a voice, a song, a web page or a search that failed is made again as it was asked for', async () => {
    const failed = (kind: string, request?: object) => ({ id: 'made', role: 'ASSISTANT', content: localTaskCard('…', 'No se pudo.'), metadata: { source: 'agent-task', kind, status: 'error', request } })
    // The model of the conversation reads what a voice or a song takes from it.
    const cases = [
      ['speech', voice, 'generateSpeechMessage', { ...voice, ...chatModel, text: 'Buenos días' }],
      ['music', song, 'generateMusicMessage', { ...song, ...chatModel, text: 'Buenos días', background: true }],
      ['research', articles, 'searchAcademicSources', { ...articles, query: 'Buenos días' }],
      ['webdev', undefined, 'generateWebPage', { prompt: 'Buenos días', displayPrompt: 'Buenos días', files: ['f'], provider: 'provider-a', model: 'text-a' }],
    ] as const
    for (const [kind, request, call, sent] of cases) {
      const { host, ids } = open([{ id: 'saved-question', role: 'USER', content: 'Buenos días', files: [{ id: 'f', name: 'f.pdf' }] }, failed(kind, request)])
      handler('againFrom', host)('made')()
      expect(host.currentChat.messages[1].content).toBe(localTaskCard(PIECE_LABELS[kind]))
      await vi.waitFor(() => expect(ids()).toEqual(['saved-question', 'saved-answer']))
      expect(host.apiClient[call]).toHaveBeenCalledWith({ ...sent, chatId: 'chat-a', regenerate: true, userMessageId: 'saved-question' })
      expect(host.apiClient.editUserMessage).toHaveBeenCalledWith('saved-question', { content: 'Buenos días' })
    }
  })

  const edited = (host: any, text: string) => {
    for (const message of host.currentChat.messages) message.chatId = 'chat-a'
    host.currentChatRef = { current: host.currentChat }
    return handler('editMessage', host)('saved-question', text)
  }

  it('one that never left the page keeps its choices for the next try', async () => {
    const { host, ids } = open()
    host.apiClient.generateMusicMessage = vi.fn().mockRejectedValueOnce(new Error('Failed to fetch')).mockResolvedValue(receipt)
    expect(await handler('makePiece', host)('music', 'algo alegre', { request: song })).toBe(false)
    handler('againFrom', host)(ids()[1])()
    await vi.waitFor(() => expect(ids()).toEqual(['saved-question', 'saved-answer']))
    expect(host.apiClient.editUserMessage).not.toHaveBeenCalled()
    expect(host.apiClient.generateMusicMessage.mock.lastCall[0]).toEqual({ ...song, ...chatModel, chatId: 'chat-a', text: 'algo alegre', background: true })
  })

  it('the edited text of a voice or a song is said or sung, never read as a message', async () => {
    for (const [kind, request, call] of [['speech', voice, 'generateSpeechMessage'], ['music', song, 'generateMusicMessage']] as const) {
      const { host } = open([{ ...asked, content: 'Hola' }, { id: 'made', role: 'ASSISTANT', content: 'audio', metadata: { source: 'agent-task', kind, request } }])
      edited(host, 'dibuja un gato')
      await vi.waitFor(() => expect(host.apiClient[call]).toHaveBeenCalledWith(expect.objectContaining({ ...request, text: 'dibuja un gato', userMessageId: 'saved-question' })))
      expect(host.apiClient.pictureIntent).not.toHaveBeenCalled()
    }
  })

  // With Voz left on, «hola» edited to «hola, ¿qué tal?» was read aloud and its answer was lost.
  it('with Voz on, only what was a voice is a voice again, now with the one of the menu', async () => {
    const menu = { ...voice, voiceId: 'v-2' }
    const edit = async (answer: object) => {
      const { host } = open([{ ...asked, content: 'Hola' }, { id: 'made', role: 'ASSISTANT', ...answer }])
      Object.assign(host, { isVoiceGenerationActive: true, chosenVoice: () => menu })
      edited(host, '¿Qué tal?')
      await vi.waitFor(() => expect(host.apiClient.generateSpeechMessage.mock.calls.length + host.editAndRegenerate.mock.calls.length).toBe(1))
      return host
    }
    const spoken = await edit({ content: 'audio', metadata: { source: 'agent-task', kind: 'speech', request: voice } })
    expect(spoken.apiClient.generateSpeechMessage).toHaveBeenCalledWith(expect.objectContaining({ ...menu, text: '¿Qué tal?', userMessageId: 'saved-question' }))
    const said = await edit({ content: 'Hola, ¿en qué te ayudo?' })
    expect(said.editAndRegenerate).toHaveBeenCalledWith('saved-question', '¿Qué tal?', undefined)
  })

  it('an edited question that asks for articles is another search, if searching is allowed', async () => {
    const research = { id: 'made', role: 'ASSISTANT', content: 'Informe', metadata: { source: 'agent-task', kind: 'research', request: articles } }
    const search = async (content: string, answer: object, text: string, permission = 'auto') => {
      const { host } = open([{ ...asked, content }, answer])
      host.readComposerPermission = () => permission
      const done = edited(host, text)
      if (done !== 'keep') await vi.waitFor(() => expect(host.manualTaskTargetsRef.current.size).toBe(1))
      return host
    }
    const sent = (query: string, topK: number) => ({ ...academicSearchSize(query, 25), topK, query, chatId: 'chat-a', regenerate: true, userMessageId: 'saved-question' })
    // One sent with /research keeps how many it asked for unless its words say another number.
    for (const [from, answer, text, topK] of [
      ['Energía solar', research, 'Energía eólica', 25],
      ['Energía solar', research, 'tres estudios de energía eólica', 3],
      ['Busca dos artículos científicos sobre sueño', research, 'Busca cinco artículos científicos sobre memoria', 5],
      ['haz un gráfico de mis ventas', chart, 'Busca dos artículos científicos sobre ventas', 2],
    ] as const) {
      const host = await search(from, answer, text)
      expect(host.apiClient.searchAcademicSources).toHaveBeenCalledWith(sent(text, topK))
      expect(host.apiClient.pictureIntent).not.toHaveBeenCalled()
    }
    // The text stays open when it may not leave: a private address, or a turn without searches.
    for (const [text, permission] of [['estudios de persona@correo.example', 'auto'], ['Energía eólica', 'read'], ['Energía eólica', 'workspace']]) {
      const host = await search('Energía solar', research, text, permission)
      expect(host.toast.info).toHaveBeenCalledTimes(1)
      expect([host.apiClient.searchAcademicSources.mock.calls, host.apiClient.editUserMessage.mock.calls]).toEqual([[], []])
    }
    // «5 más sobre eso» is searched with what the chat says, and «en APA» is about the ones it has.
    const { host: more } = open([{ ...asked, content: 'Busca dos artículos científicos sobre sueño' }, research])
    more.apiClient.articlesIntent = vi.fn(async () => ({ search: '5 artículos científicos sobre sueño', others: true }))
    edited(more, 'busca 5 artículos científicos más sobre eso')
    await vi.waitFor(() => expect(more.apiClient.searchAcademicSources).toHaveBeenCalledWith(expect.objectContaining({
      query: 'busca 5 artículos científicos más sobre eso', topic: '5 artículos científicos sobre sueño', others: true, topK: 5 })))
    expect(more.apiClient.articlesIntent).toHaveBeenCalledWith(expect.objectContaining({ chatId: 'chat-a', questionId: 'saved-question' }), expect.any(AbortSignal))
    for (const text of ['dame los artículos en formato APA', `necesito un resumen de este artículo https://ejemplo.org/a ${'x'.repeat(600)}`]) {
      const { host: chat } = open([{ ...asked, content: 'Busca dos artículos científicos sobre sueño' }, research])
      chat.apiClient.articlesIntent = vi.fn(async () => ({ search: '' }))
      edited(chat, text)
      await vi.waitFor(() => expect(chat.editAndRegenerate).toHaveBeenCalledWith('saved-question', text))
      expect([chat.apiClient.searchAcademicSources.mock.calls, chat.toast.info.mock.calls]).toEqual([[], []])
    }
    // One that no longer asks for articles is read as a new message is.
    const { host } = open([{ ...asked, content: 'Busca dos artículos científicos sobre sueño' }, research])
    edited(host, 'explícame qué es el sueño')
    await vi.waitFor(() => expect(host.editAndRegenerate).toHaveBeenCalledWith('saved-question', 'explícame qué es el sueño'))
    expect(host.apiClient.searchAcademicSources).not.toHaveBeenCalled()
  })

  it('the edited question of a chart is read again, with what came before it', async () => {
    const before = [{ id: 'q0', role: 'USER', content: 'mis ventas' }, { ...chart, id: 'first' }]
    const edit = async (text: string, said: any = null) => {
      const { host } = open([...before, asked, chart, { id: 'later', role: 'USER', content: 'gracias' }])
      host.apiClient.pictureIntent = vi.fn(async () => said)
      await handler('resendPieceQuestion', host)(asked, text)
      return host
    }
    // What still names a chart, and what changes the one that was there before.
    expect((await edit('haz un gráfico de mis gastos')).apiClient.makePiece).toHaveBeenCalledWith('viz', expect.objectContaining({ prompt: 'haz un gráfico de mis gastos', userMessageId: 'saved-question' }))
    const changed = await edit('en barras horizontales', { kind: 'change', pictureId: null, piece: 'viz' })
    expect(changed.apiClient.pictureIntent).toHaveBeenCalledWith(expect.objectContaining({ prompt: 'en barras horizontales', questionId: 'saved-question' }), expect.any(AbortSignal))
    expect(changed.apiClient.makePiece).toHaveBeenCalledTimes(1)
    expect(changed.editAndRegenerate).not.toHaveBeenCalled()
    // Anything else goes to the chat.
    const words = await edit('explícame qué es un KPI', { kind: 'words', pictureId: null, piece: 'viz' })
    expect(words.editAndRegenerate).toHaveBeenCalledWith('saved-question', 'explícame qué es un KPI')
    expect(words.apiClient.makePiece).not.toHaveBeenCalled()
  })

  it('shows the edited question at once, and Stop leaves the chat as it was', async () => {
    const { host, ids } = open([{ ...chart, id: 'first' }, asked, chart])
    let answer!: (said: any) => void
    host.apiClient.pictureIntent = vi.fn(() => new Promise(done => { answer = done }))
    const sent = handler('resendPieceQuestion', host)(asked, 'en azul')
    expect(host.currentChat.messages.map((m: any) => m.content)).toEqual(['**Ventas**', 'en azul', localTaskCard('Leyendo tu mensaje')])
    host.localJobControllersRef.current.get('chat-a').abort()
    answer(null)
    await sent
    expect(ids()).toEqual(['first', 'saved-question', 'chart'])
    expect(host.currentChat.messages[1].content).toBe(asked.content)
    expect(host.apiClient.editUserMessage).not.toHaveBeenCalled()
    expect(host.editAndRegenerate).not.toHaveBeenCalled()
  })

  const shoes = { type: 'image', url: '/uploads/images/shoes.png', fileId: 'shoes', width: 820, height: 310 }
  const shown = [{ id: 'q0', role: 'USER', content: 'dibuja unas zapatillas' }, { id: 'a0', role: 'ASSISTANT', content: shoes.url, files: [shoes] }]
  const change = { id: 'saved-question', role: 'USER', content: 'ponlas en 3d' }
  const picture = { aspectRatio: '820:310', imageCount: 1, sourceUrl: shoes.url, request: { prompt: 'ponlas en 3d', fileId: 'shoes', operation: 'edit', replyToImage: true } }
  // It looks at the picture and words the change for the one that draws.
  const chatModel = { chatProvider: 'provider-a', chatModel: 'text-a' }
  const drawing = (host: any) => pictureInProgress(host.currentChat.messages.at(-1))

  it('a picture takes shape in the chat from Send, over the one it changes, and stays there when it is saved', async () => {
    const question = { id: 'msg-user', role: 'USER', content: 'ponlas en 3d', files: undefined }
    const { host, ids } = open([...shown, question, { id: 'msg-assistant', role: 'ASSISTANT', content: '' }])
    const card = pictureFor(question.content, { kind: 'edit', pictureId: 'shoes' }, { messages: host.currentChat.messages, imageIds: [], fileIds: [] })
    let answer!: (value: unknown) => void
    host.apiClient.generateImage = vi.fn(() => new Promise(done => { answer = done }))
    const sent = handler('drawPicture', host)(card, { question, placeholderId: 'msg-assistant' })
    expect(ids()).toEqual(['q0', 'a0', 'msg-user', 'msg-assistant'])
    expect(drawing(host)).toMatchObject({ aspectRatio: '820:310', imageCount: 1, sourceUrl: expect.stringMatching(/\/uploads\/images\/shoes\.png$/) })
    expect(host.apiClient.generateImage).toHaveBeenCalledWith({ ...picture.request, chatId: 'chat-a', ...chatModel })
    answer({ ...receipt, content: localTaskCard('Creando la imagen'), metadata: { kind: 'image', picture } })
    expect(await sent).toBe(true)
    expect(ids()).toEqual(['q0', 'a0', 'saved-question', 'saved-answer'])
    expect(drawing(host)).toMatchObject({ aspectRatio: '820:310', request: picture.request })
    expect(host.manualTaskTargetsRef.current.get('chat-a').taskId).toBe('task-1')
  })

  it('a first picture opens a text conversation and follows the person who left it', async () => {
    const { host } = open()
    host.currentChat = null
    host.setCurrentChat = vi.fn()
    host.currentChatIdRef.current = 'another-chat'
    const first = { open: vi.fn(async () => 'chat-a'), signal: new AbortController().signal, takeBack: vi.fn() }
    const question = { id: 'msg-user', role: 'USER', content: 'crea un burro' }
    expect(await handler('drawPicture', host)(pictureCard('crea un burro'), { question, first })).toBe(true)
    expect(host.apiClient.generateImage).toHaveBeenCalledWith(expect.objectContaining({ prompt: 'crea un burro', chatId: 'chat-a' }))
    expect(host.manualTaskTargetsRef.current.size).toBe(0)
    // Without its chat nothing was sent: the message goes back where it was written.
    for (const failed of [async () => undefined, async () => { throw new Error('Failed to fetch') }]) {
      host.apiClient.generateImage.mockClear()
      first.takeBack.mockClear()
      expect(await handler('drawPicture', host)(pictureCard('crea un burro'), { question, first: { ...first, open: failed } })).toBe(false)
      expect(first.takeBack).toHaveBeenCalledTimes(1)
      expect(host.apiClient.generateImage).not.toHaveBeenCalled()
    }
  })

  it('a Stop pressed while its chat was being created draws nothing, and the request can go again', async () => {
    const { host, ids } = open()
    const stop = new AbortController()
    host.currentChat = null
    const first = { open: async () => { host.currentChat = { id: 'chat-a', messages: [] }; stop.abort(); return 'chat-a' }, signal: stop.signal, takeBack: vi.fn() }
    expect(await handler('drawPicture', host)(pictureCard('crea un burro'), { question: { id: 'msg-user', role: 'USER', content: 'crea un burro' }, first })).toBe(false)
    expect(host.apiClient.generateImage).not.toHaveBeenCalled()
    expect(host.toast.error).not.toHaveBeenCalled()
    expect(host.currentChat.messages.map((m: any) => m.content)).toEqual(['crea un burro', localTaskCard('Creando la imagen', 'aborted')])
    // Its question never reached the server: it goes as a new one.
    handler('againFrom', host)(ids()[1])()
    await vi.waitFor(() => expect(ids()).toEqual(['saved-question', 'saved-answer']))
    expect(host.apiClient.editUserMessage).not.toHaveBeenCalled()
    expect(host.apiClient.generateImage.mock.lastCall[0]).toEqual({ prompt: 'crea un burro', chatId: 'chat-a', ...chatModel })
  })

  it('a refusal says why in the chat, and only the plan opens the plans', async () => {
    for (const [status, code, plans] of [[402, 'UPGRADE_REQUIRED', 1], [429, 'inflight_cap', 0]] as const) {
      const { host } = open()
      host.apiClient.generateImage = vi.fn(async () => { throw Object.assign(new Error('La respuesta del servidor.'), { status, code, errorData: { code } }) })
      expect(await handler('drawPicture', host)(pictureCard('un gato'), { question: { id: 'msg-user', role: 'USER', content: 'un gato' } })).toBe(false)
      expect(host.currentChat.messages.at(-1).content).toBe(localTaskCard('Creando la imagen', 'La respuesta del servidor.'))
      expect(drawing(host)).toBeNull()
      expect(host.toast.error).toHaveBeenCalledWith('La respuesta del servidor.')
      expect(host.setSubscribeOpen).toHaveBeenCalledTimes(plans)
    }
  })

  it('«Reintentar» draws the same picture again from its question, ready or failed', async () => {
    for (const answer of [{ content: shoes.url, files: [shoes] }, { content: localTaskCard('Creando la imagen', 'No se pudo crear la imagen.') }]) {
      const { host, ids } = open([...shown, change, { id: 'drawn', role: 'ASSISTANT', ...answer, metadata: JSON.stringify({ source: 'agent-task', kind: 'image', picture }) }, { id: 'later', role: 'USER', content: 'gracias' }])
      handler('againFrom', host)('drawn')()
      expect(drawing(host)).toMatchObject({ request: picture.request })
      await vi.waitFor(() => expect(ids()).toEqual(['q0', 'a0', 'saved-question', 'saved-answer']))
      expect(host.apiClient.editUserMessage).toHaveBeenCalledWith('saved-question', { content: 'ponlas en 3d' })
      expect(host.apiClient.generateImage).toHaveBeenCalledWith({ ...picture.request, chatId: 'chat-a', ...chatModel, userMessageId: 'saved-question' })
    }
  })

  it('a change made with the image tools: its words in the chat, its zone in the request', async () => {
    const { host } = open(shown)
    const edit = { words: 'ponle un lazo', prompt: 'ponle un lazo. Solo en la zona marcada.', source: { id: 'shoes', fileId: 'shoes', url: shoes.url, name: 'z', width: 820, height: 310 },
      target: { fileId: 'shoes', operation: 'edit', maskDataUrl: 'data:image/png;base64,AA==' } }
    expect(handler('drawEdit', host)(edit)).toBeUndefined()
    expect(host.currentChat.messages.at(-2)).toMatchObject({ role: 'USER', content: 'ponle un lazo' })
    expect(drawing(host)?.aspectRatio).toBe('820:310')
    expect(host.closeImageWorkspace).toHaveBeenCalled()
    expect(host.apiClient.generateImage).toHaveBeenCalledWith({ prompt: edit.prompt, userText: 'ponle un lazo', ...edit.target, chatId: 'chat-a', ...chatModel })
    host.isCurrentChatLocalJobBusy = true
    expect(handler('drawEdit', host)(edit)).toMatch(/Espera/)
  })

  it('what was foreseen for a set is asked of all its pictures, and for one picture, of that one', async () => {
    const boots = { ...shoes, fileId: 'boots', url: '/uploads/images/boots.png' }
    const set = [shown[0], { ...shown[1], files: [shoes, boots] }]
    const asked = async (request: string, ...names: string[]) => {
      const { host } = open(set)
      const pictures = imageAssetsFromMessages(set, 'chat-a').filter(({ fileId }) => names.includes(String(fileId)))
      expect(handler('nextPicture', host)(request, pictures)).toBeUndefined()
      expect(host.currentChat.messages.at(-2)).toMatchObject({ role: 'USER', content: request })
      return host.apiClient.generateImage.mock.lastCall[0]
    }
    expect(await asked('Júntalas en una sola imagen', 'shoes', 'boots')).toEqual({
      prompt: 'Júntalas en una sola imagen', operation: 'edit', fileId: 'shoes', referenceFileIds: ['boots'], chatId: 'chat-a', ...chatModel,
    })
    expect(await asked('Quita el texto', 'boots')).toMatchObject({ prompt: 'Quita el texto', operation: 'edit', fileId: 'boots' })
  })

  it('the edited question of several pictures names them again', async () => {
    const boots = { ...shoes, fileId: 'boots', url: '/uploads/images/boots.png' }
    const request = { prompt: 'júntalas', fileId: 'shoes', referenceFileIds: ['boots'], operation: 'edit' }
    const { host } = open([shown[0], { ...shown[1], files: [shoes, boots] }, { ...change, content: 'júntalas' },
      { id: 'drawn', role: 'ASSISTANT', content: shoes.url, files: [shoes], metadata: { kind: 'image', picture: { ...picture, request } } }])
    host.apiClient.pictureIntent = vi.fn(async () => ({ kind: 'edit', pictureId: 'shoes', pictureIds: ['shoes', 'boots'] }))
    await handler('resendPieceQuestion', host)(host.currentChat.messages[2], 'ponlas en azul')
    expect(host.apiClient.pictureIntent).toHaveBeenCalledWith(expect.objectContaining({ repliedId: undefined }), expect.any(AbortSignal))
    expect(host.apiClient.generateImage).toHaveBeenCalledWith({ prompt: 'ponlas en azul', operation: 'edit', eachFileIds: ['shoes', 'boots'], chatId: 'chat-a', ...chatModel, userMessageId: 'saved-question' })
  })

  it('the edited question of a picture is read again: the same picture, a new one or words', async () => {
    const edit = async (text: string, said: any, files?: any[]) => {
      const { host } = open([...shown, { ...change, files }, { id: 'drawn', role: 'ASSISTANT', content: shoes.url, files: [shoes], metadata: { kind: 'image', picture: { ...picture, request: { ...picture.request, selection: { x: 1, y: 2, width: 3, height: 4 } } } } }])
      host.apiClient.pictureIntent = vi.fn(async () => said)
      await handler('resendPieceQuestion', host)(host.currentChat.messages[2], text)
      return host
    }
    const again = await edit('ponlas en 3d y doradas', { kind: 'edit', pictureId: 'shoes' })
    expect(again.apiClient.pictureIntent).toHaveBeenCalledWith(expect.objectContaining({ repliedId: 'shoes', questionId: 'saved-question' }), expect.any(AbortSignal))
    expect(again.apiClient.generateImage).toHaveBeenCalledWith({ prompt: 'ponlas en 3d y doradas', fileId: 'shoes', operation: 'edit', replyToImage: true,
      selection: { x: 1, y: 2, width: 3, height: 4 }, chatId: 'chat-a', ...chatModel, userMessageId: 'saved-question' })
    const other = await edit('dibuja un gato', { kind: 'draw' })
    expect(other.apiClient.generateImage).toHaveBeenCalledWith({ prompt: 'dibuja un gato', operation: 'generate', chatId: 'chat-a', ...chatModel, userMessageId: 'saved-question' })
    // What was sent with the question still goes with it.
    const logo = { id: 'logo', name: 'logo.png', type: 'image/png' }
    const withLogo = await edit('ponle este logo', { kind: 'edit', pictureId: 'shoes' }, [logo])
    expect(withLogo.apiClient.generateImage).toHaveBeenCalledWith(expect.objectContaining({ fileId: 'shoes', referenceFileIds: ['logo'] }))
    const words = await edit('¿de qué marca son?', { kind: 'about', pictureId: 'shoes' })
    expect(words.apiClient.generateImage).not.toHaveBeenCalled()
    expect(words.editAndRegenerate).toHaveBeenCalledWith('saved-question', '¿de qué marca son?')
  })

  it('something asked for in 3D is a model of that picture, also when it is made again or edited', async () => {
    const model = { type: 'model3d', fileId: 'glb', title: 'Zapatillas', url: '/uploads/images/zapatillas.glb' }
    const answered = (metadata: any, files: any[] = []) => ({ id: 'saved-answer', role: 'ASSISTANT', content: 'Listo', files, metadata })
    const question = { id: 'saved-question', role: 'USER', content: 'conviértelas en 3D' }
    const from = async (answer: any, act: (host: Record<string, any>) => Promise<unknown>) => {
      const { host } = open([...shown, question, answer])
      host.apiClient.pictureIntent = vi.fn(async () => ({ kind: 'model3d', pictureId: 'shoes' }))
      await act(host)
      return host
    }
    // An edited question about the picture that was replied to.
    const edited = await from({ id: 'drawn', role: 'ASSISTANT', content: shoes.url, files: [shoes], metadata: { kind: 'image', picture } }, (host) => handler('resendPieceQuestion', host)(host.currentChat.messages[2], 'conviértelas en 3D'))
    expect(edited.apiClient.makeModel3d).toHaveBeenCalledWith({ prompt: 'conviértelas en 3D', repliedId: 'shoes', chatId: 'chat-a', regenerate: true, userMessageId: 'saved-question', chatProvider: 'provider-a', chatModel: 'text-a', fileIds: [] })
    expect(edited.apiClient.generateImage).not.toHaveBeenCalled()
    // «Regenerar» and a second edit still are of that picture.
    const saved = answered({ kind: 'model3d', request: { repliedId: 'shoes' } }, [model])
    const again = await from(saved, (host) => handler('makePieceAgain', host)('model3d', question, question.content, askedWith(saved)))
    expect(again.apiClient.makeModel3d).toHaveBeenCalledWith(expect.objectContaining({ prompt: 'conviértelas en 3D', repliedId: 'shoes', userMessageId: 'saved-question' }))
    const larger = await from(saved, (host) => handler('resendPieceQuestion', host)(question, 'conviértelas en 3D, de 30 cm'))
    expect(larger.apiClient.pictureIntent).toHaveBeenCalledWith(expect.objectContaining({ repliedId: 'shoes' }), expect.any(AbortSignal))
    expect(larger.apiClient.makeModel3d).toHaveBeenCalledWith(expect.objectContaining({ prompt: 'conviértelas en 3D, de 30 cm', repliedId: 'shoes' }))
  })

  it('makes a voice or a song with an active model; without one it says why and the send gives the text back', async () => {
    const catalog = [{ name: 'off', isActive: false }, { name: 'on', isActive: true }]
    for (const name of ['handleVoiceGeneration', 'handleMusicGeneration']) {
      const make = async (chosen: string, listed: any[], saved: any[] = listed) => {
        const { host } = open()
        const load = vi.fn(async () => saved)
        Object.assign(host, { makePiece: vi.fn(), selectedVoiceModel: chosen, voiceCatalogModels: listed, refreshVoiceModels: load, chosenVoice: (model: string) => ({ model }),
          selectedMusicModel: chosen, musicCatalogModels: listed, refreshMusicModels: load, selectedMusicDuration: 30, selectedMusicStyle: '', selectedMusicMood: '', selectedMusicEffect: '', selectedMusicInfluence: 50,
          activeMaker: (...args: unknown[]) => handler('activeMaker', host)(...args) })
        const sent = await handler(name, host)('Buenos días', [])
        expect(host.toast.error).toHaveBeenCalledTimes(sent ? 0 : 1)
        return [sent, host.makePiece.mock.calls[0]?.[2].request.model, load.mock.calls.length]
      }
      expect(await make('on', catalog)).toEqual([true, 'on', 0])
      // Asked for in words with another tool on: its models are listed now.
      expect(await make('', [], catalog)).toEqual([true, 'on', 1])
      // The one that was chosen is not changed for another.
      expect(await make('off', catalog)).toEqual([false, undefined, 0])
      expect(await make('', [], [])).toEqual([false, undefined, 1])
    }
    expect(source).toMatch(/if \(await make\(msg, filesToSend, cloudTurn\)\) markQueuedSendSucceeded\(\);\s+else takeBack\(\);/)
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
