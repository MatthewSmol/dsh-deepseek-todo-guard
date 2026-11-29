/**
 * Правила плана: когда создавать, обновлять, закрывать или не трогать список.
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { planAction, sameTodos, teamTodos } from '../watch/plan.js'
import type { SessionView } from '../watch/types.js'

const NOW = 1_800_000_000_000
const options = { refreshSeconds: 60, staleAfterMinutes: 10, promoteOnTurnEnd: true, mirrorTeamTasks: true }

/** Состояние сессии с разумными умолчаниями. */
function view(overrides: Partial<SessionView> = {}): SessionView {
  return {
    turn: 1,
    todos: null,
    wroteThisTurn: false,
    writtenAt: NOW,
    turnOpen: true,
    stepStarted: true,
    turnStartedAt: NOW - 30_000,
    stepsDone: 0,
    toolCallCount: 0,
    lastWriteKey: null,
    writtenByAgent: false,
    teamTasks: [],
    teamActiveThisTurn: false,
    teamEnabled: true,
    userTexts: ['сделай задачу'],
    assistantTexts: [],
    toolNames: [],
    ...overrides,
  }
}

test('нет ходов — ничего не делаем', () => {
  assert.equal(planAction(view({ turn: 0, turnOpen: false }), NOW, options).action, 'none')
})

test('в ходе нет списка — создаём', () => {
  const decision = planAction(view({ todos: null }), NOW, options)
  assert.equal(decision.action, 'create')
})

test('список остался от прошлого хода — заменяем', () => {
  const decision = planAction(view({
    todos: [{ content: 'старое', status: 'completed' }],
    wroteThisTurn: false,
    turn: 2,
  }), NOW, options)
  assert.equal(decision.action, 'refresh')
})

test('агент уже писал список в этом ходе — не трогаем', () => {
  const decision = planAction(view({
    todos: [{ content: 'делаю', status: 'in_progress' }],
    wroteThisTurn: true,
  }), NOW, options)
  assert.equal(decision.action, 'none')
})

test('ход завершён, есть незавершённые — закрываем', () => {
  const decision = planAction(view({
    todos: [{ content: 'делаю', status: 'in_progress' }, { content: 'потом', status: 'pending' }],
    wroteThisTurn: true,
    turnOpen: false,
  }), NOW, options)
  assert.equal(decision.action, 'promote')
})

test('ход завершён, всё выполнено — не трогаем', () => {
  const decision = planAction(view({
    todos: [{ content: 'готово', status: 'completed' }],
    wroteThisTurn: true,
    turnOpen: false,
  }), NOW, options)
  assert.equal(decision.action, 'none')
})

test('закрытие на конце хода можно выключить', () => {
  const decision = planAction(view({
    todos: [{ content: 'делаю', status: 'in_progress' }],
    wroteThisTurn: true,
    turnOpen: false,
  }), NOW, { ...options, promoteOnTurnEnd: false })
  assert.equal(decision.action, 'none')
})

test('идущий ход обновляет список раз в refreshSeconds', () => {
  const fresh = planAction(view({
    todos: [{ content: 'делаю', status: 'in_progress' }],
    wroteThisTurn: true,
    writtenAt: NOW - 30_000,
  }), NOW, options)
  assert.equal(fresh.action, 'none')

  const due = planAction(view({
    todos: [{ content: 'делаю', status: 'in_progress' }],
    wroteThisTurn: true,
    writtenAt: NOW - 61_000,
  }), NOW, options)
  assert.equal(due.action, 'refresh')
  assert.match(due.reason, /по ходу работы/)
})

test('refreshSeconds: 0 отключает обновление идущего хода', () => {
  const decision = planAction(view({
    todos: [{ content: 'делаю', status: 'in_progress' }],
    wroteThisTurn: true,
    writtenAt: NOW - 10 * 60_000,
  }), NOW, { ...options, refreshSeconds: 0 })
  assert.equal(decision.action, 'none')
})

test('простой: список обновляется по staleAfterMinutes', () => {
  const decision = planAction(view({
    todos: [{ content: 'делаю', status: 'in_progress' }],
    wroteThisTurn: true,
    turnOpen: false,
    writtenAt: NOW - 11 * 60_000,
  }), NOW, { ...options, promoteOnTurnEnd: false })
  assert.equal(decision.action, 'refresh')
  assert.match(decision.reason, /давно не обновлялся/)
})

test('простой: порог 0 выключает проверку устаревания', () => {
  const decision = planAction(view({
    todos: [{ content: 'делаю', status: 'in_progress' }],
    wroteThisTurn: true,
    turnOpen: false,
    writtenAt: NOW - 10 * 60 * 60_000,
  }), NOW, { ...options, staleAfterMinutes: 0, promoteOnTurnEnd: false })
  assert.equal(decision.action, 'none')
})

test('sameTodos сравнивает содержимое и статусы', () => {
  const a = [{ content: 'a', status: 'pending' }, { content: 'b', status: 'completed' }]
  assert.equal(sameTodos(a, [...a]), true)
  assert.equal(sameTodos(a, [{ content: 'a', status: 'completed' }, { content: 'b', status: 'completed' }]), false)
  assert.equal(sameTodos(a, [{ content: 'a', status: 'pending' }]), false)
  assert.equal(sameTodos(null, []), true)
  assert.equal(sameTodos(null, a), false)
})

test('список агента не обновляется даже при просроченном refresh', () => {
  const decision = planAction(view({
    todos: [{ content: 'делаю', status: 'in_progress' }],
    wroteThisTurn: true,
    writtenByAgent: true,
    writtenAt: NOW - 10 * 60_000,
  }), NOW, options)
  assert.equal(decision.action, 'none')
  assert.match(decision.reason, /ведёт сам агент/)
})

test('закрытый ход: список агента можно закрыть, но не переписать', () => {
  const decision = planAction(view({
    todos: [{ content: 'делаю', status: 'in_progress' }],
    wroteThisTurn: true,
    writtenByAgent: true,
    turnOpen: false,
  }), NOW, options)
  assert.equal(decision.action, 'promote')

  const done = planAction(view({
    todos: [{ content: 'готово', status: 'completed' }],
    wroteThisTurn: true,
    writtenByAgent: true,
    turnOpen: false,
  }), NOW, options)
  assert.equal(done.action, 'none')
})

test('доска Shared tasks зеркалируется вместо списка от модели', () => {
  const decision = planAction(view({
    teamTasks: [{ id: 't1', subject: 'починить тесты', status: 'in_progress' }],
  }), NOW, options)
  assert.equal(decision.action, 'mirror')
  assert.match(decision.reason, /Shared tasks/)
})

test('доска выключена или зеркалирование выключено — обычная логика', () => {
  const disabledMode = planAction(view({
    teamEnabled: false,
    teamTasks: [{ id: 't1', subject: 'починить тесты', status: 'pending' }],
  }), NOW, options)
  assert.equal(disabledMode.action, 'create')

  const disabledMirror = planAction(view({
    teamTasks: [{ id: 't1', subject: 'починить тесты', status: 'pending' }],
  }), NOW, { ...options, mirrorTeamTasks: false })
  assert.equal(disabledMirror.action, 'create')
})

test('активность доски без задач — не плодим дублирующий список', () => {
  const decision = planAction(view({ teamActiveThisTurn: true }), NOW, options)
  assert.equal(decision.action, 'none')
  assert.match(decision.reason, /доска Shared tasks/)
})

test('teamTodos: порядок, статусы и лимит задач', () => {
  const items = teamTodos(view({
    teamTasks: [
      { id: 't1', subject: 'раз', status: 'completed' },
      { id: 't2', subject: 'два', status: 'in_progress' },
      { id: 't3', subject: 'три', status: 'pending' },
    ],
  }), 2)
  assert.deepEqual(items, [
    { content: 'раз', status: 'completed' },
    { content: 'два', status: 'in_progress' },
  ])
})

test('закрытый ход: доска Shared tasks сильнее закрытия списка агента', () => {
  const decision = planAction(view({
    todos: [{ content: 'делаю', status: 'in_progress' }],
    wroteThisTurn: true,
    writtenByAgent: true,
    turnOpen: false,
    teamTasks: [{ id: 't1', subject: 'доска', status: 'in_progress' }],
  }), NOW, options)
  assert.equal(decision.action, 'mirror')
})
