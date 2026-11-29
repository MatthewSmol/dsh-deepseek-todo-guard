/**
 * Регрессия: реестр агентов DSH — `AgentRegistry` с `list()`, без итератора.
 * Раньше обход `Array.from(ctx.agents)` давал пустой список, и сторож молчал.
 */
import { test, vi } from 'vitest'
import assert from 'node:assert/strict'
import { apply, listAgents, resolveSettings } from '../index.js'
import { resetRuntimeStateForTests, runtimeState } from '../state.js'

/** Агент с минимальным лицом и записывающим логом. */
function fakeAgent(seed: readonly any[], id = 'session-1') {
  const appended: { type: string; data: any }[] = []
  // Запись попадает и в лог: настоящая сессия так и делает, иначе второй тик
  // увидел бы прежнее состояние и записал список повторно.
  const events = [...seed]
  return {
    appended,
    events,
    agent: {
      id,
      status: 'running' as const,
      session: {
        id,
        header: {},
        requestHeader: () => ({ config: { provider: 'p', model: 'm' } }),
        snapshotEvents: () => events,
        append: (type: string, data: any) => {
          appended.push({ type, data })
          const entry = { type, seq: events.length + 1, time: Date.now(), data }
          events.push(entry)
          return entry
        },
      },
    },
  }
}

/** Прогнать один тик сторожа на подставном контексте. */
async function tick(ctx: any, config: any = {}): Promise<void> {
  const timers: Array<() => void> = []
  const realSetInterval = globalThis.setInterval
  globalThis.setInterval = ((fn: () => void) => { timers.push(fn); return 0 }) as any
  // Состояние плагина общее на процесс: в тестах каждый сценарий начинает с чистого.
  resetRuntimeStateForTests()
  try {
    apply(ctx, { checkIntervalSeconds: 5, ...config })
    timers[0]?.()
    // Ждём завершения асинхронной проверки и записи маячка.
    await new Promise(resolve => setTimeout(resolve, 60))
  } finally {
    globalThis.setInterval = realSetInterval
  }
}

/**
 * Запустить сторожа один раз и вернуть функцию одного тика: нужна сценариям,
 * где между тиками меняются время, лог и счётчики.
 * @param ctx - подставной контекст.
 * @param config - конфигурация строки.
 * @returns функция одного тика.
 */
function start(ctx: any, config: any = {}): () => Promise<void> {
  const timers: Array<() => void> = []
  const realSetInterval = globalThis.setInterval
  globalThis.setInterval = ((fn: () => void) => { timers.push(fn); return 0 }) as any
  resetRuntimeStateForTests()
  try {
    apply(ctx, { checkIntervalSeconds: 5, ...config })
  } finally {
    globalThis.setInterval = realSetInterval
  }
  return async () => {
    timers[0]?.()
    await new Promise(resolve => setTimeout(resolve, 60))
  }
}

/** Контекст плагина без модели: работает эвристика. */
function fakeContext(agents: any, extra: Record<string, unknown> = {}) {
  return {
    agents,
    logger: { warn() {}, error() {}, info() {} },
    on: () => () => {},
    effect: (create: () => () => void) => create(),
    // webServer в тесте нет: маршрут журнала не регистрируется.
    inject: () => () => {},
    get: (name: string) => (name === 'llm' ? undefined : (extra as any)[name]),
  }
}

const eventsWithTurn = [
  { type: 'turn/start', seq: 1, data: { turn: 1 } },
  { type: 'user/message', seq: 2, data: { content: [{ type: 'text', text: 'Почини тесты' }] } },
  { type: 'step/start', seq: 3, data: { turn: 1, step: 1 } },
]

test('listAgents: реестр с list() (как в DSH) отдаёт агентов', () => {
  assert.equal(listAgents({ list: () => [{ id: 'a' }, { id: 'b' }] }).length, 2)
})

test('listAgents: итерируемый реестр тоже поддерживается', () => {
  assert.equal(listAgents([{ id: 'a' }]).length, 1)
})

test('listAgents: пустой и негодный реестр — пустой список', () => {
  assert.deepEqual(listAgents(undefined), [])
  assert.deepEqual(listAgents({}), [])
})

test('тик создаёт список для сессии без todo', async () => {
  const { appended, agent } = fakeAgent(eventsWithTurn)
  await tick(fakeContext({ list: () => [agent] }))
  assert.equal(appended.length, 1)
  assert.equal(appended[0]?.type, 'todo/write')
  assert.equal(appended[0]?.data.todos.length, 1)
  assert.equal(appended[0]?.data.todos[0].status, 'in_progress')
})

test('итерируемый реестр тоже обслуживается', async () => {
  const { appended, agent } = fakeAgent(eventsWithTurn)
  await tick(fakeContext([agent]))
  assert.equal(appended.length, 1)
})

test('сессии субагентов пропускаются по умолчанию', async () => {
  const { appended, agent } = fakeAgent(eventsWithTurn, 'sub-1')
  ;(agent.session as any).header = { origin: 'subagent' }
  await tick(fakeContext({ list: () => [agent] }))
  assert.equal(appended.length, 0)
})

test('субагенты обслуживаются при includeSubagents', async () => {
  const { appended, agent } = fakeAgent(eventsWithTurn, 'sub-2')
  ;(agent.session as any).header = { origin: 'subagent' }
  await tick(fakeContext({ list: () => [agent] }), { includeSubagents: true })
  assert.equal(appended.length, 1)
})

test('повторный тик не дублирует запись', async () => {
  const { appended, agent } = fakeAgent(eventsWithTurn)
  const ctx = fakeContext({ list: () => [agent] })
  await tick(ctx)
  await tick(ctx)
  assert.equal(appended.length, 1)
})

test('агент уже писал список в этом ходе — тик молчит', async () => {
  const { appended, agent } = fakeAgent([
    ...eventsWithTurn,
    { type: 'todo/write', seq: 4, time: Date.now(), data: { todos: [{ content: 'делаю', status: 'in_progress' }] } },
  ])
  await tick(fakeContext({ list: () => [agent] }))
  assert.equal(appended.length, 0)
})

test('повторная активация в том же процессе делит журнал и маршрут', async () => {
  resetRuntimeStateForTests()
  const { readFile } = await import('node:fs/promises')
  const { appendFile, rm } = await import('node:fs/promises')

  const routes: any[] = []
  const makeCtx = (agent: any) => {
    const timers: Array<() => void> = []
    const realSetInterval = globalThis.setInterval
    globalThis.setInterval = ((fn: () => void) => { timers.push(fn); return 0 }) as any
    const ctx = {
      agents: { list: () => [agent] },
      logger: { warn() {}, error() {}, info() {} },
      on: () => () => {},
      effect: (create: () => () => void) => create(),
      inject: (names: string[], cb: (c: any) => void): (() => void) => {
        if (names.includes('webServer')) {
          cb({
            webServer: { register: (route: any) => { routes.push(route); return () => {} } },
            on: () => () => {},
            effect: (create: () => () => void) => create(),
          })
          return () => {}
        }
        return () => {}
      },
      get: () => undefined,
    }
    apply(ctx, { checkIntervalSeconds: 5 })
    globalThis.setInterval = realSetInterval
    return timers
  }

  const first = fakeAgent(eventsWithTurn)
  const early = makeCtx(first.agent)[0]!
  await early()
  await new Promise(resolve => setTimeout(resolve, 20))

  // Вторая активация: свой таймер, но журнал и маршрут — те же.
  const second = fakeAgent(eventsWithTurn, 'session-2')
  makeCtx(second.agent)
  assert.equal(routes.length, 1, 'маршрут регистрируется один раз на процесс')

  const stored = JSON.parse(await readFile(runtimeState().journalPath, 'utf8'))
  assert.equal(stored.entries.length, 1)
  await appendFile(runtimeState().journalPath, '') // файл существует и доступен
  await rm(runtimeState().journalPath, { force: true })
})

test('журнал: тик создаёт запись с действием и источником', async () => {
  const { readFile } = await import('node:fs/promises')
  const { appended, agent } = fakeAgent(eventsWithTurn)
  await tick(fakeContext({ list: () => [agent] }))
  assert.equal(appended.length, 1)
  const journal = JSON.parse(await readFile(runtimeState().journalPath, 'utf8'))
  assert.equal(journal.version, 1)
  const entry = journal.entries[0]
  assert.equal(entry.sessionId, 'session-1')
  assert.equal(entry.action, 'create')
  assert.equal(entry.source, 'heuristic')
  assert.equal(entry.items, 1)
  assert.equal(typeof entry.reason, 'string')
})

test('маячок сообщает итог сверки с проекцией todos', async () => {
  const { readFile } = await import('node:fs/promises')
  const { appended, agent } = fakeAgent(eventsWithTurn)
  // Подставная проекция отдаёт ровно то, что записали, — сверка должна пройти.
  let last: any = null
  const ctx: any = fakeContext({ list: () => [agent] })
  const originalAppend = agent.session.append
  ;(agent.session as any).append = (type: string, data: any) => { last = data.todos; originalAppend(type, data) }
  ctx.get = (name: string) => name === 'sessionProjections' ? { stateOf: () => last } : undefined
  await tick(ctx)
  assert.equal(appended.length, 1)
  const beacon = JSON.parse(await readFile(runtimeState().alivePath, 'utf8'))
  assert.equal(beacon.projection, 'ok')
  assert.equal(beacon.nudges, 1)
  assert.equal(beacon.agents, 1)
})

test('тик напоминает агенту и отмечает это в журнале', async () => {
  const { readFile } = await import('node:fs/promises')
  const { agent } = fakeAgent(eventsWithTurn)
  const injected: any[] = []
  ;(agent as any).inject = (message: any) => { injected.push(message) }
  await tick(fakeContext({ list: () => [agent] }))

  assert.equal(injected.length, 1)
  const text = injected[0].content[0].text as string
  assert.match(text, /TODO watch/)
  assert.deepEqual(injected[0].source, { kind: 'todo-watch' })

  const journal = JSON.parse(await readFile(runtimeState().journalPath, 'utf8'))
  const actions = journal.entries.map((entry: any) => entry.action)
  assert.deepEqual(actions, ['nudge', 'create'])
})

test('напоминания можно выключить', async () => {
  const { agent } = fakeAgent(eventsWithTurn)
  const injected: any[] = []
  ;(agent as any).inject = (message: any) => { injected.push(message) }
  await tick(fakeContext({ list: () => [agent] }), { nudgeAgents: false })
  assert.equal(injected.length, 0)
})

test('turn/start сразу возвращает список, не дожидаясь тика', async () => {
  resetRuntimeStateForTests()
  const listeners: Array<(session: any, event: any) => void> = []
  const { appended, agent } = fakeAgent([])
  // Ход открыт, список пуст: событие должно само запустить проверку.
  const events: any[] = []
  ;(agent.session as any).snapshotEvents = () => events
  const ctx: any = fakeContext({ list: () => [agent] })
  ctx.on = (name: string, listener: any) => {
    if (name === 'session/event') listeners.push(listener)
    return () => {}
  }
  const realSetInterval = globalThis.setInterval
  globalThis.setInterval = (() => 0) as any
  try {
    apply(ctx, { checkIntervalSeconds: 30 })
  } finally {
    globalThis.setInterval = realSetInterval
  }

  events.push(
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { content: [{ type: 'text', text: 'сделай задачу' }] } },
    { type: 'step/start', seq: 3, data: {} },
  )
  for (const listener of listeners) listener(agent.session, { type: 'turn/start', seq: 1, data: { turn: 1 } })
  await new Promise(resolve => setTimeout(resolve, 40))
  assert.equal(appended.length, 1, 'на turn/start список должен записаться сразу')

  // Повторный список пришёл от агента — событие step/end не должно писать лишнего.
  events.push({ type: 'todo/write', seq: 4, time: Date.now(), data: { todos: appended[0]!.data.todos } })
  for (const listener of listeners) listener(agent.session, { type: 'step/end', seq: 4, data: {} })
  await new Promise(resolve => setTimeout(resolve, 40))
  assert.equal(appended.length, 1, 'без изменений повторной записи быть не должно')
})

test('модель недоступна — список всё равно появляется', async () => {
  const { appended, agent } = fakeAgent(eventsWithTurn)
  await tick(fakeContext({ list: () => [agent] }, { llm: undefined }))
  assert.equal(appended.length, 1)
})

test('настройки: 800 токенов, лимит напоминаний и зеркалирование по умолчанию', () => {
  const settings = resolveSettings({})
  assert.equal(settings.llmMaxOutputTokens, 800)
  assert.equal(settings.maxNudgesPerTurn, 2)
  assert.equal(settings.mirrorTeamTasks, true)
})

test('список агента не перезаписывается на просроченном refresh', async () => {
  const now = Date.now()
  const { appended, agent } = fakeAgent([
    { type: 'turn/start', seq: 1, time: now - 120_000, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { content: [{ type: 'text', text: 'сделай' }] } },
    {
      type: 'todo/write',
      seq: 3,
      time: now - 90_000,
      data: { todos: [{ content: 'мой план', status: 'in_progress' }] },
    },
    { type: 'step/start', seq: 4, data: { turn: 1, step: 1 } },
  ])
  await tick(fakeContext({ list: () => [agent] }))
  assert.equal(appended.length, 0)
})

test('Shared tasks зеркалируются без LLM и без напоминаний', async () => {
  const now = Date.now()
  const { appended, agent } = fakeAgent([
    { type: 'turn/start', seq: 1, time: now, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { content: [{ type: 'text', text: 'сделай' }] } },
    { type: 'tool/call', seq: 3, time: now, data: { turn: 1, step: 1, name: 'team_task_create', arguments: '{}' } },
    {
      type: 'team/task',
      seq: 4,
      time: now,
      data: {
        version: 2,
        teamId: 'team',
        task: {
          id: 't1', revision: 1, subject: 'починить тесты', status: 'in_progress', blockedBy: [], writeScopes: [],
        },
      },
    },
  ])
  const injected: any[] = []
  ;(agent as any).inject = (message: any) => { injected.push(message) }
  let llmCalls = 0
  const ctx: any = fakeContext({ list: () => [agent] })
  ctx.get = (name: string) => name === 'llm'
    ? { prepareCall: () => { llmCalls += 1; throw new Error('LLM не должен вызываться') } }
    : undefined

  await tick(ctx)

  assert.equal(llmCalls, 0)
  assert.equal(injected.length, 0)
  assert.equal(appended.length, 1)
  assert.deepEqual(appended[0]?.data.todos, [{ content: 'починить тесты', status: 'in_progress' }])
  const { readFile } = await import('node:fs/promises')
  const journal = JSON.parse(await readFile(runtimeState().journalPath, 'utf8'))
  assert.equal(journal.entries[0].action, 'mirror')
})

test('mirrorTeamTasks: false — доска игнорируется, работает обычный путь', async () => {
  const now = Date.now()
  const { appended, agent } = fakeAgent([
    { type: 'turn/start', seq: 1, time: now, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { content: [{ type: 'text', text: 'сделай отчёт' }] } },
    { type: 'tool/call', seq: 3, time: now, data: { turn: 1, step: 1, name: 'team_task_create', arguments: '{}' } },
    {
      type: 'team/task',
      seq: 4,
      time: now,
      data: {
        version: 2,
        teamId: 'team',
        task: {
          id: 't1', revision: 1, subject: 'починить тесты', status: 'pending', blockedBy: [], writeScopes: [],
        },
      },
    },
  ])
  await tick(fakeContext({ list: () => [agent] }), { mirrorTeamTasks: false })
  assert.equal(appended.length, 1)
  assert.notEqual(appended[0]?.data.todos[0]?.content, 'починить тесты')
})

test('напоминания: лимит за ход и требование прогресса', async () => {
  const base = Date.now()
  const spy = vi.spyOn(Date, 'now').mockReturnValue(base)
  const { appended, events, agent } = fakeAgent([
    { type: 'turn/start', seq: 1, time: base, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { content: [{ type: 'text', text: 'сделай' }] } },
    { type: 'step/start', seq: 3, data: { turn: 1, step: 1 } },
  ])
  const injected: any[] = []
  ;(agent as any).inject = (message: any) => { injected.push(message) }
  let calls = 0
  const ctx: any = fakeContext({ list: () => [agent] })
  ctx.get = (name: string) => name === 'llm'
    ? {
        prepareCall: async () => ({
          config: {},
          stream: async function* () {
            calls += 1
            yield {
              type: 'text-delta',
              text: JSON.stringify({ todos: [{ content: `шаг ${calls}`, status: 'in_progress' }] }),
            }
            yield { type: 'finish' }
          },
        }),
      }
    : undefined
  const tickOnce = start(ctx, {
    curator: 'llm',
    refreshSeconds: 60,
    llmMinIntervalSeconds: 10,
    nudgeAfterSeconds: 60,
    maxNudgesPerTurn: 2,
  })

  try {
    await tickOnce() // список 1 + напоминание 1
    assert.equal(injected.length, 1)

    spy.mockReturnValue(base + 61_000)
    await tickOnce() // список 2, но прогресса нет — напоминание не шлётся
    assert.equal(injected.length, 1)

    events.push({ type: 'step/end', seq: 10, time: base + 61_500, data: { turn: 1, step: 1 } })
    spy.mockReturnValue(base + 122_000)
    await tickOnce() // список 3 + напоминание 2 после step/end
    assert.equal(injected.length, 2)

    spy.mockReturnValue(base + 183_000)
    await tickOnce() // список 4, но потолок 2 за ход
    assert.equal(injected.length, 2)
    assert.equal(appended.length, 4)
  } finally {
    spy.mockRestore()
  }
})

test('метрики: ход, правки и ответ маршрута', async () => {
  const t0 = Date.now()
  const listeners: Array<(session: any, event: any) => void> = []
  const routes: any[] = []
  const { appended, agent } = fakeAgent([
    { type: 'turn/start', seq: 1, time: t0, data: { turn: 1 } },
    { type: 'session/title', seq: 2, data: { title: 'Сессия' } },
    { type: 'user/message', seq: 3, data: { content: [{ type: 'text', text: 'сделай' }] } },
    { type: 'step/start', seq: 4, data: { turn: 1, step: 1 } },
  ])
  let lastTodos: any = null
  const originalAppend = agent.session.append
  ;(agent.session as any).append = (type: string, data: any): any => {
    if (type === 'todo/write') lastTodos = data.todos
    return originalAppend(type, data)
  }
  const ctx: any = {
    agents: { list: () => [agent] },
    logger: { warn() {}, error() {}, info() {} },
    on: (name: string, listener: any) => {
      if (name === 'session/event') listeners.push(listener)
      return () => {}
    },
    effect: (create: () => () => void) => create(),
    inject: (names: string[], callback: (inner: any) => void): (() => void) => {
      if (!names.includes('webServer')) return () => {}
      callback({
        webServer: { register: (route: any) => { routes.push(route); return () => {} } },
        on: () => () => {},
        effect: (create: () => () => void) => create(),
      })
      return () => {}
    },
    get: (name: string) => name === 'sessionProjections' ? { stateOf: () => lastTodos } : undefined,
  }
  const timers: Array<() => void> = []
  const realSetInterval = globalThis.setInterval
  globalThis.setInterval = ((fn: () => void) => { timers.push(fn); return 0 }) as any
  resetRuntimeStateForTests()
  try {
    apply(ctx, { checkIntervalSeconds: 5, nudgeAgents: false })
  } finally {
    globalThis.setInterval = realSetInterval
  }

  timers[0]?.()
  await new Promise(resolve => setTimeout(resolve, 60))
  assert.equal(appended.length, 1)
  assert.equal(routes.length, 1)

  const endedAt = t0 + 5000
  for (const listener of listeners) {
    listener(agent.session, { type: 'turn/end', time: endedAt, data: { turn: 1, reason: 'done' } })
  }
  assert.equal(appended.length, 2, 'promote пишет закрытый список')
  assert.equal(appended[1]?.data.todos[0]?.status, 'completed')

  const request = new Request('http://127.0.0.1/todo-watch/nudges', {
    headers: { 'x-todo-watch-token': runtimeState().pageToken },
  })
  const response = await routes[0]!.resource(request)
  assert.equal(response.status, 200)
  const payload = await response.json() as any
  assert.equal(payload.metrics.projection.status, 'ok')
  assert.equal(payload.metrics.projection.agents, 1)
  assert.equal(payload.metrics.projection.curator, 'llm')
  assert.equal(payload.metrics.turns.length, 1)
  assert.equal(payload.metrics.turns[0].sessionId, 'session-1')
  assert.equal(payload.metrics.turns[0].title, 'Сессия')
  assert.equal(payload.metrics.turns[0].durationSec, 5)
  assert.equal(payload.metrics.turns[0].edits, 2)
  assert.ok(payload.metrics.memory.rssMb > 0)
  assert.ok(payload.metrics.memory.peakRssMb > 0)
})

test('ответ модели не перезаписывает список, записанный агентом во время вызова', async () => {
  const now = Date.now()
  const { appended, events, agent } = fakeAgent([
    { type: 'turn/start', seq: 1, time: now, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { content: [{ type: 'text', text: 'сделай' }] } },
    { type: 'step/start', seq: 3, data: { turn: 1, step: 1 } },
  ])
  const ctx: any = fakeContext({ list: () => [agent] })
  ctx.get = (name: string) => name === 'llm'
    ? {
        prepareCall: async () => ({
          config: {},
          stream: async function* () {
            // Пока модель отвечает, агент сам записал список в этом ходе.
            events.push({
              type: 'todo/write',
              seq: 10,
              time: Date.now(),
              data: { todos: [{ content: 'мой план', status: 'in_progress' }] },
            })
            yield { type: 'text-delta', text: '{"todos":[{"content":"чужой план","status":"in_progress"}]}' }
            yield { type: 'finish' }
          },
        }),
      }
    : undefined

  await tick(ctx)
  assert.equal(appended.length, 0)
})

test('сбой модели не даёт эвристике перетереть запись агента', async () => {
  const now = Date.now()
  const { appended, events, agent } = fakeAgent([
    { type: 'turn/start', seq: 1, time: now, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { content: [{ type: 'text', text: 'сделай' }] } },
    { type: 'step/start', seq: 3, data: { turn: 1, step: 1 } },
  ])
  const ctx: any = fakeContext({ list: () => [agent] })
  ctx.get = (name: string) => name === 'llm'
    ? {
        prepareCall: async () => ({
          config: {},
          stream: async function* () {
            events.push({
              type: 'todo/write',
              seq: 10,
              time: Date.now(),
              data: { todos: [{ content: 'мой план', status: 'in_progress' }] },
            })
            throw new Error('модель оборвалась')
          },
        }),
      }
    : undefined

  await tick(ctx)
  assert.equal(appended.length, 0)
})
