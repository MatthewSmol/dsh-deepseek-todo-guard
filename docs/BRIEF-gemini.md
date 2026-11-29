# Бриф для Gemini — плагин TODO watch для DSH

Документ самодостаточный: всё, что нужно знать, чтобы продолжать работу над
плагином с нуля, без нашей переписки.

- Репозиторий: `https://github.com/MatthewSmol/dsh-deepseek-todo-guard`
- Локально: `/home/main/PluginTODO`
- Версия: **2.2.1**, ветка `main`, последний коммит `83cf4ca`
- Язык: TypeScript, все комментарии и UI-тексты по-русски (плюс en/zh для UI)
- Лицензия: MIT

## 1. Что это за плагин

DeepSeek Harness (DSH) показывает над полем ввода плашку задач «TODO» — это
**штатная** панель DSH (`@deepseek-ai/dsh-client-ui-conversation`, слот
`conversation.input.dock`, id `todo`). Она читает проекцию `todos`, которую
наполняет событие сессии `todo/write`. Агент забывает заводить и обновлять
список, поэтому плагин делает это за него.

Плагин — это **сторож**. Каждые 30 секунд он обходит живые сессии и:

| Ситуация | Действие |
|---|---|
| в текущем ходе нет `todo/write` | создаёт список |
| список остался от прошлого хода | заменяет актуальным |
| идёт ход, список старше `refreshSeconds` (60 с) | обновляет |
| ход завершён, есть незавершённые | отмечает выполненными |
| список свеж | не трогает |

Формулировки задач даёт модель самой сессии (одноразовый `ctx.llm` вызов тем же
маршрутом, что и основной запрос); при недоступности модели — эвристика. Тот же
сторож в левом сайдбаре показывает журнал последних подсказок: когда, кого и что
он поправил.

## 2. Архитектура

```
src/
  index.ts        — строка плагина: таймер, обход сессий, решение, запись,
                    напоминания агенту, маршрут журнала
  state.ts        — общее состояние ПРОЦЕССА (журнал, токен страницы, подписи
                    последних записей, отметки напоминаний)
  journal.ts      — журнал подсказок: кольцевой буфер + файл .nudges.json
  nudge.ts        — текст напоминания агенту и решение «пора ли напоминать»
  route.ts        — GET /todo-watch/nudges (защищён одноразовым токеном)
  watch/
    types.ts      — TodoItem, SessionView, PlanDecision
    read.ts       — чтение лога сессии в SessionView
    plan.ts       — чистые правила: none / create / refresh / promote
    curator.ts    — промпт модели, разбор JSON, нормализация списка
    heuristic.ts  — запасной путь без модели
  client/index.ts — клиентская половина: пункт сайдбара + панель журнала
  ambient/        — .d.ts для пакетов DSH и React (пакеты резолвятся из установки DSH)
  test/           — 81 тест (Vitest)
cordis.patch.yml  — строка плагина в профиль DSH
vite.config.ts    — сборка клиента и конфиг Vitest
tsconfig.host.json — сборка host; tsconfig.json — проверка типов
docs/DETAIL.ru.md, docs/DETAIL.md — подробное устройство (ru/en)
```

### Решения, которые нельзя ломать

1. **Сторож не рисует свою плашку** над полем ввода. Он пишет `todo/write` —
   ровно в том формате, что инструмент агента `todo_write`.
2. **Состояние — в модуле (`state.ts`), не в `apply`.** Cordis перезагружает
   строку без перезапуска сервера; журнал в `apply` давал вторую пустую копию, и
   панель показывала 0 записей. Журнал, токен и маршрут живут в `runtimeState()`.
3. **`ctx.agents` — это `AgentRegistry`** с `list()`/`get()`, **без итератора**.
   `Array.from(ctx.agents)` молча даёт пустой массив. Всегда `listAgents()`.
4. **Имя строки в патче — имя пакета** (`@local/dsh-todo-watch`), без подпутей:
   клиентская таблица DSH грузит только строки-пакеты, иначе панели нет.
5. **Реакция на события лога** (без ожидания таймера):
   `turn/start` (проекция обнуляется — список пишется сразу), `step/end`
   (догоняем прогресс), `turn/end` (закрываем выполненные).
6. **Запись только при реальном изменении** — сравнение по содержимому и
   статусам; подпись последней записи хранится в общем состоянии.
7. **Напоминания агенту** через `agent.inject` — контекст следующего шага, драйвер
   не будится; не чаще `nudgeAfterSeconds` (180 с); отдельная запись `nudge` в
   журнале; отключается `nudgeAgents: false`.

## 3. Конфигурация (`cordis.patch.yml`)

```yaml
- insert:
    - id: todo-watch
      name: '@local/dsh-todo-watch'
      config:
        checkIntervalSeconds: 30   # 5–600
        refreshSeconds: 60         # 15–600, обновление идущего хода
        nudgeAgents: true
        nudgeAfterSeconds: 180     # 60–3600
        staleAfterMinutes: 10      # 0 — не считать устаревшим на простое
        curator: llm               # llm | heuristic
        llmMinIntervalSeconds: 60
        llmTimeoutMs: 20000
        llmMaxOutputTokens: 400
        maxItems: 7
        allowParallelInProgress: true
        promoteCompletedOnTurnEnd: true
        includeSubagents: false
        historySize: 5             # 1–50
```

## 4. Данные

- **Журнал**: `.nudges.json` рядом с пакетом, `{version: 1, entries: [...]}`,
  запись: `{at, sessionId, sessionTitle?, action, source, items, reason}`;
  `action` ∈ `create|refresh|promote|nudge`, `source` ∈ `model|heuristic|none`.
- **Маячок**: `.watch-alive.json` при каждом тике —
  `{at, version, note, intervalMs, curator, agents, nudges, projection}`;
  `projection: ok|missing|pending` — дошёл ли записанный список до проекции
  плашки. Это первое, что надо смотреть при «не работает».
- **Маршрут**: `GET /todo-watch/nudges`, заголовок `x-todo-watch-token`;
  токен и адрес страница берёт из глобала `__TODO_WATCH__` (инъекция
  `webserver/index-inject`), токен новый на каждый старт процесса.

## 5. Разработка

```bash
npm install
npm run typecheck          # tsc --noEmit по host + client + tests
npm run build              # clean → tsc → terser (host) → vite build (client)
npm test                   # tsc --noEmit + 81 тест (Vitest)
cargo run --quiet --manifest-path tools/xtask/Cargo.toml -- verify
```

Сборка: host ≈ 18.2 КБ, client ≈ 6.4 КБ. Клиент собирает Vite (`build.lib`, CJS):
`vite.config.ts` оборачивает чанк в контракт загрузчика DSH
`window.__ModuleLoader__.load` и держит React внешним (`require('react')`).
Контракт, имя пакета, ключи регистраций и лимит размера проверяет
`src/test/client-bundle.test.ts` в VM-песочнице.

Тесты используют Vitest; `src/test/setup.ts` уводит состояние сторожа в
`.test-state/` через `TODO_WATCH_STATE_DIR`, чтобы не трогать боевой журнал.

## 6. Установка и проверка

```bash
npm install && npm run build
# Plugins → Add plugin (или install_bundle для /home/main/PluginTODO)
# затем ОБЯЗАТЕЛЬНО перезапустить: npx @deepseek-ai/dsh@latest web
```

Node кэширует ESM: правка кода и патча применяется только при старте сервера.
После перезапуска — обновить страницу (токен страницы новый).

Что проверить:
1. `.watch-alive.json` обновляется каждые 30 с, `agents` > 0.
2. `projection: ok` — плашка увидела список.
3. В сайдбаре между «GPU tool» и «More» пункт «Сторож TODO», панель
   перечитывается каждые 5 с.
4. На `turn/start` плашка появляется сразу, а не через 30 с.

## 7. Известные ограничения

- Плашка существует только у пресетов с проекцией `todos` (`standard`, `ptc`,
  `cordis`); в `minimal` плагин молчит.
- Вызовы модели расходуют токены; ограничивает `llmMinIntervalSeconds`,
  полностью отключает `curator: heuristic`.
- Журнал — данные процесса (плюс файл), не часть лога сессии.
- После перезапуска `dsh web` старый токен недействителен: вкладка без
  обновления покажет «Нет связи со сторожем».

## 8. Куда публиковаться

В списке `awesome-dsh-plugin` плагин числится как **любой** плагин (не
«официальный»: официальные — только пакеты `@deepseek-ai/*` внутри DSH).
Требования из `contributing.md`:

- `package.json` должен объявлять `dsh.bundle` + рядом `cordis.patch.yml` — есть ✔
- репозиторий старше 1 дня — есть ✔
- topic **`dsh-plugin`** на GitHub — **нет**, добавить в Settings → Topics;
- `description` репозитория — **не задан**;
- официальные `@deepseek-ai/*` — в `peerDependencies`, а не в `dependencies`;
  сейчас `@deepseek-ai/schemastery` лежит в `dependencies` и это надо перевести;
- опционально: `repository` в `package.json`, `screenshots.json` (1–8 PNG в
  репозитории), растровая иконка ~96 px (PNG/JPG/WEBP, SVG не принимают).

PR — ровно один файл `data/plugins/MatthewSmol__dsh-deepseek-todo-guard.yml`:

```yaml
url: https://github.com/MatthewSmol/dsh-deepseek-todo-guard
name: MatthewSmol/dsh-deepseek-todo-guard
category: session
description:
  en: Keeps the TODO plaque above the composer current by writing todo/write in live sessions and reminding agents to update their own task list.
  zh: 通过写入 todo/write 让输入框上方的任务清单保持最新，并提醒代理自行维护任务列表。
```

README списка руками не править — он генерируется. Один PR — не больше трёх
записей. Описание проверяется по коду, поэтому формулировки — только факты.

## 9. Чего делать нельзя

- **Не менять пресет `standard`** в патче — это ломало `agent-preset/invalid`.
- **Не объявлять свои события сессии** (`todo-watch/check` и подобные) — чтение
  лога с неизвестным типом падало (`viewSchema.parse is not a function`).
- **Не регистрировать проекцию `todos`** — она штатная (`dsh-tool-todo`).
- **Не писать в лог на каждом тике** — только при реальном изменении списка.
- **Не итерировать `ctx.agents`** — только `list()`.
- **Не хранить состояние в `apply`** — только в `state.ts`.
