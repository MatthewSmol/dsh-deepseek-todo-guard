/**
 * Правила: что делать со списком задач на этом тике. Чистые функции — их
 * проверяют тесты, а Host-плагин только исполняет решение.
 */

import type { PlanDecision, SessionView, TodoItem } from './types.js'

/** Настройки, влияющие на решение (подмножество конфига плагина). */
export interface PlanOptions {
  /** Обновлять список идущего хода не реже, чем раз в столько секунд (0 — не обновлять). */
  readonly refreshSeconds: number
  /** Считать список устаревшим через столько минут, когда агент простаивает (0 — не считать). */
  readonly staleAfterMinutes: number
  /** Отмечать выполненное при завершении хода. */
  readonly promoteOnTurnEnd: boolean
  /** Зеркалировать доску Shared tasks вместо списка от модели. */
  readonly mirrorTeamTasks: boolean
}

/**
 * Перевести актуальные задачи доски Shared tasks в список плашки.
 * @param view - состояние сессии.
 * @param maxItems - сколько задач показывать.
 * @returns список в порядке доски, статусы как на доске.
 */
export function teamTodos(view: SessionView, maxItems: number): TodoItem[] {
  const limit = Math.max(1, Math.trunc(maxItems))
  return view.teamTasks.slice(0, limit).map(task => ({ content: task.subject, status: task.status }))
}

/**
 * Решить судьбу списка.
 *
 * - в ходе ещё не было `todo/write`: список нужно создать или заменить
 *   (старый относится к прошлому ходу и к текущей работе не относится);
 * - ход закончился, а в списке остались незавершённые: отметить выполненное;
 * - список в ходе есть, но давно не обновлялся, пока агент работает: обновить;
 * - иначе не трогать.
 * @param view - состояние сессии из лога.
 * @param now - текущее время, мс эпохи.
 * @param options - настройки.
 * @returns действие и причина.
 */
export function planAction(view: SessionView, now: number, options: PlanOptions): PlanDecision {
  const items = view.todos ?? []
  const unfinished = items.some(item => item.status !== 'completed')

  if (view.turn === 0) return { action: 'none', reason: 'ходов ещё не было' }

  const boardOwns = options.mirrorTeamTasks && view.teamEnabled && view.teamTasks.length > 0
  // Список ведёт сам агент: его формулировки и прогресс не перетираем до конца
  // хода. Исключение — закрытый ход: дальнейшую судьбу плашки решают доска
  // Shared tasks (если она непуста) или штатное закрытие.
  if (view.writtenByAgent && view.turnOpen) {
    return { action: 'none', reason: 'список ведёт сам агент' }
  }
  if (boardOwns) {
    return { action: 'mirror', reason: 'задачи ведёт доска Shared tasks' }
  }
  if (view.writtenByAgent) {
    if (options.promoteOnTurnEnd && unfinished) {
      return { action: 'promote', reason: 'ход завершён, есть незавершённые' }
    }
    return { action: 'none', reason: 'список ведёт сам агент' }
  }
  // Доска пуста, но агент уже пользовался team_task_*: не плодим дублирующий
  // список и ждём содержимого доски.
  if (options.mirrorTeamTasks && view.teamEnabled && view.teamActiveThisTurn) {
    return { action: 'none', reason: 'ход ведёт доска Shared tasks' }
  }

  if (!view.wroteThisTurn) {
    return items.length === 0
      ? { action: 'create', reason: 'в этом ходе списка нет' }
      : { action: 'refresh', reason: 'список относится к прошлому ходу' }
  }

  if (!view.turnOpen && options.promoteOnTurnEnd && unfinished) {
    return { action: 'promote', reason: 'ход завершён, есть незавершённые' }
  }

  // Идущий ход: список должен следовать за работой, а не ждать десять минут.
  if (view.turnOpen && options.refreshSeconds > 0 && now - view.writtenAt >= options.refreshSeconds * 1000) {
    return { action: 'refresh', reason: 'список обновляется по ходу работы' }
  }

  // Простой: список мог остаться от прошлого хода и потерять актуальность.
  if (!view.turnOpen && options.staleAfterMinutes > 0
    && now - view.writtenAt >= options.staleAfterMinutes * 60_000) {
    return { action: 'refresh', reason: 'список давно не обновлялся' }
  }

  return { action: 'none', reason: 'список актуален' }
}

/**
 * Сравнить два списка по содержимому и статусам.
 * @param left - текущий список.
 * @param right - предлагаемый список.
 * @returns true, если списки совпадают и писать в лог не нужно.
 */
export function sameTodos(
  left: readonly { content: string; status: string }[] | null,
  right: readonly { content: string; status: string }[],
): boolean {
  if (left === null) return right.length === 0
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index]!
    const b = right[index]!
    if (a.content !== b.content || a.status !== b.status) return false
  }
  return true
}
