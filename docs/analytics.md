# Аналитика (Яндекс Метрика)

Код — `src/game/metrika.ts`. Метрика включена на боевом сайте и в сборках ВК и Яндекс Игр. Страницы
`/preview/…` и тестовые запуски с `?seed=N` или `?delovoy` исключены из статистики. На CrazyGames и при
локальной веб-разработке счётчик отключён.

## Параметры визита

| Параметр | Что |
|---|---|
| `platform` | `web`, `telegram`, `yandex`, `vk` |
| `days_since_first` | дней с первого захода на этом устройстве |
| `utm_source`, `utm_medium`, `utm_campaign`, `ref` | источник первого захода (хранится в `gorod-dela:visitor`) |

На площадках — без вебвизора и карты кликов.

## Цели

`goalOnce` — один раз на игрока, `goal` — каждый раз. Метки `goalOnce` записываются в браузер только
при включённой аналитике.

| Цель | Когда | Тип |
|---|---|---|
| `game_start` | игрок дошёл до выбора помещения в обучении или пропустил обучение | once |
| `cafe_opened` | открыл первое заведение | once |
| `first_furniture` | первый предмет зала | once |
| `day3_reached` | дошёл до 3-го игрового дня | once |
| `menu_changed` | впервые поменял меню (добавил, убрал позицию или создал своё блюдо) | once |
| `price_changed` | впервые поменял цену | once |
| `schedule_changed` | впервые поменял часы, график владельца или бариста | once |
| `staff_hired` | впервые нанял бариста | once |
| `stock_changed` | впервые заказал продукты или поменял, сколько держать | once |
| `report_opened` | впервые открыл отчёты | once |
| `second_point` | открыл вторую точку (пекарню или в Деловом квартале) | once |
| `day7_reached` | дошёл до 7-го игрового дня | once |
| `share_hall` | поделился залом (`how`: shared / story / downloaded) | goal |
| `invite_sent` | отправил приглашение другу (`how`: shared / copied) | goal |
| `invite_accepted` | пришёл по приглашению и открыл первое заведение | once |
| `contest_entry` | картинка на конкурс «Новогодний зал» | goal |
| `tutorial_step`, `tutorial_done`, `tutorial_skip` | шаги пошагового обучения (`step`) | goal |
| `first_step`, `first_steps_done` | «Первые шаги» | goal |
| `open`, `district`, `bakery_hint`, `upgrade`, `loan`, `event`, `milestone` | открытия и решения | goal |
| `night_skip`, `restart`, `bankrupt`, `feedback` | промотка, рестарт, банкротство, идея | goal |
| `challenge_done`, `challenge_share` | испытание недели | goal |

Цели нужно завести в интерфейсе Метрики (условие «JavaScript-событие» с тем же идентификатором).
Заведены: `game_start`, `cafe_opened`, `first_furniture`, `day3_reached`. Нужно добавить: `share_hall`, `contest_entry`,
`invite_sent`, `invite_accepted`, `menu_changed`, `price_changed`, `schedule_changed`, `staff_hired`, `stock_changed`, `report_opened`, `second_point`, `day7_reached`.

Первые решения (`menu_changed` … `report_opened`) — таблица `FIRST_DECISION` в `src/game/hud.ts`: какое действие
панели (`data-action`) какую цель отправляет. Воронка первого опыта: `game_start` → `cafe_opened` → первые решения →
`day3_reached` → `day7_reached` → `second_point`.

## Как добавить цель

`goal('имя', {…})` или `goalOnce(…)` в коде → строка в таблице выше → цель в интерфейсе Метрики.
