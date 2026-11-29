# AGENTS.md — Project Passport & Token-Diet Rules

> Read once at session start. Hard limit: 120 lines (gatekeeper-enforced).

## 1. Project Passport

- **Name:** `dsh-deepseek-todo-guard`
- **MVP:** живой TODO-сторож для DSH: держит проекцию `todos` и журнал в сайдбаре.
- **Stack:** TypeScript (`strict`) · Node 24 · DSH Cordis plugin · React client bundle.
- **Build:** `npm run build` — host `tsc` → terser/import-fix; client Vite.
- **Test:** `npm test` — `tsc --noEmit` + Vitest.
- **Run:** `dsh web` (перезапуск после сборки: Node кэширует ESM).
- **Gatekeeper:** `cargo run --quiet --manifest-path tools/xtask/Cargo.toml -- verify`

## 2. File Index

| Path | Responsibility |
|---|---|
| `AGENTS.md` | Паспорт, правила, инварианты. |
| `WORKFLOW.md` | Протокол поставки и оркестрация субагентов. |
| `src/` | Host-половина плагина: `watch/`, `state`, `route`, `nudge`, `journal`. |
| `src/client/` | Браузерная панель (React из таблицы модулей страницы). |
| `src/test/` | Vitest-набор и `setup.ts` для изоляции состояния. |
| `scripts/` | Host-постобработка: terser и исправление импортов. |
| `vite.config.ts` | Сборка клиентского бандла + конфиг Vitest. |
| `tsconfig.json` | Проверка типов host + client + tests (`tsc --noEmit`). |
| `tsconfig.host.json` | Сборка host-половины в `dist/`. |
| `cordis.patch.yml` | Строка patch-слоя плагина. |
| `locale/` | Метаданные ru/en/zh. |
| `docs/` | DETAIL, BRIEF и append-only HISTORY. |
| `tools/xtask/` | Rust-only гейт, без зависимостей. |
| `dist/` | Сгенерированная сборка (закрыт для чтения). |

## 3. Token Diet

**Reads**
- `read` с `offset`/`limit` (80–120 строк); сначала символы и диапазоны.
- Гейт и его отфильтрованный вывод вместо сырых логов.

**Scope**
- Одна задача = один коммит. Не смешивать несвязанные правки.
- Трогать только файлы из PLAN; при новой информации возвращаться в PLAN.
- Обычная задача — 3–4 файла. Сквозная миграция может затронуть больше, но
  каждый файл перечисляется в PLAN, а результат — один обзорный коммит.

**Output**
- Долгие проверки — только через гейт.
- Итог ≤5 строк: файлы, статус гейта, хеш коммита.
- Не вставлять сырые diff'ы, деревья зависимостей и полные логи.
- `docs/HISTORY.md` — только append, 2–3 строки на задачу.

**Subagents**
- Делегировать независимые подзадачи; один файл — один владелец.
- Субагенту давать только задачу и 1–2 файла, не весь транскрипт.
- Перед закрытием сложной задачи — read-only reviewer по `git diff`.

## 4. Contract Invariants

- Публичные API, имена флагов и коды выхода совместимы.
- Persisted/wire-форматы совместимы; изменения — с планом миграции.
- Семантика ошибок сохраняется, если задача не про ошибки.
- Гейт остаётся Rust-only, без зависимостей, вызывается документированной командой.
- Автоматизация: никаких `.sh`/`.py`; Node-сборка живёт в npm-скриптах и
  `vite.config.ts`; Rust-xtask — единственная точка верификации.
- Web/TS: Vite + TypeScript (`strict: true`) + Vitest; гейт запускает
  `tsc`, `vitest` и `vite build`.
- `AGENTS.md` <120 строк и не превращается в changelog.
- `WORKFLOW.md` сохраняет шаги 1–4 и §5.

**Перед правкой:** назвать затронутые инварианты в PLAN.
**Если инвариант нужно изменить:** остановиться, описать последствия, получить
согласие до кода.

## Definition of Done

- PLAN назвал файлы и инварианты; один сфокусированный патч готов.
- Гейт проходит; нет заглушек, пропущенных проверок и обходных флагов.
- Один атомарный коммит включает 2–3 строки в `docs/HISTORY.md`.
