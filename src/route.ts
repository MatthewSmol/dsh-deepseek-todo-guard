/**
 * HTTP-эндпоинт журнала для панели в сайдбаре.
 *
 * Панель — обычная страница в браузере, поэтому данные отдаёт маршрут на том же
 * loopback-сервере. Авторизации шлюза у такого маршрута нет, поэтому доступ
 * закрыт одноразовым токеном, который хост подставляет в HTML страницы через
 * `webserver/index-inject` (глобал `__TODO_WATCH__`). Токен меняется на каждом
 * старте процесса: старая вкладка получит 403 и покажет «нет связи».
 */

import type { Journal, NudgeRecord } from './journal.js'

/** Путь маршрута журнала. */
export const NUDGES_PATH = '/todo-watch/nudges'

/** Имя глобала, который страница читает перед запросом. */
export const PAGE_GLOBAL = '__TODO_WATCH__'

/** Имя заголовка с токеном. */
export const TOKEN_HEADER = 'x-todo-watch-token'

/** Тело ответа журнала. */
export interface NudgePayload {
  /** Версия формата ответа. */
  readonly version: 1
  /** Время ответа, мс эпохи — панель показывает «обновлено …». */
  readonly at: number
  /** Сколько записей запрошено к показу. */
  readonly historySize: number
  /** Записи, новые первыми. */
  readonly entries: NudgeRecord[]
  /** Ресурсы процесса, статус проекции и последние ходы. */
  readonly metrics: WatchMetrics
}

/** Память процесса в мегабайтах, округлённая до 0.1. */
export interface MemoryMetrics {
  /** Текущий RSS, МБ. */
  readonly rssMb: number
  /** Занятая куча JS, МБ. */
  readonly heapUsedMb: number
  /** Выделенная куча JS, МБ. */
  readonly heapTotalMb: number
  /** Пик RSS за время работы процесса, МБ. */
  readonly peakRssMb: number
}

/** Сводка состояния сторожа. */
export interface ProjectionMetrics {
  /** Итог последней сверки с проекцией `todos`. */
  readonly status: 'ok' | 'missing' | 'pending'
  /** Сколько живых агентов видит реестр. */
  readonly agents: number
  /** Кто даёт формулировки. */
  readonly curator: 'llm' | 'heuristic'
}

/** Итог одного завершённого хода. */
export interface TurnMetrics {
  /** Сессия хода. */
  readonly sessionId: string
  /** Название сессии, если известно. */
  readonly title?: string
  /** Длительность хода в секундах, до 0.1. */
  readonly durationSec: number
  /** Сколько правок списка сделал сторож (без напоминаний). */
  readonly edits: number
}

/** Метрики панели в ответе маршрута. */
export interface WatchMetrics {
  /** Память процесса. */
  readonly memory: MemoryMetrics
  /** Статус проекции, агенты и режим куратора. */
  readonly projection: ProjectionMetrics
  /** Последние завершённые ходы, новые первыми. */
  readonly turns: TurnMetrics[]
}

/** Сырые значения для сборки метрик (память — в байтах). */
export interface MetricsInput {
  /** Снимок `process.memoryUsage()`. */
  readonly memory: { readonly rss: number; readonly heapUsed: number; readonly heapTotal: number }
  /** Пик RSS, байты. */
  readonly peakRssBytes: number
  /** Статус проекции. */
  readonly projection: 'ok' | 'missing' | 'pending'
  /** Число живых агентов. */
  readonly agents: number
  /** Режим куратора. */
  readonly curator: 'llm' | 'heuristic'
  /** Последние ходы, новые первыми. */
  readonly turns: readonly {
    readonly sessionId: string
    readonly title?: string
    readonly durationSec: number
    readonly edits: number
  }[]
}

/** Сколько ходов показывать. */
export const MAX_TURN_METRICS = 5

/** Мегабайты с одним знаком после запятой; мусор превращается в 0. */
function megabytes(bytes: number): number {
  if (!Number.isFinite(bytes) || bytes <= 0) return 0
  return Math.round((bytes / (1024 * 1024)) * 10) / 10
}

/** Неотрицательное целое. */
function whole(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0
}

/** Секунды с одним знаком после запятой. */
function seconds(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0
  return Math.round(value * 10) / 10
}

/**
 * Собрать метрики панели из снимка состояния.
 * @param input - память, проекция, агенты, куратор и последние ходы.
 * @returns готовый объект `metrics` для ответа маршрута.
 */
export function buildMetrics(input: MetricsInput): WatchMetrics {
  const turns = input.turns.slice(0, MAX_TURN_METRICS).map(turn => ({
    sessionId: turn.sessionId,
    ...turn.title === undefined || turn.title.trim() === '' ? {} : { title: turn.title },
    durationSec: seconds(turn.durationSec),
    edits: whole(turn.edits),
  }))
  return {
    memory: {
      rssMb: megabytes(input.memory.rss),
      heapUsedMb: megabytes(input.memory.heapUsed),
      heapTotalMb: megabytes(input.memory.heapTotal),
      peakRssMb: megabytes(input.peakRssBytes),
    },
    projection: {
      status: input.projection,
      agents: whole(input.agents),
      curator: input.curator === 'heuristic' ? 'heuristic' : 'llm',
    },
    turns,
  }
}

/**
 * Нулевые метрики: маршрут успевает ответить, даже если снимок ещё не создан.
 * @returns метрики с нулями и статусом `pending`.
 */
export function emptyMetrics(): WatchMetrics {
  return buildMetrics({
    memory: { rss: 0, heapUsed: 0, heapTotal: 0 },
    peakRssBytes: 0,
    projection: 'pending',
    agents: 0,
    curator: 'llm',
    turns: [],
  })
}

/**
 * Собрать тело ответа из журнала.
 * @param journal - журнал подсказок.
 * @param historySize - сколько записей показывать.
 * @param metrics - снимок ресурсов и статуса.
 * @param now - текущее время, мс эпохи.
 * @returns тело ответа.
 */
export function nudgePayload(
  journal: Journal,
  historySize: number,
  metrics: WatchMetrics,
  now: number = Date.now(),
): NudgePayload {
  return { version: 1, at: now, historySize, entries: journal.list(historySize), metrics }
}

/**
 * Ответ на запрос журнала.
 *
 * Разрешены только GET и HEAD; токен сравнивается целиком; содержимое не
 * кэшируется, чтобы панель всегда видела свежие подсказки и метрики.
 * @param request - входящий запрос Fetch.
 * @param journal - журнал подсказок.
 * @param historySize - сколько записей показывать.
 * @param token - ожидаемый токен страницы.
 * @param metrics - снимок ресурсов и статуса на момент ответа.
 * @returns ответ с JSON либо отказ.
 */
export function journalResponse(
  request: Request,
  journal: Journal,
  historySize: number,
  token: string,
  metrics: WatchMetrics,
): Response {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return json({ error: 'method_not_allowed' }, 405, { allow: 'GET, HEAD' })
  }
  const provided = request.headers.get(TOKEN_HEADER)
  if (provided === null || provided !== token) {
    return json({ error: 'forbidden' }, 403)
  }
  const payload = nudgePayload(journal, historySize, metrics)
  if (request.method === 'HEAD') return new Response(null, { status: 200, headers: headers() })
  return json(payload, 200)
}

/** Заголовки ответа журнала: без кэша и с явным типом. */
function headers(extra: Record<string, string> = {}): Headers {
  return new Headers({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra })
}

/**
 * JSON-ответ с общими заголовками.
 * @param body - тело.
 * @param status - код ответа.
 * @param extra - дополнительные заголовки.
 * @returns ответ.
 */
function json(body: unknown, status: number, extra: Record<string, string> = {}): Response {
  return new Response(`${JSON.stringify(body)}\n`, { status, headers: headers(extra) })
}
