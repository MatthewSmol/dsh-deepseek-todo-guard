/**
 * Состояние сторожа, общее на процесс.
 *
 * Cordis может перезагрузить строку плагина, не перезапуская сервер: новый
 * вызов `apply` в том же процессе получает новый контекст. Если журнал и токен
 * создавать внутри `apply`, получаются две независимые копии: одна пишет
 * подсказки, другая обслуживает маршрут панели и отдаёт пустой список.
 *
 * Поэтому журнал, токен страницы и отметка о регистрации маршрута живут в
 * модуле: все активации плагина в процессе делят одно состояние.
 */

import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createJournal, parseJournal, serializeJournal, type Journal, type NudgeRecord } from './journal.js'
import type { WatchMetrics } from './route.js'

/** Итог одного завершённого хода для карточки ресурсов. */
export interface TurnStat {
  /** Время завершения хода, мс эпохи. */
  readonly at: number
  /** Сессия, в которой прошёл ход. */
  readonly sessionId: string
  /** Название сессии, если оно известно. */
  readonly title?: string
  /** Длительность хода в секундах. */
  readonly durationSec: number
  /** Сколько правок списка сделал сторож за ход (напоминания не считаются). */
  readonly edits: number
}

/** Счётчики напоминаний по одной сессии в одном ходе. */
export interface NudgeCounter {
  /** Номер хода, к которому относятся счётчики. */
  readonly turn: number
  /** Сколько напоминаний отправлено в этом ходе. */
  readonly count: number
  /** `step/end` на момент последнего напоминания. */
  readonly stepEnds: number
  /** `tool/call` на момент последнего напоминания. */
  readonly toolCalls: number
}

/** Сколько последних ходов показывает панель. */
export const MAX_TURNS = 5

/** Общее состояние процесса. */
export interface RuntimeState {
  /** Журнал подсказок; один на процесс. */
  readonly journal: Journal
  /** Одноразовый токен страницы. */
  readonly pageToken: string
  /** Адрес файла журнала. */
  readonly journalPath: URL
  /** Адрес маячка живости. */
  readonly alivePath: URL
  /** Зарегистрирован ли уже маршрут панели. */
  routeRegistered: boolean
  /** Подписи последних записей по сессиям: защита от дублей при двух таймерах. */
  readonly lastWritten: Map<string, string>
  /** `seq` последней записи сторожа: точнее сигнатуры при совпавших списках. */
  readonly lastWrittenSeq: Map<string, number>
  /** В каком ходе сторож последний раз писал список по сессии. */
  readonly lastWrittenTurn: Map<string, number>
  /** Когда агенту последний раз напоминали про список, мс эпохи. */
  readonly lastNudged: Map<string, number>
  /** Счётчики напоминаний текущего хода по сессиям. */
  readonly nudgeCounters: Map<string, NudgeCounter>
  /** Сколько правок списка сторож сделал в текущем ходе по сессии. */
  readonly turnEdits: Map<string, { readonly turn: number; readonly count: number }>
  /** Пик RSS за время работы процесса, байты. */
  peakRssBytes: number
  /** Последние завершённые ходы, новые первыми. */
  readonly turns: TurnStat[]
  /** Снимок метрик для маршрута; обновляется каждой активацией плагина. */
  metrics?: () => WatchMetrics
  /** Итог последней сверки записи с проекцией `todos` — попадает в маячок. */
  projection: 'ok' | 'missing' | 'pending'
}

/** Единственный экземпляр состояния. */
let state: RuntimeState | undefined

/**
 * Адрес файла состояния: рядом с пакетом, а в тестах — в каталоге из
 * `TODO_WATCH_STATE_DIR`, чтобы прогон не трогал боевой журнал.
 * @param name - имя файла.
 * @returns адрес файла.
 */
function stateFile(name: string): URL {
  const directory = process.env.TODO_WATCH_STATE_DIR
  return typeof directory === 'string' && directory.trim() !== ''
    ? pathToFileURL(join(resolve(directory.trim()), name))
    : new URL(`../${name}`, import.meta.url)
}

/** Прочитать журнал с диска, если он есть. */
function loadJournal(path: URL): NudgeRecord[] {
  try {
    return parseJournal(readFileSync(path, 'utf8'))
  } catch {
    return []
  }
}

/**
 * Получить состояние процесса, создав его при первом обращении.
 * @returns общее состояние.
 */
export function runtimeState(): RuntimeState {
  if (state !== undefined) return state
  const journalPath = stateFile('.nudges.json')
  const alivePath = stateFile('.watch-alive.json')
  const journal = createJournal({
    initial: loadJournal(journalPath),
    onChange: (entries) => {
      try {
        writeFileSync(journalPath, serializeJournal(entries), 'utf8')
      } catch { /* журнал не должен мешать подсказкам */ }
    },
  })
  state = {
    journal,
    pageToken: randomUUID(),
    journalPath,
    alivePath,
    routeRegistered: false,
    lastWritten: new Map(),
    lastWrittenSeq: new Map(),
    lastWrittenTurn: new Map(),
    lastNudged: new Map(),
    nudgeCounters: new Map(),
    turnEdits: new Map(),
    peakRssBytes: 0,
    turns: [],
    projection: 'pending',
  }
  return state
}

/**
 * Запомнить пик RSS за время работы процесса.
 * @param bytes - текущий RSS, байты.
 * @returns пик RSS, байты.
 */
export function notePeakRss(bytes: number): number {
  const shared = runtimeState()
  if (Number.isFinite(bytes) && bytes > shared.peakRssBytes) shared.peakRssBytes = bytes
  return shared.peakRssBytes
}

/**
 * Добавить завершённый ход в историю панели.
 * @param stat - итог хода.
 */
export function recordTurn(stat: TurnStat): void {
  const shared = runtimeState()
  const last = shared.turns[0]
  // Повторный turn/end от двух активаций не должен давать две строки.
  if (last !== undefined && last.sessionId === stat.sessionId && last.at === stat.at) return
  shared.turns.unshift(stat)
  if (shared.turns.length > MAX_TURNS) shared.turns.length = MAX_TURNS
}

/** Сбросить состояние и файлы — только для тестов. */
export function resetRuntimeStateForTests(): void {
  const journalPath = stateFile('.nudges.json')
  const alivePath = stateFile('.watch-alive.json')
  state = undefined
  try {
    rmSync(journalPath, { force: true })
    rmSync(alivePath, { force: true })
  } catch { /* тестовое окружение может не иметь файлов */ }
}
