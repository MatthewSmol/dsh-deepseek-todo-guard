/**
 * Чтение лога: автор списка, счётчики хода и доска Shared tasks.
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { readSession, todoKey } from '../watch/read.js'
import type { TodoItem } from '../watch/types.js'

const T0 = 1_800_000_000_000
const written: TodoItem[] = [{ content: 'делаю', status: 'in_progress' }]

/** Событие лога с данными. */
function event(type: string, time: number, data: unknown = {}, seq = 1): any {
  return { type, seq, time, data }
}

test('todoKey: стабильная сигнатура содержимого и статусов', () => {
  assert.equal(todoKey(null), '')
  assert.equal(todoKey(written), JSON.stringify([['делаю', 'in_progress']]))
  assert.notEqual(todoKey(written), todoKey([{ content: 'делаю', status: 'completed' }]))
})

test('автор последней записи: сигнатура сторожа отличает агента', () => {
  const events = [
    event('turn/start', T0, { turn: 1 }),
    event('todo/write', T0 + 1000, { todos: written }),
  ]
  assert.equal(readSession(events, todoKey(written)).writtenByAgent, false)
  assert.equal(readSession(events, todoKey([{ content: 'другое', status: 'pending' }])).writtenByAgent, true)
  // Состояние сторожа потеряно после перезапуска: безопаснее считать автором агента.
  assert.equal(readSession(events).writtenByAgent, true)
  assert.equal(readSession([event('turn/start', T0, { turn: 1 })]).writtenByAgent, false)
})

test('turn/start сбрасывает авторство, счётчики и начало хода', () => {
  const view = readSession([
    event('turn/start', T0, { turn: 1 }),
    event('todo/write', T0 + 1000, { todos: written }),
    event('step/end', T0 + 2000, { turn: 1, step: 1 }),
    event('tool/call', T0 + 3000, { turn: 1, step: 1, name: 'bash', arguments: '{}' }),
    event('turn/end', T0 + 4000, { turn: 1 }),
    event('turn/start', T0 + 5000, { turn: 2 }),
  ])
  assert.equal(view.turn, 2)
  assert.equal(view.turnStartedAt, T0 + 5000)
  assert.equal(view.lastWriteKey, null)
  assert.equal(view.writtenByAgent, false)
  assert.equal(view.wroteThisTurn, false)
  assert.equal(view.stepsDone, 0)
  assert.equal(view.toolCallCount, 0)
  assert.equal(view.teamActiveThisTurn, false)
})

test('счётчики хода: step/end и tool/call, включая team_task_*', () => {
  const view = readSession([
    event('turn/start', T0, { turn: 1 }),
    event('step/end', T0 + 1, { turn: 1, step: 1 }),
    event('step/end', T0 + 2, { turn: 1, step: 2 }),
    event('tool/call', T0 + 3, { turn: 1, step: 2, name: 'bash', arguments: '{}' }),
    event('tool/call', T0 + 4, { turn: 1, step: 2, name: 'team_task_create', arguments: '{}' }),
  ])
  assert.equal(view.stepsDone, 2)
  assert.equal(view.toolCallCount, 2)
  assert.equal(view.teamActiveThisTurn, true)
  assert.deepEqual(view.toolNames, ['bash', 'team_task_create'])
})

test('доска Shared tasks: последняя ревизия, deleted скрывается', () => {
  const view = readSession([
    event('team/mode', T0, { enabled: true }),
    event('team/task', T0 + 1, {
      version: 2,
      teamId: 'team',
      task: { id: 't1', revision: 1, subject: 'раз', status: 'pending', blockedBy: [], writeScopes: [] },
    }),
    event('team/task', T0 + 2, {
      version: 2,
      teamId: 'team',
      task: { id: 't1', revision: 2, subject: 'раз готово', status: 'completed', blockedBy: [], writeScopes: [] },
    }),
    event('team/task', T0 + 3, {
      version: 2,
      teamId: 'team',
      task: { id: 't2', revision: 1, subject: 'два', status: 'pending', blockedBy: [], writeScopes: [] },
    }),
    event('team/task', T0 + 4, {
      version: 2,
      teamId: 'team',
      task: { id: 't2', revision: 2, subject: 'два', status: 'deleted', blockedBy: [], writeScopes: [] },
    }),
  ])
  assert.equal(view.teamEnabled, true)
  assert.equal(view.teamActiveThisTurn, true)
  assert.deepEqual(view.teamTasks, [{ id: 't1', subject: 'раз готово', status: 'completed' }])
})

test('team/mode выключает доску, негодные задачи отбрасываются', () => {
  const view = readSession([
    event('team/mode', T0, { enabled: false }),
    event('team/task', T0 + 1, { version: 2, teamId: 'team', task: { id: '', subject: 'x', status: 'pending' } }),
    event('team/task', T0 + 2, { version: 2, teamId: 'team', task: { id: 't3', subject: 'ок', status: 'странный' } }),
  ])
  assert.equal(view.teamEnabled, false)
  assert.deepEqual(view.teamTasks, [])
})

test('автор по seq: агент записал дословно тот же список', () => {
  const events = [
    event('turn/start', T0, { turn: 1 }, 1),
    event('todo/write', T0 + 1000, { todos: written }, 5),
  ]
  // Сторож писал этот же список раньше (seq 5) — запись его.
  assert.equal(readSession(events, todoKey(written), 5).writtenByAgent, false)
  // Сторож писал раньше (seq 4), а последнюю запись сделал агент.
  assert.equal(readSession(events, todoKey(written), 4).writtenByAgent, true)
})

test('team/task: чужая версия или пустой teamId игнорируются', () => {
  const view = readSession([
    event('team/task', T0, {
      version: 1,
      teamId: 'team',
      task: { id: 't1', revision: 1, subject: 'старый формат', status: 'pending' },
    }),
    event('team/task', T0 + 1, {
      version: 2,
      teamId: '',
      task: { id: 't2', revision: 1, subject: 'без доски', status: 'pending' },
    }),
  ])
  assert.deepEqual(view.teamTasks, [])
})
