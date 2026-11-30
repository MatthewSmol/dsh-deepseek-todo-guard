import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'
import type { Plugin } from 'vite'

/** Корень пакета: конфиг не должен зависеть от текущего каталога запуска. */
const root = dirname(fileURLToPath(import.meta.url))

/** Идентификатор, который ждёт загрузчик клиентских модулей DSH. */
const PACKAGE_ID = '@matthewsmol/dsh-deepseek-todo-guard'

/**
 * Импорты в духе TypeScript NodeNext пишут `./x.js`, а исходник лежит в `./x.ts`.
 * Vite умеет это не во всех версиях, поэтому разрешаем явно.
 */
function typescriptJsImports(): Plugin {
  return {
    name: 'todo-watch:ts-js-imports',
    enforce: 'pre',
    resolveId(source, importer) {
      if (importer === undefined || !source.startsWith('.') || !source.endsWith('.js')) return null
      const candidate = resolve(dirname(importer), `${source.slice(0, -3)}.ts`)
      return existsSync(candidate) ? candidate : null
    },
  }
}

export default defineConfig({
  root,
  plugins: [typescriptJsImports()],
  build: {
    target: 'es2022',
    outDir: 'dist',
    // Host-половина и клиент живут в одном dist: сборка клиента не стирает её.
    emptyOutDir: false,
    copyPublicDir: false,
    minify: 'oxc',
    lib: {
      entry: resolve(root, 'src/client/index.ts'),
      formats: ['cjs'],
      fileName: () => 'client.js',
    },
    rollupOptions: {
      external: ['react'],
      output: {
        // Загрузчик DSH сам создаёт module/exports внутри фабрики.
        strict: false,
        intro: `'use strict';window.__ModuleLoader__.load({id:${JSON.stringify(PACKAGE_ID)},factory:require=>{var module={exports:{}};var exports=module.exports;`,
        outro: 'return module.exports}});',
      },
    },
  },
  test: {
    environment: 'node',
    include: ['src/test/**/*.test.ts'],
    setupFiles: ['./src/test/setup.ts'],
    testTimeout: 20_000,
    hookTimeout: 30_000,
  },
})
