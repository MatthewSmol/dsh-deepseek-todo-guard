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
  /** Когда агенту последний раз напоминали про список, мс эпохи. */
  readonly lastNudged: Map<string, number>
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
    lastNudged: new Map(),
    projection: 'pending',
  }
  return state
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
