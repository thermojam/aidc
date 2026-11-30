# Проверка SimpleClaw для агентного сценария — 30 ноября 2026

## Исходное состояние

HEAD `6beaaf016534365ccabaa510dc71f28fbdaccbf5`, macOS 27.2.1 (26B131), arm64. Рабочая копия содержала незакоммиченные изменения в `.scratch/codex-feature-map/issues/06-p0-readiness.md`, `.scratch/codex-feature-map/issues/16-simpleclaw-tools.md`, `AGENTS.md`, `README.md`, `docs/research/rea/{README.md,checks.md,modular-refactor-acceptance-20261125.md,service-info-acceptance-20261127.md,spec.md}`, `src-tauri/src/lib.rs`, `src/style.css`, а также непроиндексированные файлы и каталоги `.scratch/`, `docs/ref/` и `docs/research/rea/`. Они сохранены.

Четыре снимка сделаны в отдельной debug-сборке `AIDC Baseline 01 QA` с новым чистым профилем. Она собрана из рабочего дерева на основе указанного HEAD с существовавшими изменениями `src-tauri/src/lib.rs` и `src/style.css`; SHA-256 вывода `git diff --binary 6beaaf0 -- src src-tauri/src src-tauri/migrations` при сборке — `343df5ea06321b108df990c750161587543a83ac4ae629b9d168610e812bbc4c`. Конфигурация сборки меняла только название и идентификатор тестового приложения. SHA-256 исполняемого файла — `ea4df8a6282cef3f0f574fe0232c5b068245e9667ee112a6229b757303777c5e`. Снимки относятся к этому рабочему дереву, а не к чистому HEAD.

- [Новый чат](workspace-ui-agent-baseline-20261130/new-chat.png)
- [Навигация](workspace-ui-agent-baseline-20261130/navigation.png)
- [Быстрое открытие](workspace-ui-agent-baseline-20261130/quick-open.png)
- [Настройки](workspace-ui-agent-baseline-20261130/settings.png)

## Проверка провайдера

С отдельного разрешения владельца Rust-программа `src-tauri/examples/simpleclaw_two_tools_probe.rs` выполнила самостоятельный тест SimpleClaw `gpt-oss-20b`. Она использовала отдельную запись Keychain тестового профиля; ключ не выводился и не передавался в JS. Данные запроса и результатов инструментов синтетические; файлы проекта не читались. На один запуск предусмотрено максимум три POST без повторов.

| POST | Результат | Usage: вход / выход |
|---|---|---|
| 1 | HTTP 200; модель запросила `search_project` для маркера; ей возвращён результат со ссылкой `ref-test-17` | 206 / 116 |
| 2 | HTTP 200; модель запросила `read_excerpt` по этой ссылке; ей возвращён фрагмент с датой | 273 / 118 |
| 3 | HTTP 200; без схем инструментов получен ответ, содержавший строки «17», «декабр» и «2026» | 263 / 181 |

Итого 742 входных и 415 выходных токенов по данным ответов; фактическое списание не проверено. Этот результат подтверждает последовательность двух инструментальных вызовов в проверенном протоколе и модели. Результаты инструментов были заранее заданными: это проверка провайдера, а не выполнения поиска или чтения приложением. Сохранение шагов, восстановление и сквозной сценарий приложения остаются задачами 07–10. В использованной версии пробника содержимое итогового ответа не сохранялось; автоматическая проверка подстрок не доказывает, что дата была утверждена без отрицания. Другие модели не проверены. В текущем приложении прежний предел — одно инструментальное действие на ход.

## Автоматические проверки

На указанном Mac прошли `npm run typecheck`, `npm run build`, `node --experimental-strip-types --test src/modelSource.test.mjs` (3 теста), `node --test src/features/chat/regression.test.mjs src/features/images/regression.test.mjs` (2 теста), `cargo test --manifest-path src-tauri/Cargo.toml` (67 тестов, 2 штатно пропущены) и `cargo test --manifest-path src-tauri/Cargo.toml --example simpleclaw_two_tools_probe` (2 теста). Сборка предупреждает о JavaScript-файле больше 500 КБ. Отдельный тест системного Keychain в этом прогоне не запускался; реальная цепочка использовала запись тестового профиля. `git diff --check` прошёл.
