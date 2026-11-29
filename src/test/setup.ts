import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll } from 'vitest'

/**
 * Тесты не должны писать в боевые `.nudges.json` и `.watch-alive.json` рядом с
 * пакетом: под Vitest `import.meta.url` указывает на `src/`, а не на `dist.test/`.
 * Каждый worker получает свой каталог; state.ts читает его из окружения.
 */
const base = join(process.cwd(), '.test-state')
mkdirSync(base, { recursive: true })
const directory = mkdtempSync(join(base, 'worker-'))
process.env.TODO_WATCH_STATE_DIR = directory

afterAll(() => {
  rmSync(directory, { recursive: true, force: true })
})
