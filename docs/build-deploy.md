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

При просмотре веб-сборки по маршруту `/preview/<ветка>/` прогресс хранится в отдельном ключе браузера.
Вход в аккаунт, облачные сохранения, приглашения и Метрика в этом режиме отключены. Для изолированной
веб-сборки можно дополнительно задать пустой `VITE_ACCOUNT_API` при сборке. См. [формат сохранения](save-format.md).

## CI (`.github/workflows`)

| Workflow | Когда | Что делает |
|---|---|---|
| `deploy.yml` | пуш в `main` (кроме `art-src`, `scripts`, `*.md`, `social`, `server`) | сборка сайта и сборки ВК в `dist/vk`, выкладка в Yandex Object Storage и зеркало Selectel. Тесты в CI не гоняются — локально перед пушем |
| `preview.yml` | вручную | сборка ветки в `preview/<ветка>/` бакета Яндекса |
| `api.yml` | пуш в `server/account/**` | выкладка сервера аккаунтов в Yandex Cloud Functions |
| `social.yml` | каждый день 10:12 МСК | автопостинг из `social/queue` в Telegram и ВК |
| `cert.yml` | 1-го и 15-го | перенос сертификата Let's Encrypt в S3 Selectel |
| `dns-check.yml` | вручную | что DNS знает о домене |

Превью: `gh api -X POST repos/:owner/:repo/actions/workflows/preview.yml/dispatches -f ref=<ветка>`.

## Порядок выкладки

1. Работа — в ветке `delovoy`; `npm test` и проверка в браузере локально.
2. Превью ветки → проверка Валентином.
3. После «ок»: `git fetch` + `git rebase origin/main` → `git push origin delovoy:main` → дождаться `deploy.yml`.
   Если упало зеркало Selectel — `gh run rerun --failed`.
4. Строка в `CHANGELOG.md` — в том же коммите.

## Сервер аккаунтов (`server/account`)

Yandex Cloud Function (Node.js 22, без зависимостей) + закрытый бакет `gorod-dela-saves`.
Вход через Telegram (`POST ?action=auth`), сохранение `GET/PUT/DELETE ?action=save`; прошлая копия — `saves/<id>.prev.json`.
Веб-клиент передаёт `baseSavedAt` с версией ранее прочитанной копии. При конфликте сервер отвечает `409`.
Запись и сброс используют условный `PUT` Object Storage. Сброс оставляет отметку удаления для дальнейшей
проверки версии. [Условная запись в Object Storage](https://yandex.cloud/en/docs/storage/s3/api-ref/object/upload)
Приглашения без входа: `POST ?action=invite {ref, friend}` и `GET ?action=invites&ref=` — `invites/<ref>.json`,
не больше 5 друзей, коды — `[a-z0-9]{6,32}`.
Токен сессии — HMAC с ключом из токена бота. Разрешённые адреса — список `ORIGINS` в `index.js`.

### Изолированная проверка настоящего входа через Telegram

Для живого теста нужны отдельный тестовый бот, HTTPS-адрес веб-версии и Mini App, функция аккаунтов,
закрытый бакет и сервисный аккаунт с доступом только к тестовому бакету. Привязка домена и настройки
кнопки Mini App выполняются только для тестового бота. В конфигурации функции задаются тестовые
`TG_BOT_TOKEN` и `BUCKET`, а на фронтенде указываются `VITE_ACCOUNT_API`, `VITE_TG_BOT_ID` и
`VITE_TG_LOGIN_HOST`. Последний параметр принимает имя тестового хоста. При отдельном адресе функции
нужен разрешённый тестовый origin, либо прокси API на том же origin. Адрес игры для этого теста находится
вне `/preview/`, поскольку этот маршрут отключает вход и облако.

Перед входом проверь, что конфигурация ведёт в тестовую функцию и её сервисный аккаунт не имеет доступа
к боевому бакету. Тестовые игроки используют отдельные Telegram-аккаунты. Опубликованные настройки
основного домена и бота для такой проверки не меняются.

## Секреты

Только в секретах GitHub: `YC_ACCESS_KEY_ID`/`YC_SECRET_ACCESS_KEY` (бакет), `YC_SA_KEY`, `YC_FOLDER_ID` (функции),
`TG_BOT_TOKEN`, `VK_TOKEN`, ключи Selectel. В код, чат и документацию ключи не попадают.
