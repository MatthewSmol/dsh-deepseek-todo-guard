/**
 * Маршрут журнала: токен страницы, коды ответов, отсутствие кэша и метрики.
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { createJournal, type NudgeRecord } from '../journal.js'
import {
  buildMetrics,
  emptyMetrics,
  journalResponse,
  NUDGES_PATH,
  nudgePayload,
  PAGE_GLOBAL,
  TOKEN_HEADER,
  type WatchMetrics,
} from '../route.js'

const TOKEN = 'token-1'

/** Метрики, которые хост отдаёт вместе с журналом. */
function metricsFixture(): WatchMetrics {
  return buildMetrics({
    memory: {
      rss: 550 * 1024 * 1024,
      heapUsed: 100.5 * 1024 * 1024,
      heapTotal: 200 * 1024 * 1024,
    },
    peakRssBytes: 600 * 1024 * 1024,
    projection: 'ok',
    agents: 2,
    curator: 'llm',
    turns: [{ sessionId: 'session-1', title: 'Сессия', durationSec: 12.34, edits: 2 }],
  })
}

/** Журнал с одной записью. */
function journalWithEntry(): ReturnType<typeof createJournal> {
  const journal = createJournal()
  const record: NudgeRecord = {
    at: 1_800_000_000_000,
    sessionId: 'session-1',
    action: 'create',
    source: 'model',
    items: 2,
    reason: 'в этом ходе списка нет',
  }
  journal.push(record)
  return journal
}

/** Запрос к маршруту. */
function request(method = 'GET', token?: string): Request {
  const headers = new Headers()
  if (token !== undefined) headers.set(TOKEN_HEADER, token)
  return new Request(`http://127.0.0.1${NUDGES_PATH}`, { method, headers })
}

test('GET с верным токеном отдаёт журнал', async () => {
  const response = journalResponse(request('GET', TOKEN), journalWithEntry(), 5, TOKEN, metricsFixture())
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  const payload = await response.json() as any
  assert.equal(payload.version, 1)
  assert.equal(payload.historySize, 5)
  assert.equal(payload.entries.length, 1)
  assert.equal(payload.entries[0].sessionId, 'session-1')
})

test('GET отдаёт метрики памяти, проекции и ходов', async () => {
  const response = journalResponse(request('GET', TOKEN), journalWithEntry(), 5, TOKEN, metricsFixture())
  const payload = await response.json() as any
  assert.deepEqual(payload.metrics.memory, {
    rssMb: 550,
    heapUsedMb: 100.5,
    heapTotalMb: 200,
    peakRssMb: 600,
  })
  assert.deepEqual(payload.metrics.projection, { status: 'ok', agents: 2, curator: 'llm' })
  assert.deepEqual(payload.metrics.turns, [{ sessionId: 'session-1', title: 'Сессия', durationSec: 12.3, edits: 2 }])
})

test('buildMetrics: округление до 0.1, мусор в 0 и не больше 5 ходов', () => {
  const metrics = buildMetrics({
    memory: { rss: 123.456 * 1024 * 1024, heapUsed: Number.NaN, heapTotal: -5 },
    peakRssBytes: 1025.06 * 1024 * 1024,
    projection: 'missing',
    agents: 2.9,
    curator: 'heuristic',
    turns: Array.from({ length: 6 }, (_, index) => ({
      sessionId: `s${index}`,
      durationSec: 1.26,
      edits: 1,
    })),
  })
  assert.equal(metrics.memory.rssMb, 123.5)
  assert.equal(metrics.memory.heapUsedMb, 0)
  assert.equal(metrics.memory.heapTotalMb, 0)
  assert.equal(metrics.memory.peakRssMb, 1025.1)
  assert.deepEqual(metrics.projection, { status: 'missing', agents: 2, curator: 'heuristic' })
  assert.equal(metrics.turns.length, 5)
  assert.equal(metrics.turns[0]?.durationSec, 1.3)
})

test('emptyMetrics: нули и статус pending', () => {
  const metrics = emptyMetrics()
  assert.equal(metrics.memory.rssMb, 0)
  assert.equal(metrics.projection.status, 'pending')
  assert.deepEqual(metrics.turns, [])
})

test('без токена и с чужим токеном — 403', async () => {
  const metrics = metricsFixture()
  assert.equal(journalResponse(request('GET'), journalWithEntry(), 5, TOKEN, metrics).status, 403)
  assert.equal(journalResponse(request('GET', 'wrong-token'), journalWithEntry(), 5, TOKEN, metrics).status, 403)
  const payload = await journalResponse(request('GET'), journalWithEntry(), 5, TOKEN, metrics).json() as any
  assert.equal(payload.error, 'forbidden')
})

test('POST — 405 с Allow', () => {
  const response = journalResponse(request('POST', TOKEN), journalWithEntry(), 5, TOKEN, metricsFixture())
  assert.equal(response.status, 405)
  assert.equal(response.headers.get('allow'), 'GET, HEAD')
})

test('HEAD отдаёт заголовки без тела', async () => {
  const response = journalResponse(request('HEAD', TOKEN), journalWithEntry(), 5, TOKEN, metricsFixture())
  assert.equal(response.status, 200)
  assert.equal(await response.text(), '')
})

test('payload отдаёт не больше historySize, новые первыми', () => {
  const journal = createJournal()
  for (let index = 0; index < 7; index += 1) {
    journal.push({
      at: index, sessionId: `s${index}`, action: 'refresh', source: 'heuristic', items: 1, reason: 'r',
    })
  }
  const payload = nudgePayload(journal, 5, emptyMetrics(), 42)
  assert.equal(payload.at, 42)
  assert.deepEqual(payload.entries.map(item => item.at), [6, 5, 4, 3, 2])
})

test('имена маршрута и глобала стабильны', () => {
  assert.equal(NUDGES_PATH, '/todo-watch/nudges')
  assert.equal(PAGE_GLOBAL, '__TODO_WATCH__')
})
