# Сборка, выкладка, инфраструктура

## Команды

```bash
npm install
npm run dev               # локально (Vite); ?seed=N — новый город без сохранения
npm test                  # Vitest, все тесты
npm run build             # tsc + vite build → dist/
npm run build:yandex      # → dist-yandex/ + gorod-dela-yandex.zip
npm run build:vk          # → dist-vk/ + gorod-dela-vk.zip
npm run build:crazygames  # → dist-crazygames/ + gorod-dela-crazygames.zip
```

- Сборка с `base: './'` — открывается из любой папки и из бакета Object Storage.
- Режим площадки (`--mode yandex|vk|crazygames`) задаёт `VITE_PLATFORM` и убирает из `index.html` перенаправление
  на наш домен (`vite.config.ts`).
- Архив площадки — `scripts/zip-portal.mjs`: `index.html` в корне, имена файлов латиницей без пробелов,
  не больше 1 500 файлов.

## Адреса

| Что | Адрес |
|---|---|
| Игра (основной) | https://www.gorod-dela.ru — Selectel |
| Запасной и превью | https://gorod-dela-play.website.yandexcloud.net, превью ветки — `/preview/<ветка>/` |
| ВКонтакте | приложение id 54881745 грузит https://www.gorod-dela.ru/vk/index.html — архив не нужен |
| Яндекс Игры, CrazyGames | загрузка архива вручную в консоли площадки |

## CI (`.github/workflows`)

| Workflow | Когда | Что делает |
|---|---|---|
| `deploy.yml` | игровой push в `main` после проверки путей или подтверждённый ручной запуск владельца с `main` | сборка сайта и версии ВК в `dist/vk`, выкладка в Yandex Object Storage и зеркало Selectel |
| `preview.yml` | вручную | сборка ветки в `preview/<ветка>/` бакета Яндекса |
| `api.yml` | пуш в `server/account/**` | выкладка сервера аккаунтов в Yandex Cloud Functions |
| `social.yml` | каждый день 10:12 МСК | автопостинг из `social/queue` в Telegram и ВК |
| `social-v2.yml` | PR с изменениями v2, фильтра выкладки или вручную | [Проверки P0 и P0.1a](testing.md) с `contents: read`, без ключей площадок, расписания и отправок |
| `cert.yml` | 1-го и 15-го | перенос сертификата Let's Encrypt в S3 Selectel |
| `dns-check.yml` | вручную | что DNS знает о домене |

Превью: `gh api -X POST repos/:owner/:repo/actions/workflows/preview.yml/dispatches -f ref=<ветка>`.

## Изоляция выкладки в ветке P0.1a

Правила ниже начнут действовать в `main` только после принятия изменения владельцем. Существующие исключения
`scripts/**`, `social/**`, `**/*.md`, `social.yml` и служебные пути сохранены. Добавлены только
`tests/social/**` и `.github/workflows/social-v2.yml`. Общие тесты и остальные workflow не скрыты.

1. Первый merge затрагивает сам `deploy.yml` и может запустить workflow. До сборки отдельное задание
   `guard` без ключей выкладки читает из push точные `before` и `after`, сверяет `after` с `GITHUB_SHA`.
   [Проверка](../scripts/deploy-guard.mjs) сравнивает деревья Git с `--no-renames -z`. Переезд игрового
   файла учитывается как удаление и добавление. Изменения фильтра, `.gitignore` и материалы автопостинга
   дают `deploy=false`. Задание `deploy` с ключами и группой конкурентности пропускается.
2. Файл игры, её тесты, зависимости или конфигурация сборки в том же push включают сборку.
   Неизвестный путь, пустой, повреждённый или недоступный diff требуют разбора. Ошибка проверки
   блокирует выкладку. Для нового пути сначала уточните классификацию и тесты. Учитывайте
   [лимит GitHub в 300 файлов](https://docs.github.com/actions/writing-workflows/workflow-syntax-for-github-actions#git-diff-comparisons)
   при первоначальной фильтрации событий. Крупные смешанные изменения проверяйте по полному diff вручную.
3. После отдельного согласования ручную выкладку может запустить только владелец репозитория
   с `refs/heads/main` и вводом `DEPLOY-MAIN`. Проверяются исходный и повторный инициаторы.
   Проверка правил через `tests/social/deploy.test.mjs` не вызывает Actions. Для PR автопостинга
   не вызывайте ни deploy, ни preview. Тестовый воркер [запускается отдельно](social-automation-p01.md).

## Согласованное направление автопостинга B1a (14.12.2026)

[ADR 0013](adr/0013-social-serverless-journal.md): GitHub Actions + SQLite + Object Storage, без выделенного сервера; YDB Serverless — условный резерв. [Дорожная карта](social-automation-roadmap.md), [задание](social-automation-b1a-task.md). Разрешён только офлайн-мок; существующие правила выкладки и cron v1 не меняются, рабочий v2 не включён. Не использовать ключи игровых бакетов для маркетингового теста и не считать временную SQLite на runner долговечной без подтверждённого удалённого коммита.

Существующий `social-v2.yml` подхватывает `tests/social/remote-*.test.mjs` и проверяет синтаксис
`scripts/social/v2/remote`. Тесты обращаются только к имитатору. Расписание B1a отсутствует.
Для будущих изменяющих запусков одного окружения потребуется единая группа GitHub concurrency
с `cancel-in-progress: false` для ручного запуска, расписания и восстановления. Условная запись
`control/head` остаётся обязательной даже при такой группировке. [Контракт и границы B1a](social-automation-b1a.md).

## Порядок выкладки игры

1. Работа — в ветке `delovoy`; `npm test` и проверка в браузере локально.
2. Превью ветки → проверка Валентином.
3. После «ок»: `git fetch` + `git rebase origin/main` → `git push origin delovoy:main` → дождаться `deploy.yml`.
   Если упало зеркало Selectel — `gh run rerun --failed`.
4. Строка в `CHANGELOG.md` — в том же коммите.

## Сервер аккаунтов (`server/account`)

Yandex Cloud Function (Node.js 22, без зависимостей) + закрытый бакет `gorod-dela-saves`.
Вход через Telegram (`POST ?action=auth`), сохранение `GET/PUT/DELETE ?action=save`; прошлая копия — `saves/<id>.prev.json`.
Приглашения без входа: `POST ?action=invite {ref, friend}` и `GET ?action=invites&ref=` — `invites/<ref>.json`,
не больше 5 друзей, коды — `[a-z0-9]{6,32}`.
Токен сессии — HMAC с ключом из токена бота. Разрешённые адреса — список `ORIGINS` в `index.js`.

## Секреты действующих workflow

Только в секретах GitHub: `YC_ACCESS_KEY_ID`/`YC_SECRET_ACCESS_KEY` (бакет), `YC_SA_KEY`, `YC_FOLDER_ID` (функции),
`TG_BOT_TOKEN`, `VK_TOKEN`, ключи Selectel. В код, чат и документацию ключи не попадают.
У воркера v2 собственные закрытые файлы тестовых ключей. Доступ к секретам действующих workflow ему не нужен.
