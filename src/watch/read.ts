/**
 * Чтение лога сессии: что уже записано и как идёт текущий ход.
 *
 * Один проход по событиям, без подписок и без записи. `snapshotEvents()`
 * помечен в DSH устаревшим, но это единственный синхронный читатель лога в
 * версии 0.2.2; ошибка чтения не должна ломать тик — вызывающий ловит её сам.
 *
 * Автор последнего `todo/write` в ходе определяется сравнением сигнатуры
 * записи с последней записью сторожа (`runtimeState().lastWritten`): сам формат
 * события автора не несёт. Если писал агент, `plan.ts` запрещает refresh до
 * конца хода.
 */

import type { TeamTask, TodoItem, TodoStatus, SessionView } from './types.js'

/** Минимальное лицо события лога, которое нужно сторожу. */
interface LogEvent {
  readonly type: string
  readonly seq?: number
  readonly time?: number
  readonly data?: any
}

/** Статусы задачи на доске Agent Teamwork. */
const TEAM_STATUSES = ['pending', 'in_progress', 'completed', 'deleted'] as const

/** Предел длины формулировки задачи (как у штатного списка). */
const MAX_CONTENT_CHARS = 120

/** Достать текстовые блоки сообщения. */
function textOf(content: unknown): string {
  if (!Array.isArray(content)) return ''
  return content
    .filter((block): block is { type: 'text'; text: string } =>
      typeof block === 'object' && block !== null && (block as any).type === 'text'
      && typeof (block as any).text === 'string')
    .map(block => block.text)
    .join('\n')
    .trim()
}

/** Привести одну задачу к безопасному виду; null — запись негодная. */
function todoOf(raw: any): TodoItem | null {
  if (typeof raw !== 'object' || raw === null) return null
  const content = typeof raw.content === 'string' ? raw.content.trim() : ''
  if (content === '') return null
  const status = raw.status as TodoStatus
  if (status !== 'pending' && status !== 'in_progress' && status !== 'completed') return null
  return { content, status }
}

/**
 * Сигнатура списка: содержимое и статусы. Ею сравниваются запись сторожа и
 * последний `todo/write` в логе, поэтому она же используется как ключ дедупликации.
 * @param todos - список задач или null.
 * @returns стабильная строка; для null — пустая строка.
 */
export function todoKey(todos: readonly TodoItem[] | null): string {
  return todos === null ? '' : JSON.stringify(todos.map(item => [item.content, item.status]))
}

/** Привести задачу доски к безопасному виду; null — запись негодная. */
function teamTaskOf(raw: any): { id: string; subject: string; status: TodoStatus | 'deleted' } | null {
  if (typeof raw !== 'object' || raw === null) return null
  const id = typeof raw.id === 'string' ? raw.id.trim() : ''
  const subject = typeof raw.subject === 'string' ? raw.subject.trim() : ''
  const status = raw.status
  if (id === '' || subject === '') return null
  if (!TEAM_STATUSES.includes(status)) return null
  const clipped = subject.length > MAX_CONTENT_CHARS
    ? `${subject.slice(0, MAX_CONTENT_CHARS - 1)}…`
    : subject
  return { id, subject: clipped, status }
}

/**
 * Собрать состояние сессии из её лога.
 * @param events - события сессии в порядке записи.
 * @param ownKey - сигнатура последней записи сторожа; undefined — записи не было.
 * @param ownSeq - `seq` последней записи сторожа; точнее сигнатуры, когда списки совпали.
 * @returns состояние на конец лога.
 */
export function readSession(events: readonly LogEvent[], ownKey?: string, ownSeq?: number): SessionView {
  let turn = 0
  let todos: TodoItem[] | null = null
  let wroteThisTurn = false
  let writtenAt = 0
  let turnOpen = false
  let stepStarted = false
  let turnStartedAt = 0
  let stepsDone = 0
  let toolCallCount = 0
  let lastWriteKey: string | null = null
  let lastWriteSeq: number | null = null
  let writtenByAgent = false
  let userTexts: string[] = []
  let assistantTexts: string[] = []
  let toolNames: string[] = []
  let title: string | undefined
  let teamEnabled = true
  let teamActiveThisTurn = false
  const team = new Map<string, TeamTask>()
  const teamOrder: string[] = []

  for (const event of events) {
    switch (event.type) {
      case 'turn/start': {
        turn = typeof event.data?.turn === 'number' ? event.data.turn : turn
        turnOpen = true
        wroteThisTurn = false
        stepStarted = false
        userTexts = []
        assistantTexts = []
        toolNames = []
        turnStartedAt = typeof event.time === 'number' ? event.time : 0
        stepsDone = 0
        toolCallCount = 0
        lastWriteKey = null
        lastWriteSeq = null
        writtenByAgent = false
        teamActiveThisTurn = false
        break
      }
      case 'turn/end': {
        turnOpen = false
        break
      }
      case 'step/start': {
        stepStarted = true
        break
      }
      case 'step/end': {
        stepsDone += 1
        break
      }
      case 'todo/write': {
        const raw = Array.isArray(event.data?.todos) ? event.data.todos : []
        const items = raw.map(todoOf).filter((item: TodoItem | null): item is TodoItem => item !== null)
        todos = items
        wroteThisTurn = true
        writtenAt = typeof event.time === 'number' ? event.time : Date.now()
        lastWriteKey = todoKey(items)
        lastWriteSeq = typeof event.seq === 'number' ? event.seq : null
        // Точный признак — тот же `seq`, что у записи сторожа: сигнатуры мало,
        // когда агент пишет дословно тот же список. Без `seq` сравниваем сигнатуру.
        writtenByAgent = ownSeq !== undefined && lastWriteSeq !== null
          ? lastWriteSeq !== ownSeq
          : ownKey !== lastWriteKey
        break
      }
      case 'session/title': {
        const value = event.data?.title
        if (typeof value === 'string' && value.trim() !== '') title = value.trim()
        break
      }
      case 'user/message': {
        const text = textOf(event.data?.content)
        if (text !== '') userTexts.push(text)
        break
      }
      case 'assistant/message': {
        const text = textOf(event.data?.content)
        if (text !== '') assistantTexts.push(text)
        break
      }
      case 'tool/call': {
        const name = event.data?.name
        if (typeof name === 'string') {
          toolNames.push(name)
          toolCallCount += 1
          if (name.startsWith('team_task_')) teamActiveThisTurn = true
        }
        break
      }
      case 'team/mode': {
        if (typeof event.data?.enabled === 'boolean') teamEnabled = event.data.enabled
        break
      }
      case 'team/task': {
        // Чужой формат или другая доска в логе не должны подменять задачи.
        if (event.data?.version !== 2) break
        if (typeof event.data?.teamId !== 'string' || event.data.teamId === '') break
        const parsed = teamTaskOf(event.data?.task)
        if (parsed === null) break
        teamActiveThisTurn = true
        if (!team.has(parsed.id)) teamOrder.push(parsed.id)
        if (parsed.status === 'deleted') team.delete(parsed.id)
        else team.set(parsed.id, { id: parsed.id, subject: parsed.subject, status: parsed.status })
        break
      }
      default:
        break
    }
  }

  const teamTasks = teamOrder
    .map(id => team.get(id))
    .filter((task): task is TeamTask => task !== undefined)

  return {
    turn,
    todos,
    wroteThisTurn,
    writtenAt,
    turnOpen,
    stepStarted,
    turnStartedAt,
    stepsDone,
    toolCallCount,
    lastWriteKey,
    writtenByAgent: lastWriteKey !== null && writtenByAgent,
    teamTasks,
    teamActiveThisTurn,
    teamEnabled,
    userTexts: userTexts.slice(-3),
    assistantTexts: assistantTexts.slice(-3),
    toolNames: toolNames.slice(-20),
    ...title === undefined ? {} : { title },
  }
}

/**
 * Прочитать лог сессии, если он доступен.
 * @param session - сессия агента.
 * @param ownKey - сигнатура последней записи сторожа (из `runtimeState()`).
 * @param ownSeq - `seq` последней записи сторожа (из `runtimeState()`).
 * @returns состояние или null, если лог прочитать нельзя.
 */
export function readView(session: any, ownKey?: string, ownSeq?: number): SessionView | null {
  if (typeof session?.snapshotEvents !== 'function') return null
  const events: LogEvent[] = session.snapshotEvents()
  return readSession(events, ownKey, ownSeq)
}
