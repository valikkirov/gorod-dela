# Тесты и проверки

## Тесты (Vitest)

```bash
npm test                          # все
npx vitest run tests/bakery.test.ts
```

Тесты — в `tests/`, на логику `src/sim` (правило: новая логика sim — с тестом). Типовой приём — город с seed,
действие игрока, `advance(N дней)`, проверка отчёта или состояния, плюс проверка `serialize/restore`.
Для [автопостинга P0 и P0.1a](social-automation.md) закреплены Node.js 22.24.0 с `node:sqlite`
и доступный в PATH `ffprobe` из FFmpeg. Нужны Linux, Git checkout с HEAD и приватный временный каталог.
Команда `npm test -- tests/social` запускает только проверки v2 с временными SQLite и заглушками HTTP.
Их также запускает отдельный workflow `social-v2.yml` без боевых секретов.
Полный набор тестов гоняется локально перед пушем. Тест сервера аккаунтов (`accountServer.test.ts`) иногда
падает по таймауту при общей нагрузке — перезапустить отдельно.

### Проверки автопостинга

`tsc` не проверяет отдельные `.mjs`. Из корня чистой рабочей копии выполнить

```bash
npm ci
node --check scripts/deploy-guard.mjs
find scripts/social/v2 tests/social -name '*.mjs' -print0 | xargs -0 -n 1 node --check
npm test -- tests/social
node scripts/social/v2/cli.mjs validate
node scripts/social/v2/cli.mjs plan --dry-run --at 2026-12-20T07:30:00Z
node scripts/social/v2/cli.mjs migrate --dry-run --from social/v2/fixtures/legacy --at 2026-12-20T07:30:00Z
npm test
npm run typecheck
npm run build
```

Профильный CI заканчивается на пробном импорте. Полный набор, типы и сборка выполняются локально.
Старые тесты T01–T20 сохранены. Новые файлы в `tests/social/` проверяют следующие случаи.

| Набор | Сценарии |
|---|---|
| `deploy.test.mjs` | Первый merge с правкой фильтра, смешанный push, игра и зависимости, неизвестный путь, отказ Git, права ручного запуска |
| `staging.test.mjs` | Подмена `fetch` для настоящего кода HTTP, срок и отзыв допуска, подмена ключа и адресата, права, приватность, повторы уведомлений |
| `recovery.test.mjs` | Потеря временных полей VK, снимок до отправки, проверка ключа, целостности и ротации, взаимоисключение циклов, отказ диска |
| `operations.test.mjs` | Отдельный монитор, отсутствие heartbeat, недоступная БД, запрет двух публикаторов, репетиция перехода и возврата на копии |

Для контрольного восстановления используйте [регламент](social-automation-p01.md) на `mock`.

### Офлайн-протокол B1a

`npm test -- tests/social` включает [S01–S15](social-automation-b1a-task.md). Для отдельного
запуска новых тестов и [демонстрации](social-automation-b1a.md) выполните

```bash
npm test -- tests/social/remote-
node scripts/social/v2/remote/demo.mjs init --new-mock --verify
```

| Набор | Что должно остановить исполнителя |
|---|---|
| `remote-journal.test.mjs` | Чужой захват, устаревшая ревизия, повтор старого указателя, ошибка SQLite, неподтверждённая условная запись |
| `remote-payload.test.mjs` | Повреждение манифеста или медиа, другой ключ или окружение, недоступная копия, превышение лимита |
| `remote-barriers.test.mjs` | Отказ до HTTP, подмена транспорта, потеря захвата и ошибка фиксации уведомления |
| `remote-runner.test.mjs` | Сбой до и после намерения, поздний результат, отмена, истечение допуска, повтор команд, частичная VK-доставка и восстановление |

Условная запись моделируется в памяти. Смерть исполнителя имитируется уничтожением временного
сеанса. Проверяйте число изменяющих запросов, сохранённый UUID попытки и повторный план в новой
SQLite. Реальные SIGKILL, GitHub cron, IAM, Object Storage и соцсети этими тестами не проверяются.
Не передавайте ключи в CI. Любые облачные проверки отложены до отдельного решения по B1b.

## Баланс

```bash
npx tsx tools/balance.ts                 # форматы на нескольких seed
npx tsx tools/balance.ts 28 4 --milestones
python3 scripts/balance_stats.py         # сводка по многим seed
```

Стратегии игроков — `scripts/strategies.ts`. Результаты прогонов — в части 3 GDD.

## Проверка в браузере

Перед превью — прогон в Playwright в размере телефона (iPhone 13), скриншоты ключевых экранов.
Playwright и Chromium уже стоят в рабочем окружении; глобалы для скриптов — `window.city`, `window.scene`.
