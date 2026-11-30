# HISTORY

Append-only project archive. Agents must not read this file unless the user
explicitly asks; `.aiignore` and `.cursorignore` exclude it from context.
Format: date heading plus 2–3 lines (change, verification/measurement, gotcha).
Newest entry at the end. Keep `AGENTS.md` free of history.

## 2026-11-28 — scaffold initialized
- Initialized the universal agent scaffold with the std-only Rust gatekeeper.
- Gates cover tests, unfinished markers, forbidden scripts, and the 120-line AGENTS budget.
- Gotcha: history is append-only and excluded from agent context; protocol changes belong in WORKFLOW.md.
- 2026-11-29: миграция на Vite + Vitest: клиент собирает vite.config.ts, тесты — Vitest (81), состояние тестов уведено в .test-state через TODO_WATCH_STATE_DIR.
- Гейт: cargo run --quiet --manifest-path tools/xtask/Cargo.toml -- verify — PASS (tsc, Vitest, Vite build, stubs, scripts, AGENTS 78/120).
- 2026-11-29: 2.3.0 — защита списка агента от перезаписи, зеркалирование Shared tasks, лимит напоминаний за ход, компактный контекст куратора (800 токенов) и карточка ресурсов RAM/проекция/ходы в панели.
- Гейт: cargo run --quiet --manifest-path tools/xtask/Cargo.toml -- verify — PASS (tsc, Vitest 116, Vite build; клиент 9.96 КБ, хост 24.4 КБ).
- Готча: `todo/write` не несёт автора — авторство определяется по `seq` последней записи сторожа (запасной признак — сигнатура списка), а при потере состояния процесса безопаснее считать автором агента.

## Публикация в npm
- Имя пакета: `@local/dsh-todo-watch` → `@matthewsmol/dsh-todo-watch` (патч, vite, тесты, lockfile).
- Снят `private`, добавлен `publishConfig` (public, registry.npmjs.org); гейт зелёный.
- Готча: в `package.json` осталось старое имя `@matthewsmol/dsh-deepseek-todo-guard` — гейт был красным (`package.test.ts`), правка одной строки вернула согласованность с патчем, lockfile и тестами.
- Решение пользователя: имя SCOPED-пакета — `@matthewsmol/dsh-deepseek-todo-guard`; переименование в `dsh-todo-watch` отменено (патч, vite `PACKAGE_ID`, тесты, lockfile).
- Готча: `name:` в `cordis.patch.yml` и `id` бандла (`PACKAGE_ID` в `vite.config.ts`) — это имя пакета, а не каталога; рассинхрон с `package.json` роняет `package.test.ts`.
- Гейт: cargo run --quiet --manifest-path tools/xtask/Cargo.toml -- verify — PASS (tsc, Vitest 116, Vite build).
- Публикация npm: `docs` убран из `files` — в тарбол больше не попадают HISTORY.md и внутренний BRIEF-gemini.md; остаются dist, locale, icon, патч и README.
- Гейт: PASS (tsc, Vitest 116, Vite build).
