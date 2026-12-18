# Steam Currency Converter

[English](README.md) · **Русский**

Плагин для [Millennium](https://steambrew.app): показывает **примерную цену в выбранной валюте** рядом с любой ценой Steam — в магазине, корзине, оформлении заказа, на странице сообщества и в игровом оверлее.

В клиенте Steam эквивалент баланса кошелька показывается в скобках в верхней панели, в меню аккаунта и в разделе «Аккаунт» в настройках Steam.

> Это приблизительная конвертация по биржевому курсу, а **не** официальная региональная цена Steam.

![Steam Currency Converter в магазине Steam](docs/demo.png)

Форк [KuroKim/steam-currency-to-rub](https://github.com/KuroKim/steam-currency-to-rub).

---

## Возможности

- **выбор целевой валюты** в настройках плагина (Millennium → Settings → Plugins → Steam Currency Converter); по умолчанию RUB;
- определяет валюту аккаунта автоматически (по id кошелька Steam или мете `priceCurrency` schema.org; для страниц без обоих — из кеша);
- поддерживает все 41 валюту кошелька Steam и как исходную, и как целевую
  (USD, EUR, GBP, CHF, PLN, BRL, JPY, NOK, IDR, MYR, PHP, SGD, THB, VND, KRW, TRY,
  UAH, MXN, CAD, AUD, CNY, INR, CLP, PEN, COP, ZAR, HKD, TWD, SAR, AED, SEK, ARS,
  ILS, BYN, KZT, KWD, QAR, CRC, UYU, NZD);
- универсальный разбор цен: `1,234.56`, `1.234,56`, `1 199`, валюты без копеек;
- покрывает магазин, поиск (результаты и выпадающие подсказки), ленты рекомендаций, корзину / оформление (в т.ч. новый React-интерфейс), торговую площадку, инвентарь и игровой оверлей;
- в настройках можно выбрать приоритетный источник курса: currency-api (три зеркала, по умолчанию) или [Freedom Bank](https://bankffin.kz/api/exchange-rates/getRates) (курс в мобильном приложении для покупки валюты Steam за целевую валюту, загружается через Lua-бэкенд). Если источник недоступен или не котирует нужную пару, плагин обращается к другому. Курсы currency-api кешируются на 6 часов, Freedom Bank — на 15 минут; при недоступности сети используется сохранённый курс;
- рендер только через DOM API (`createElement` / `textContent`) — без `innerHTML`, `eval` и удалённого кода.

Смена валюты или источника курса применяется без перезапуска Steam. Видимые страницы магазина и сообщества подхватывают изменения при следующей проверке настроек.

---

## Установка

### Одной командой (PowerShell)

```powershell
irm https://raw.githubusercontent.com/Jidos86/steam-currency-converter/main/scripts/web-install.ps1 | iex
```

Если [Millennium](https://steambrew.app) не установлен — скрипт сам поставит его
(качает официальный релиз, проверяет контрольную сумму, распаковывает в папку
Steam), потом плагин — включённый и готовый после перезапуска Steam.

### Вручную

1. Поставь [Millennium](https://steambrew.app).
2. Скачай собранный `steam-currency-converter.zip` со вкладки Releases.
3. Распакуй в `…\Steam\millennium\plugins\` → `…\plugins\steam-currency-converter\plugin.json`.
4. Millennium → Settings → Plugins → включи **Steam Currency Converter**.
5. Полностью перезапусти Steam.

### Удаление

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\uninstall.ps1
```

---

## Как это работает

Три части, сборка `@steambrew/ttc`:

| часть | что делает |
|---|---|
| `webkit/` | внедряется в store.steampowered.com / steamcommunity.com с `Page.setBypassCSP` (поэтому работает даже под более строгим CSP магазина в китайском регионе, который блокирует сторонние `<script>`); тянет курсы через [currency-api](https://github.com/fawazahmed0/exchange-api), определяет валюту аккаунта, конвертит цены (фиксированные селекторы + точечные сканы под React-выпадашку поиска, ленты и инвентарь), пересчитывает по `MutationObserver` и дописывает `≈ N <валюта>` |
| `frontend/` | панель настроек и конвертация баланса кошелька в клиенте Steam |
| `backend/main.lua` | хранит настройки (`millennium.config`) и отдаёт их webkit-модулю и панели через `callable` |

---

## Разработка

```bash
npm install
npm run build      # millennium-ttc → .millennium/Dist/{index.js,webkit.js}
npm run typecheck
```

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\dev-link.ps1   # симлинк репо в папку плагинов Millennium
```

```text
plugin.json                  манифест Millennium
frontend/index.tsx           панель настроек
webkit/index.tsx             конвертер (внедряется в страницы Steam)
backend/main.lua             хранение выбранной валюты
scripts/                     install / uninstall / dev-link / web-install
.github/workflows/ci.yml     typecheck → build → luaparse → zip (релиз по тегу v*)
```

`.millennium/` и `node_modules/` — сборка, в git не хранятся.

---

## Благодарности

- Оригинальный плагин — [KuroKim](https://github.com/KuroKim/steam-currency-to-rub).
- Исходный userscript — [CJMAXiK](https://gist.github.com/cjmaxik/7ce493d08958eecd56a78c01482e49fa) (MIT).
- Курсы валют — [@fawazahmed0/exchange-api](https://github.com/fawazahmed0/exchange-api).

Не связано с Valve и Millennium / Steambrew. Неофициальный плагин. Лицензия MIT.
