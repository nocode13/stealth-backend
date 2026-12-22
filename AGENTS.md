# Stealth Backend — платформа продажи цветов

Backend (NestJS) для платформы продажи цветов и инвентаря. Система из трёх приложений:
**мобилка** (покупатели, живёт как Telegram Mini App), **админка** (продавец/платформа) и этот
**backend** (отдельный репозиторий). MVP — один продавец, модель данных мультипродавцовая.

## Стек

NestJS 11 + TypeScript (`module: nodenext`), Node ≥22, pnpm · PostgreSQL 16 + **Prisma 6**
(⚠️ v6 зафиксирована: Prisma 7 требует driver-адаптеры и `prisma.config.ts`) · Redis
(`ioredis`, опционален) · Passport (JWT+refresh для мобилки, session для админки) · grammy
(бот — единственный вход в мобилку) · S3 (`@aws-sdk/client-s3`) + `sharp` — MinIO локально,
Cloudflare R2 на проде · `@nestjs/swagger` (две спеки) · `@nestjs/config` + Joi
(`src/config/configuration.ts`).

## Запуск

```bash
pnpm install && cp .env.example .env   # дефолты для локалки проставлены
pnpm db:up                             # ⚠️ только postgres + minio; redis поднимать вручную
pnpm db:migrate && pnpm db:seed
pnpm start:dev
```

Swagger `/docs/admin` и `/docs/mobile`, health `GET /health`, Adminer `:8080` (всё `stealth`),
MinIO-консоль `:9001` (`stealth`/`stealth123`, бакет `catalog` создаёт `minio-init`, чтение
публичное). Полный список переменных — в `.env.example` (с комментариями), обязательность и
дефолты — в Joi-схеме. Сид создаёт супер-админа `admin@stealth.local` / `+998900000001`
(пароль из `SEED_ADMIN_PASSWORD`, дефолт `password123`) и справочники — страны и категории
товаров (`PRODUCT_CATEGORIES`, пока только `houseplants`), идемпотентно по `code` с
`update: {}`. Демо-данных в нём нет намеренно, чтобы сид можно было гонять на проде. Всё остальное
заводится через админку.

Для ручных проверок есть **`pnpm db:seed:dev`** (`prisma/seed-dev.ts`): демо-витрина — все
четыре категории товаров, роды, 4 страны, 2 демо-продавца, ~20 позиций с вариантами, остатки
0/1/много, `DRAFT`/`ARCHIVED`, акция, `freeDelivery`, новинки. Цена — через `resolvePrice`, slug —
`buildListingSlug`, фото — ключи картинок, уже лежащих в бакете; в конце `INCR sf:ver`.
⚠️ Отказывается работать с нелокальной `DATABASE_URL`; повторный запуск — no-op (маркер —
юзер `greenhouse@seed.egen.local`). Чтобы фото открывались с телефона в той же Wi‑Fi,
`S3_PUBLIC_URL` должен смотреть на IP мака, а не на `localhost`.

| Скрипт | Действие |
|--------|----------|
| `start:dev` / `build` / `start:prod` | watch / `prisma generate && nest build` / прод |
| `start:railway` | `prisma migrate deploy && node dist/main` (на Railway не используется — см. «Деплой») |
| `db:up` / `db:down` / `db:studio` | docker-инфраструктура / Prisma Studio |
| `db:migrate` / `db:deploy` / `db:seed` | миграция в dev / на проде / сид |
| `db:seed:dev` | демо-витрина, только локальная БД |
| `prisma:generate` | перегенерировать клиент после правки схемы |
| `lint` / `format` | eslint --fix (`eslint.config.mjs`) / prettier |
| `test`, `test:watch`, `test:cov`, `test:e2e` | jest — см. «Проверка изменений»: тестов нет |
| `tunnel` / `tunnel:minio` | cloudflared на 3000 / 9000 (webhook бота и фото в dev) |

⚠️ `prisma migrate dev` детектит drift из-за таблицы `session` (её создаёт `connect-pg-simple`
вне Prisma). На предложение `migrate reset` не соглашаться вслепую — потеря данных: либо
писать миграцию руками и накатывать `prisma migrate deploy`, либо временно удалить `session`
из БД. Миграции коммитятся в git.

## Архитектура

**Доменные модули** (бизнес-логика + Prisma) отдельно от **API-поверхностей** (тонкие
контроллеры со своими guard'ами и Swagger-тегами). Логика в поверхностях не дублируется.
Новый домен = `*.service.ts` + `*.module.ts`, контроллеры — в `admin/`/`mobile/`.

```
src/
  config/ prisma/          # env+Joi · @Global PrismaModule
  cache/                   # @Global CacheService (Redis, витрина)
  common/                  # @Roles, @CurrentUser, RolesGuard, курсорная пагинация,
                           # telegram-identity.ts (покупатель и staff — разные учётки)
  auth/                    # стратегии и guard'ы: JWT / session / local; email-auth.service.ts — вход по коду на почту
  users/ sellers/ categories/ catalog/ listings/ cart/ addresses/ settings/
  feed/                    # лента главной мобилки — шов под рекомендательную систему
  app-version/             # версии в сторах для плашки «обновитесь» в мобилке
  pricing/                 # движок цены (price-engine.ts) + PricingService.recalculate,
                           # ступени наценки и приоритеты, полуночный тикер (pricing.scheduler.ts), business-day.ts
  promotions/              # акции для покупателя (CRUD; цены по ним считает pricing/)
  orders/                  # OrdersService, order-status.ts, order-notifier.service.ts
  notifications/ metrics/  # in-app лента · агрегаты для дашборда админки
  storage/                 # StorageService (S3) + ImageService (sharp → webp)
  mail/                    # исходящая почта (Resend) — код для входа
  telegram/                # два бота: bootstrap + композеры + исходящие + вход через бота
  admin/ mobile/           # API-поверхности (+ admin/upload.options.ts)
```

## Доменная модель (`prisma/schema.prisma`)

**Сущность без собственных полей не заводится**: нет обёртки `Cart` над `CartItem` (корзина у
юзера неявно одна). Отдельная модель `Checkout` тоже не заводится — её роль играет
**`OrderGroup`**: заказы одного оформления связывает `Order.groupId`, настоящий FK
на `order_groups.id` (не просто строка).

- **User** — `telegramId?` (nullable unique) — **якорь личности покупателя** (основной бот);
  `staffTelegramId?` (nullable unique) — адрес кабинета в боте продавца, колонки независимы
  (см. «Telegram»). `email?` (nullable unique) — второй якорь входа (см. «Аутентификация»);
  `emailVerifiedAt?` отмечает, что владение ящиком доказано кодом, `NULL` — легаси-значение,
  вписанное через профиль до перехода на email-вход. `phone?` (nullable unique) и `name?` —
  опциональные профильные поля, юзер дозаполняет `phone`/`name` через `PATCH /mobile/auth/me`
  (`email` там больше не редактируется — только через код на почту); обязательны только в
  checkout (уходят в снапшот заказа, телефон дописывается в профиль, P2002 молча пропускается).
  `passwordHash?` только у админов (у сотрудника его может не быть — тогда в админку он не
  входит, но кабинет в боте работает), `role`, `sellerId?`.
- **Seller** — арендатор: `name`, `description?`, `bannerUrl?`, `status`, `ownerUserId`.
  **Команда — это `members` (`User.sellerId`), их много на одного продавца**: все они
  `role: SELLER` с одним `sellerId`, то есть уже существующий скоуп заказов/листингов/каталога
  работает на них без изменений, а уведомления о заказе уходят **всем**. Владелец
  (`ownerUserId`, unique) — такой же участник, отличается только тем, что не удаляется:
  на нём висит сам продавец (`onDelete: Cascade`). Отдельной модели `SellerMember` нет —
  своих полей у неё не было бы.
- **Category** — **дерево из двух уровней в одной таблице** (`parentId`, self-relation
  `CategoryTree`, `Restrict`): `parentId = null` — **категория товаров** (комнатные растения,
  горшки, услуги…), `parentId` задан — **подкатегория** (у растений — род). Глубину держит
  сервис (`MAX_CATEGORY_DEPTH = 2` в `categories.service.ts`), не схема. Верхний уровень —
  только master от `SUPER_ADMIN`, с обязательным уникальным **`code`** (`houseplants`,
  `/^[a-z][a-z0-9_-]{1,49}$/`) — фронт различает категории по нему, id на каждом окружении
  свой; там же `iconKey` (иконка плитки, ключ S3) и `position` (порядок плиток). У подкатегорий
  `code`/иконки нет, продавец предлагает **только подкатегории**. `parentId` после создания не
  меняется: позиции каталога держат пару `categoryId`/`subcategoryId`, перенос
  рассинхронизировал бы её. Миграция `20261009120000_category_tree` создала `houseplants`,
  сделала все прежние категории (роды) её подкатегориями и перевела **все** категории и
  позиции каталога в master (`sellerId = null`, статусы не трогала).
- **Category** / **CatalogItem** — общий паттерн владения и ревью:
  `sellerId = null` → **master**, создаёт только `SUPER_ADMIN`, сразу `APPROVED`;
  `sellerId` заполнен → продавец предложил свою, `PENDING` до апрува (`PATCH …/:id/status`).
  После апрува доступна для выбора/листинга **только этому продавцу** (наряду с master), но
  на витрине мобилки видны **все** `APPROVED` — ограничение касается создания, не показа.
  `Category`/`CatalogItem`/`Seller` мультиязычны — название/описание/единица живут не
  колонками на самой сущности, а в отдельных таблицах переводов (`CategoryTranslation`,
  `CatalogItemTranslation`, `SellerTranslation`), см. «Мультиязычность» ниже.
  `CatalogItem`: `categoryId` — категория товаров (**обязательна**, `Restrict`),
  `subcategoryId?` — её прямой ребёнок (`Restrict`); пару проверяет
  `CategoriesService.assertUsableForItem`. Смена `categoryId` без `subcategoryId` в том же PATCH
  снимает подкатегорию. Галерея `media: CatalogItemMedia[]`.
  Общий enum `ReviewStatus`. `freeDelivery: Boolean` —
  вайтлист бесплатной доставки, ставит только `SUPER_ADMIN` (см. «Доставка» ниже).
- **Country** — страна происхождения товара, платформенный справочник (ближе к
  `PlatformSettings`, чем к `Category`): в отличие от `Category`/`CatalogItem`/`Seller`, у
  неё **нет** `sellerId` и **нет** `ReviewStatus` — продавец страну не предлагает, только
  выбирает из готового списка, заводит и правит список только `SUPER_ADMIN`. `CatalogItem`:
  `countryId?` (nullable, `Restrict`), симметрично `subcategoryId`. Название живёт в
  `CountryTranslation`, тот же инвариант, что у `CategoryTranslation`.
- **Listing** — предложение продавца поверх позиции: `costPrice` (себестоимость, вводит
  продавец), `price` (розница, **денормализованный результат движка**, руками не пишется —
  см. «Ценообразование»), `customMarkupBps?` (своя наценка, ставит только `SUPER_ADMIN`),
  `priceSource` и `oldPrice?`/`promotionId?`/`onPromo` (результат движка, пишет только он), `stock`, `status` (`DRAFT|ACTIVE|ARCHIVED`).
  При создании `CatalogService.assertUsable` проверяет, что позиция одобрена и видна этому
  продавцу. **Листинг — вариант товара**: у продавца по одной позиции их может быть
  несколько, различаются атрибутами `seedling` (росток), `potVolumeMl` (горшок, мл),
  `stemCount`, `heightCm` — набор знает только `src/listings/variant.ts`. Уникальность
  набора в пределах `[sellerId, catalogItemId]` проверяет `ListingsService.assertVariantFree`
  (409), а не индекс: NULL в Postgres-unique различны. Своя галерея варианта (`media`)
  **заменяет** галерею каталога, пустая — показывается каталог (см. «Фото»).
  `code` — **артикул**: unique `Int` из своей последовательности с 10001 (миграция
  `listing_code`), руками не пишется. Показывается как `#10001`, идёт в короткую ссылку
  `app.egen.uz/l/<code>`; у каждого варианта свой. `GET /mobile/listings/:id` принимает и
  cuid, и артикул (чисто цифровой параметр — всегда артикул, cuid начинается с буквы);
  `search` вида `10001`/`#10001` (4–7 цифр, `src/listings/listing-code.ts`) ищет точно по
  `code` вместо fuzzy по названию — и в витрине, и в `admin/listings`.
  `slug` — **человекочитаемый URL карточки** `app.egen.uz/l/<slug>`
  (`monstera-delikatesnaya-60cm-10001`: транслит RU-названия + атрибуты варианта +
  артикул; `src/listings/listing-slug.ts`), unique, NOT NULL. Генерируется в
  `ListingsService.create` (артикул берётся из `listings_code_seq` до insert — он входит в
  slug), при переименовании позиции **не меняется**, правит только админка (`slug` в DTO,
  `SLUG_PATTERN`: латиница/цифры/дефисы, минимум один дефис; занятый → 409). Дефис
  различает формы параметра `GET /mobile/listings/:id` (`listingParamWhere`): только
  цифры — артикул, с дефисом — slug, иначе cuid. Каноничный URL карточки строит клиент по
  `slug`; старые `/l/<code>` и `/l/<cuid>` работают всегда. Существующие листинги получили
  slug в миграции `listing_slug` (тот же алгоритм на SQL).
  `sku?` — **код продавца**: необязательный, вводится руками (пустая строка → `null`),
  уникален в пределах продавца (`@@unique([sellerId, sku])`, дубль → 409 через P2002;
  NULL-ы различны, позиции без кода не конфликтуют). Только админка: в мобильный контракт
  не уходит, витрина по нему не ищет. В `admin/listings` `search` ищет OR-ом по `sku`
  (подстрока без регистра) и по артикулу/названию (`resolveAdminSearch`) — числовой sku
  вида `12345` находится, хотя выглядит как артикул.
- **MarkupTier** — ступень базовой наценки по себестоимости (`minCost` от, `markupBps`),
  правится набором через `admin/settings`. **PricePriority** — порядок источников цены
  (`PriceSource`: `PROMOTION`/`LISTING_MARKUP`/`BASE_MARKUP`), ровно три строки, как
  `AppVersion`, правит `admin/price-priorities`. **Promotion** (+ `PromotionTranslation`,
  `PromotionItem`) — акция, видимая покупателю: окно дат и явный список листингов, у каждого
  своя фиксированная цена `promoPrice`. См. «Ценообразование».
- **PlatformSettings** — синглтон-строка (`id = "default"`), правит `SUPER_ADMIN` из
  `admin/settings`: `deliveryFee` (тариф за чекаут) и `freeDeliveryThreshold?` (порог
  бесплатной доставки, `null` = порога нет). `SettingsService.quote()` — единственное
  место в проекте, где считается доставка (см. «Доставка» ниже).
- **AppVersion** — версии приложения в сторах, ровно две строки (`IOS`/`ANDROID`, PK —
  сам `platform`), правит `SUPER_ADMIN` из `admin/app-versions`. `latestVersion` даёт мягкую
  плашку, `minSupportedVersion` — блокирующий экран, `enabled` — рубильник платформы.
  Как и `PlatformSettings`, это таблица, а не env: после релиза в Play версию поднимают
  сразу, без редеплоя. Заметки «что нового» лежат тремя nullable-колонками
  (`releaseNotesRu/Uz/En`), а не таблицей переводов, — одно необязательное поле на две
  строки не стоит join'а и инварианта «строка есть всегда».
- **Деньги — `Int` в тийинах** (1 сум = 100 тийин), колонки валюты нет.
- **RefreshToken** — sha256-хэши активных refresh-токенов.
- **TelegramAuthSession** — вход по nonce; токенов в ней нет (при консьюме выпускается свежая
  пара), поэтому в таблице нет секретов. **BotLinkSession** — «сходить в бота и вернуться»
  для уже известного юзера, `purpose` сейчас только `SELLER_LINK`, TTL 300 с.
- **EmailAuthSession** — вход по коду на почту (TTL 600 с). В отличие от бывшего
  `PhoneAuthSession` промежуточного шага нет: `codeHash` (sha256 OTP) пишется сразу при
  создании строки, письмо уходит через Resend в тот же момент — ни поллинга, ни `mismatch`
  не существует. `userId?` — привязка к текущему юзеру (link-флоу) либо тестовый аккаунт,
  счётчик `attempts` гасит сессию на 5-й неудаче.
- **SavedAddress** — адресная книга (`label?`, `address`, `comment?`, `lat?/lng?`).
- **Notification** — in-app лента. **OrderGroup / Order / OrderItem / OrderStatusHistory** —
  см. «Заказы»; `orderNumber`/`groupNumber` autoincrement, по ним ищут в админке.

**Снапшоты, а не FK.** `OrderItem` копирует имя, обложку, единицу и цену; `OrderGroup` —
контакты, адрес и способ оплаты **одним разом на весь чекаут** (раньше это дублировалось в
каждом `Order`). Листинг может подорожать, уехать в `ARCHIVED` или удалиться (`listingId` →
`null`), `SavedAddress` — измениться, но оформленный заказ обязан остаться читаемым.
`savedAddressId` (`SetNull`, теперь на `OrderGroup`) хранится только ради трейсинга.

**Доставка платформенная, не продавцовая.** `OrderGroup.itemsTotal/deliveryFee/total` — итог
по всему чекауту, тариф считается один раз через `SettingsService.quote()` и **снапшотится**
в группу на момент оформления (смена тарифа не трогает уже созданные заказы). `Order` несёт
`itemsTotal` (розница его позиций, на ней держится выручка в метриках) и `costTotal`
(выплата продавцу — её видит продавец в админке и в боте, разница — маржа платформы);
доставка на заказ не раскладывается и колонок `deliveryFee`/`total` у него нет.

**Статус группы выводится, не выставляется.** `OrderGroupStatus` повторяет `OrderStatus` плюс
`PARTIALLY_DELIVERED` (часть продавцов уже довезла, часть нет — возможно только у группы).
`deriveGroupStatus()` (`src/orders/order-status.ts`) считает его из статусов заказов группы
после каждого `changeStatus`/`cancelMine`; второй карты переходов нет — источник правды
остаётся один, `ALLOWED_TRANSITIONS` у `Order`. Никакая поверхность не пишет
`OrderGroup.status` напрямую. Таймлайн группы — `OrderGroupStatusHistory` (зеркало
`OrderStatusHistory`), пишется там же, в `applyStatusTx`, но только когда выведенный статус
**реально изменился**: иначе каскад по нескольким заказам группы за одну операцию
(`changeGroupStatus`, `cancelMyGroup`) плодил бы запись на каждый задетый заказ вместо одной
на фактический переход.

## Мультиязычность

Локали контента — `RU`/`UZ`/`EN` (enum `Locale`), `RU` — дефолт и фолбэк. `kaa` в продукте
не участвует.

**Хранение — таблица переводов на сущность**, не колонки `nameRu/nameUz/...`:
`CategoryTranslation`/`CatalogItemTranslation`/`SellerTranslation`/`CountryTranslation`,
`@@unique([<entity>Id, locale])`. Инвариант: у каждой сущности строка перевода есть **для
каждой локали всегда** — сервис при создании/обновлении дописывает недостающие значением `RU`
и ставит `auto: true` («перевод не задан, это копия русского» — админка рисует такое поле
пустым, функция — `normalizeNameTranslations` в `src/i18n/translations.util.ts`, переиспользуют
`CategoriesService` и `CountriesService`; у `CatalogItem`/`Seller` свои варианты с
описанием/единицей). Это же снимает фолбэк-логику с пути чтения и делает возможной
сортировку/курсорную пагинацию по имени: Prisma не умеет `orderBy` по to-many-связи, поэтому
список на нужном языке (`findStorefront` у категорий/каталога/стран) строится **запросом от
таблицы переводов**, а не от самой сущности.

**Локаль приходит только заголовком `Accept-Language`** (`src/i18n/locale.ts:
parseAcceptLanguage`, сопоставляет BCP-47 тег по первичному сабтегу, всё незнакомое → `RU`).
Query-параметра `lang` нет — глобальный `ValidationPipe({ forbidNonWhitelisted })` отверг бы
его 400-й. `@ReqLocale()` (`src/common/decorators/locale.decorator.ts`) ставится **только**
в контроллерах `src/mobile/`; `src/admin/` всегда передаёт `DEFAULT_LOCALE` явно — иначе
админ с английским браузером увидел бы английские названия. Ответ мобилке — плоский резолв
(`pickTranslation`, `src/i18n/pick.ts`): одно поле `name`/`description`/`unit`, ни одной
локали в контракте; ответ админке — резолв на `DEFAULT_LOCALE` плюс массив `translations`
для формы редактирования (мапперы `to<Entity>Response`/`toAdmin<Entity>Response`, живут
рядом с доменом — `category.response.ts`, `catalog.response.ts`, `seller.response.ts`,
по прецеденту `orders/order.response.ts`).

⚠️ **Локаль обязана входить в ключ Redis-кэша.** `CacheService.wrap(ns, params, fn)` ключует
только по `params` — без локали в `params` три языка схлопнутся в один кэш-ключ. Правило:
везде, где есть `cache.wrap` на локализуемых данных, в `params` добавляется `locale`
(`{ ...query, locale }` у списков, `{ id, locale }` у одиночных сущностей).

**Описания (`CatalogItemTranslation.description`, `SellerTranslation.description`) — HTML** из
rich-text редактора админки (tiptap), колонка по-прежнему `TEXT`. Санитайз — **на входе**, в DTO
(`@Transform(toRichText)` + `@MaxLength(20000)`, `src/common/rich-text.ts`, `sanitize-html`), а не
на выдаче: пишут описания и продавцы, а мобилка рендерит сохранённое как есть. Allowlist —
`p, br, strong, em, u, s, h2, h3, ul, ol, li, blockquote` без единого атрибута: ссылок, картинок и
видео в описании нет по продукту (`a` раскрывается в текст, медиа вырезаются вместе с
содержимым). Пустой документ редактора (`<p></p>`) санитайзер превращает в `''`, дальше `clean()`
→ `null` — фолбэк на RU и `auto` работают как с плоским текстом. Мапперы отдают HTML без
преобразований (`description` мобилке, `translations[].description` админке); старый plain text
перевела миграция `20260911120000_description_html`.

`OrderItem.variant` — снапшот атрибутов варианта **сырыми** (`{ seedling, potVolumeMl,
stemCount, heightCm }`, `null` у заказов до вариантов), без языка: подпись собирают клиенты.
Сервер форматирует её только для ботов (`formatVariantRu`, `src/listings/variant.ts`).

**`OrderItem` — снапшот сразу по всем локалям**, JSON вместо строки
(`catalogItemName`/`unit: Json`, `src/i18n/localized-text.ts`: `toLocalizedText`/`pickText`).
Причина: снапшот заказа обязан пережить смену языка пользователем, поэтому на момент
оформления в БД кладётся объект `{ RU, UZ, EN }` сразу, а не строка на одном языке.

**`User.locale`** — язык пушей и Telegram-DM: они уходят вне HTTP-запроса, заголовка
`Accept-Language` там нет. Проставляется `POST /mobile/auth/locale` (без тела — локаль берёт
из того же заголовка, что и остальные запросы, вызывается мобилкой после логина и на смену
языка интерфейса); `null` = ещё не сообщён, используется `DEFAULT_LOCALE`.
`CUSTOMER_GROUP_STATUS_MESSAGES`/`ORDER_TITLE` (`src/orders/order-status.ts`) ключуются
локалью — `OrderNotifier.groupStatusChanged` резолвит её из `User.locale` (см.
«Уведомления»).

⚠️ **Колонка nullable и без дефолта, а Prisma компилирует `not` в голое `locale <> $1`** —
NULL под такой предикат не попадает. Поэтому любой фильтр «язык отличается» обязан включать
`{ locale: null }` явно (`OR: [{ locale: null }, { locale: { not: locale } }]`, см.
`UsersService.setLocale`): без этого первая — единственно важная — запись языка матчила 0 строк,
`updateMany` при этом не бросает, эндпоинт отвечал 204, и пуши с Telegram-DM навсегда
оставались на `DEFAULT_LOCALE`. Тот же вопрос задавать себе на каждой nullable-колонке.

**Ошибки API.** `src/i18n/messages.ts` (`ERRORS`/`ERROR_MESSAGES`/`translateError`) + `err()`
(`src/i18n/api-error.ts`) — сервис бросает `throw new BadRequestException(err(ERRORS.KEY,
params?))` вместо русской строки, `LocalizedExceptionFilter`
(`src/common/filters/localized-exception.filter.ts`, **первый и единственный глобальный
фильтр в проекте**, `APP_FILTER` в `app.module.ts`) переводит `messageKey` по
`Accept-Language` в момент ответа. Правило границы: переводятся только ошибки, которые видит
**мобилка** — админские (`'Чужая категория продавца'`, `'Недостаточно прав'` и т.п.) остаются
обычными русскими строками, заводить перевод для всех ~90 мест `throw new *Exception` в
проекте не нужно. Тело нелокализованных ошибок (обычная строка, массив от `ValidationPipe`)
фильтр пропускает как есть.

## API

Глобального префикса нет.

### Версионирование мобильного API

URI-версии (`app.enableVersioning`, `src/main.ts`), `defaultVersion: VERSION_NEUTRAL` —
admin, вебхуки и `health` живут без префикса и версий не знают. Мобильные контроллеры
регистрируются сразу на две версии (`MOBILE_API_VERSIONS`,
`src/common/decorators/api-version.decorator.ts`):

- **v1** — `/mobile/...` без префикса. **Заморожена** под уже установленные сборки (до дерева
  категорий): контракт не меняется, новых эндпоинтов не появляется.
- **v2** — `/v2/mobile/...`, текущая мобилка ходит только сюда. Всё новое и ломающее — здесь.

Хендлер узнаёт версию через `@ApiVer()` (`1 | 2`). Эндпоинт, которого в v1 не было, —
`@Version('2')` на хендлере (`GET /v2/mobile/categories/:code`) или `version: '2'` на
контроллере (`mobile/feed`). Расхождения v1 эмулируются **в контроллерах, на выходе сервиса**
(внутри `cache.wrap` лежит только v2-форма):

- `GET /mobile/categories` → `CategoriesService.findStorefrontLegacy`: плоский список родов
  (подкатегорий `houseplants`) по имени, `parentId` игнорируется, свой кэш-нэймспейс
  `categories-v1`;
- `GET /mobile/listings?categoryId=` → id рода перекладывается в `subcategoryId`;
- листинг (витрина, деталка, избранное, корзина) → `toLegacyListing`
  (`src/listings/mobile-listing.ts`): `category` = род `{ id, name } | null`, как до миграции.

Ломающее изменение контракта = правка только в v2 + эмуляция в v1. Когда старые сборки
вымрут (после подъёма `minSupportedVersion`), v1 и `toLegacyListing` удаляются.

**Админка** — везде `AuthenticatedGuard + RolesGuard`, кроме `auth`:

| Роут | Роли | Эндпоинты |
|---|---|---|
| `admin/auth` | — | `POST login` (LocalAuthGuard), `POST logout`, `GET me`, `POST telegram/link`, `POST telegram/unlink` |
| `admin/categories` | SUPER_ADMIN, SELLER | CRUD + `PATCH /:id/status` и `POST /:id/icon` — **только SUPER_ADMIN** (`@Roles` на хендлере перебивает класс). Список: `root=true` — верхний уровень по `position`, `parentId` — подкатегории. Без `parentId` создаётся категория товаров (только SUPER_ADMIN, `code` обязателен, дубль → 409); с `parentId` — подкатегория (`code` запрещён). `code`/`position` правит только SUPER_ADMIN. Смена статуса запрещена (409), пока к категории привязана хотя бы одна позиция каталога (на любом уровне) или подкатегория. Иконка — только верхнему уровню, webp до 256px |
| `admin/countries` | SUPER_ADMIN | CRUD, `DELETE /:id` — 409, пока к стране привязана хотя бы одна позиция каталога. Платформенный справочник — нет ни `sellerId`, ни ревью, роль ровно одна |
| `admin/catalog` | SUPER_ADMIN, SELLER | CR + `PATCH /:id` (без `DELETE /:id` — удаления нет, только статус; смена статуса запрещена 409, пока по позиции есть хотя бы один листинг), `POST /:id/media`, `DELETE /:id/media/:mediaId`, `PATCH /:id/media/:mediaId/reorder` |
| `admin/listings` | SELLER, SUPER_ADMIN | CRUD, `sellerId` из пользователя; 409 на дубль варианта. `POST /:id/media`, `DELETE /:id/media/:mediaId`, `PATCH /:id/media/:mediaId/reorder` — своя галерея варианта; ответ несёт `ownMedia` (все статусы) |
| `admin/orders` | SELLER, SUPER_ADMIN | `GET /` — группы (фильтр `status`, поиск по номеру группы/заказа/телефону/имени), `GET /:id` (`:id` — id группы), `PATCH /:orderId/status`, `PATCH /:orderId/courier` (`:orderId` — id заказа внутри группы) — **только `SUPER_ADMIN`** |
| `admin/sellers` | SUPER_ADMIN | CRUD + `POST /:id/image` (баннер) |
| `admin/sellers/:sellerId/staff` | SUPER_ADMIN, **владелец** | `GET /`, `POST /`, `PATCH /:staffId`, `DELETE /:staffId`, `POST /:staffId/telegram/invite`, `POST /:staffId/telegram/unlink` |
| `admin/metrics` | SUPER_ADMIN | `GET users`, `GET orders`, `GET catalog`, `GET overview` |
| `admin/settings` | SUPER_ADMIN | `GET /`, `PATCH /` — тариф доставки/порог бесплатной доставки, ступени базовой наценки `markupTiers` (набор заменяется целиком) и шаг округления `priceRoundingStep` (их смена пересчитывает цены всей витрины) |
| `admin/app-versions` | SUPER_ADMIN | `GET /`, `PATCH /:platform` — версии приложения в сторах |
| `admin/broadcasts` | SUPER_ADMIN | `GET /`, `GET /:id`, `POST /audience-count`, `POST /` — ручные рассылки покупателям (см. «Уведомления → Рассылки») |
| `admin/customers` | SUPER_ADMIN | `GET /?search` — живые покупатели, выбор получателей рассылки |
| `admin/promotions` | SUPER_ADMIN | CRUD акций, фильтр `state=active\|scheduled\|ended\|disabled`; `PATCH` с `items` заменяет состав целиком. Мутация сразу пересчитывает цены листингов акции (старого и нового состава) |
| `admin/price-priorities` | SUPER_ADMIN | `GET /` — источники цены сверху вниз, `PUT /` `{ order }` — новый порядок целиком (`BASE_MARKUP` последним, иначе 400); пересчитывает всю витрину |

`SELLER` жёстко скоупится своим `sellerId`; его query-параметр `sellerId` игнорируется.

**Команда — отдельный контроллер** (`admin-seller-staff.controller.ts`), а не хендлеры в
`AdminSellersController`: у того на классе `@Roles(SUPER_ADMIN)`, а сюда пускают ещё и
владельца. Роли тут мало — `SellerStaffService.assertCanManage` дополнительно требует
`seller.ownerUserId === user.id`, иначе рядовой сотрудник заводил бы себе коллег. Владельца
удалить нельзя (400), P2003 при удалении → 409.

**Мобилка.** Optional-auth в проекте нет — доступ бинарный, на уровне контроллера.

| Роут | Guard | Эндпоинты |
|---|---|---|
| `mobile/auth` | JwtAuthGuard на `me`/`logout`/`email/link/*` | `POST telegram/session`, `GET telegram/session/:nonce`, `POST telegram/miniapp`, `POST email/session`, `POST email/verify`, `POST email/link/session`, `POST email/link/verify`, `POST refresh`, `GET/PATCH me`, `POST logout` |
| `mobile/feed` | **публичный** | `GET /?cursor&limit` — лента главной: `{ items: FeedItem[], nextCursor }`, `FeedItem = { type: 'listing', id, listing }`. Порядок решает только бэкенд (`src/feed/`, сейчас — дефолтная витрина: акции → новые; дальше — рекомендации). Конверт `type` — чтобы подмешивать другие блоки без смены контракта, клиент пропускает незнакомые `type` |
| `mobile/categories` | **публичный** | `GET /` без `parentId` — категории товаров (плитки главной, по `position`, с `code`/`iconUrl`), с `parentId` — его подкатегории (по имени); `GET /:code` — категория товаров по `code` (диплинк экрана категории) |
| `mobile/listings`, `mobile/countries`, `mobile/sellers/:id` | **публичные** | витрина; сервис жёстко фильтрует (`ACTIVE`+`stock>0`, `APPROVED`, `ACTIVE`) и игнорирует `status` из query. Листинги отдаются **плоским** контрактом (см. «Контракт листинга для мобилки»); `seedling=true` — только ростки (`false`/нет параметра — без фильтра). Категория — `categoryCode` (мобилка, экран категории) или `categoryId`, подкатегория — `subcategoryId`. `mobile/listings` дополнительно принимает `sort` (`newest`\|`price_asc`\|`price_desc`\|`free_delivery`) — опционален, без него — `createdAt desc`. Без sort, `newest` и `free_delivery` сначала отдают акционные (`onPromo`), ценовые сортировки — нет. `free_delivery` — затем позиции с `CatalogItem.freeDelivery`, внутри групп сначала дешёвые; фильтра по доставке нет намеренно (он прятал половину витрины). Опциональный `createdWithinDays` (1..90) — только листинги с `createdAt` за последние N дней, скользящее окно от текущего момента; сортировка при этом обычная. Мобилка его больше не шлёт (секция «Новинки недели» удалена), остался для `admin/listings` и старых сборок. `mobile/countries` отдаёт справочник целиком — фильтра видимости у стран нет |
| `mobile/catalog` | JwtAuthGuard | `GET /` — ⚠️ асимметрия: остальная витрина публичная |
| `mobile/cart` | JwtAuthGuard | `GET /`, `POST items`, `PATCH/DELETE items/:id`, `DELETE /` |
| `mobile/favorites` | JwtAuthGuard | `GET /` — `CursorPage<ListingResponse>`, `GET /ids` — `{ listingIds }`, `PUT /:listingId`, `DELETE /:listingId` |
| `mobile/addresses` | JwtAuthGuard | CRUD, всё scoped по `userId` |
| `mobile/order-groups` | JwtAuthGuard | `POST /`, `GET /`, `GET /:id`, `POST /:id/cancel` |
| `mobile/notifications` | JwtAuthGuard | `GET /`, `POST read`, `POST push-token`, `DELETE push-token` |
| `mobile/settings` | **публичный** | `GET /` — `{ deliveryFee, freeDeliveryThreshold }`, как остальная витрина |
| `mobile/app-version` | **публичный** | `GET /?platform&version` — вердикт по обновлению из стора |

Плюс `GET /health` и вебхуки `POST /telegram/webhook` (основной бот) и
`POST /telegram/webhook/seller` (бот продавца) — без гварда, каждый сверяет свой секрет в
заголовке `x-telegram-bot-api-secret-token`, скрыты из Swagger `@ApiExcludeController`.

**Метрики** — счётчики юзеров/заказов/каталога и `overview`; `from`/`to` включительно, оба
необязательны (нет = за всё время), кэша нет. ⚠️ «Сегодня» считается по UTC, не по Ташкенту;
`revenue` исключает `CANCELLED`, а `byStatus` — нет, поэтому суммы не сходятся by design.

## Заказы

**Один checkout = одна `OrderGroup` + N заказов.** Корзина может содержать листинги разных
продавцов, поэтому `createFromCart` сперва создаёт `OrderGroup` (контакты, адрес, оплата,
общий итог), затем режет корзину по `sellerId`: каждому свой `Order` со своим статусом,
`groupId` — FK на эту группу. Эндпоинт `POST /mobile/order-groups` отдаёт группу целиком
(`OrderGroupResponse`, вложенные `orders`), а не массив заказов.

**Гонка за остатком.** Списание — условным апдейтом внутри транзакции:
`updateMany({ where: { id, stock: { gte: qty } }, data: { stock: { decrement: qty } } })`,
`count === 0` роняет транзакцию. Проверка *до* транзакции нужна лишь ради понятной ошибки с
названием товара. Отмена возвращает остаток (`increment`) там же. Тот же приём — claim сессии
в `TelegramAuthService.poll`.

**Статусы — `src/orders/order-status.ts`.** `ALLOWED_TRANSITIONS` — **единственный источник
правды**: из неё валидируется `PATCH /admin/orders/:orderId/status` (только `SUPER_ADMIN`) и
селект в админке. Дублировать нельзя. Там же подписи статусов/кнопок и тексты покупателю.

**Админка листает группы, не заказы.** `GET /admin/orders` и `GET /admin/orders/:id` отдают
`OrderGroupResponse` (группа — корень, `orders: OrderResponse[]` — без обратной ссылки на
группу, циклов нет). `SELLER` получает группы, где участвует, но внутри — только свои `orders`
(изоляция — в `where` на уровне `orders` при запросе, не постфактум фильтрацией ответа), и
суммы группы (`itemsTotal`/`deliveryFee`/`total`) пересчитаны по видимому
(`toSellerOrderGroupResponse`) — иначе он видел бы оборот соседа по группе. Статус и курьера
меняет только `SUPER_ADMIN`: `PATCH /admin/orders/:orderId/status|courier` берёт id
конкретного `Order` внутри группы, но отдаёт группу целиком — деталка в админке заменяет своё
состояние одним объектом. Мобилка листает те же группы через `mobile-order-groups.controller.ts`
(`POST/GET /mobile/order-groups`, `GET /:id`, `POST /:id/cancel`) — покупателю заказ **это**
группа, плоских `Order` в ответе нет нигде. Старых `/mobile/orders` (заказ с вложенной группой)
больше не существует: установки из Play, оставшиеся на прежней версии приложения, перестают
работать до обновления — решение принято осознанно (тогда ещё не было ни экрана «обновите
приложение», ни версий API; теперь ломающее идёт в v2, см. «Версионирование мобильного API»).

```
NEW → CONFIRMED → ASSEMBLING → DELIVERING → ARRIVED → DELIVERED
        (из любого нетерминального) → CANCELLED
```

Из `DELIVERING` можно закрыть сразу в `DELIVERED`. `ARRIVED` («курьер на месте») существует
ради уведомления «выходите». Покупатель отменяет сам только из `NEW`/`CONFIRMED`.

**Доставка.** Либо `savedAddressId` (тогда сырые поля игнорируются, принадлежность проверяет
`AddressesService.findOwned`), либо сырые поля — и в этой ветке `deliveryLat`/`deliveryLng`
**обязательны**: точку даёт Яндекс-пикер на клиенте, гео-API на бэкенде нет. Флаг
`saveAddress` (только с сырыми полями) кладёт `SavedAddress` в ту же `$transaction`. Адрес
резолвится **один раз на весь checkout** и кладётся в `OrderGroup` (не копируется в каждый
`Order`). Курьеру уходит текст + нативная карточка локации Telegram — у неё встроенная кнопка
«Маршрут» в Яндекс/Google Картах. Модели курьера нет: `courierName`/`courierPhone` (на
`Order`) — задел, продавец пересылает карточку сам (пересылка сохраняет геоточку).

**Деньги.** Доставка платформенная и считается **один раз на весь чекаут** —
`SettingsService.quote(itemsTotal, { allFreeDelivery })` (`src/settings/settings.service.ts`,
единственное место с формулой доставки), результат снапшотится в `OrderGroup.deliveryFee/total`
при оформлении. `Order.itemsTotal` — розница позиций продавца, `Order.costTotal` — выплата
ему, обе без доставки. Бесплатно, если
сумма товаров достигла `PlatformSettings.freeDeliveryThreshold` **или** вся корзина состоит из
позиций с `CatalogItem.freeDelivery` (смешанная корзина — платная, иначе один дешёвый
«бесплатный» товар открывал бы бесплатную доставку на всё). Оплата только `CASH`, поэтому
`paymentMethod` в `CreateOrderDto` отсутствует, бэкенд ставит его сам на `OrderGroup`.
Payme/Click — добавлением значений в енам; `providerTxnId`/`providerPayload` нет намеренно: у
провайдера на заказ бывает несколько попыток, это будущая модель `Payment`.

**После коммита**, в этом порядке: `cache.bump()` → бэкфилл телефона/имени → уведомление продавцу.

## Ценообразование

**Две цены.** `Listing.costPrice` — себестоимость, её вводит продавец (столько платформа должна
ему). `Listing.price` — розница, её платит покупатель. Мобилка видит **только `price`**, как и
раньше; `costPrice` не уходит в мобилку никогда (мобильные мапперы перечисляют поля явно,
корзина — тоже, без спреда Prisma-строки). В админке `SELLER` видит только себестоимость
(`toAdminListingResponse`, `toSellerOrderGroupResponse` подставляет её вместо розницы в те же
поля), `SUPER_ADMIN` — обе цены, источник цены, свою наценку и маржу (`toAdminOrderGroupResponse`).

**`price` денормализована: считается при записи, а не при чтении.** Иначе сломались бы
сортировка/фильтр/курсор по цене в SQL и индекс `(status, price)`. Писать её может
**только** `PricingService.recalculate(where, tx?)` (`src/pricing/pricing.service.ts`): грузит
листинги кусками, прогоняет движок и обновляет лишь изменившиеся строки. `cache.bump()` —
на вызывающем, после коммита. Триггеры:

- `ListingsService.create/update` — в той же транзакции, что и запись `costPrice`/
  `customMarkupBps` (свою наценку принимает только от `SUPER_ADMIN`, продавцу — 403);
- `PATCH /admin/settings` с `markupTiers`/`priceRoundingStep` и `PUT /admin/price-priorities`
  — вся витрина (`PricingService.updateSettings`/`setPriorities`; живут в pricing, т.к.
  `SettingsModule` о ценообразовании не знает — иначе цикл модулей);
- чекаут (списание остатка) и отмена (`restock`) — затронутые листинги, в той же транзакции;
- CRUD `admin/promotions` — состав акции (старый и новый), в той же транзакции;
- полночь по Ташкенту (`PricingScheduler`) — акции, чья граница дат наступила.

⚠️ Любой новый код, меняющий вход движка (`costPrice`, `customMarkupBps`, ступени, приоритеты,
акции, настройки), обязан звать `recalculate` — иначе витрина покажет устаревшую цену.

**Движок — чистая функция** `resolvePrice` (`src/pricing/price-engine.ts`), без I/O. Источники
цены пробуются в порядке `PricePriority` (по умолчанию акция → своя наценка → базовая),
срабатывает **первый подходящий**: `PROMOTION` — есть акция в окне дат и её цена ниже обычной
розницы; `LISTING_MARKUP` — у листинга задан `customMarkupBps`; `BASE_MARKUP` — подходит
всегда, поэтому обязан быть последним (`setPriorities` отвергает иной порядок). Если своя
наценка стоит выше акций, акция на таком листинге не применяется. Результат пишется в
`Listing.priceSource`.

**Базовая наценка — ступени** `MarkupTier` по себестоимости за единицу: `minCost` — нижняя
граница включительно (первая ступень всегда с 0), верхняя — следующая ступень. Вся
себестоимость берётся под процент своей ступени («плоско»), но цена **не опускается ниже
максимума предыдущих ступеней** (`baseMarkup`): иначе у границы «до 50 000 → 60%, дальше
40%» товар за 51 000 стоил бы дешевле товара за 50 000 — за границей цена стоит «полкой»,
пока процент новой ступени её не догонит. Обычная розница (своя или ступенчатая) округляется
вверх до `priceRoundingStep` и **никогда не опускается ниже `costPrice`**. Арифметика
целочисленная (тийины и bps).

**Снапшот в заказ.** `OrderItem` хранит `price`/`total` (розница), `costPrice`/`costTotal` и
`pricing: { markupBps, source }` (`markupBps` — наценка обычной розницы именно этой позиции:
своя или её ступени); `Order.costTotal` — выплата продавцу. У заказов до миграции
`20260927120000_price_sources` вместо `source` лежат `appliedRuleId`/`ruleName` скрытых
правил цены — раздел удалён, строки не переписываются.
Миграция `20260924120000_pricing` цены покупателей **не меняла**: старый `listings.price`
остался розницей, а `costPrice = FLOOR(price / 1.2)` — именно FLOOR, тогда движок при наценке
20% и шаге 100 тийинов возвращает ровно прежнюю цену (для цен в целых сумах). Заказы до неё
получили `costPrice = price`, маржи у них нет — выплаты по ним прошли по старой цене.

**Акции (`Promotion`)** видны покупателю: в мобилку уходят `price` (с акцией), `oldPrice`
(зачёркнутая «было») и `promotion { id, title, description, endDate }`; процент на плашке
клиент считает сам из `price`/`oldPrice`. У каждой позиции акции своя **фиксированная цена**
`PromotionItem.promoPrice` (процентов у акции нет; процент для админки выводит
`promotion.response.ts` из обычной розницы). Сохранение с ценой ниже `costPrice` → 400,
движок дополнительно держит пол `costPrice` (продавец мог поднять себестоимость позже) и
цену по акции не округляет — её ввёл админ. Из акций листинга в окне дат берётся дающая
наименьшую цену — **скидку оплачивает маржа платформы**, выплата продавцу не меняется. Если
цена по акции не ниже обычной, акция **не применяется** (фейковое «было» с той же ценой
запрещено). «Было» не вводится руками — это обычная розница из движка. Инвариант
на `Listing`: `onPromo ⇔ promotionId ≠ null ⇔ oldPrice ≠ null`; `onPromo` — отдельная
NOT NULL колонка только ради `ORDER BY` (nullable-поле в orderBy ломает курсор Prisma).
Витрина (`sort` = `newest`/без sort/`free_delivery`) ставит акционные первыми; `price_asc`/
`price_desc` остаются строго по цене. Акции заводит только `SUPER_ADMIN`, `SELLER` их не
видит (ни в листингах, ни в заказах). Снапшот в заказ дополнен `oldPrice`/`promotionId`/
`promotionTitle` (RU) в `OrderItem.pricing`.

**Даты — с точностью до дня.** У акций админ выбирает первый и последний день
(`startDate`/`endDate`, `YYYY-MM-DD`, включительно) — API в днях, в БД `startsAt`/`endsAt`
ровно 00:00 по Ташкенту (UTC+5, `src/pricing/business-day.ts`), `endsAt` исключающая
(полночь после последнего дня). **Полуночный тикер** (`PricingScheduler`): при старте —
полный `recalculate({})` (ловит полночь, пропущенную при даунтайме/редеплое), дальше
`setTimeout` до следующей полуночи по Ташкенту (переставляется после каждого срабатывания,
без дрейфа `setInterval`) пересчитывает листинги акций, чья граница попала в
`(прошлый запуск, сейчас]`, и делает `bump`. Итог: по датам цена меняется только в 00:00;
правки из админки применяются сразу. Реплика одна (`numReplicas: 1`) — распределённого
лока нет; при масштабировании тикер надо выносить.

## Уведомления

Три канала, все дёргает `OrderNotifier` (`src/orders/order-notifier.service.ts`):
**in-app лента** покупателю при смене статуса (вставка в БД обязательна, ошибка не глотается),
**push** покупателю на нативные установки и **Telegram** — продавцу в бот продавца (новый
заказ, отмена покупателем, по `staffTelegramId`) и покупателю в основной бот (по `telegramId`;
мягкий канал: нет токена или id — тихий no-op).

⚠️ **Покупателя уведомляет ГРУППА, а не `Order`** — все три канала. Единица уведомления та же,
что единица заказа в мобилке: плоских `/mobile/orders` нет, и каскад `changeGroupStatus` по трём
продавцам обязан дать **одно** сообщение «заказ едет», а не три с разными `orderNumber`.
`OrderNotifier.groupStatusChanged(group, { feedOnly? })` шлёт лента+push+Telegram, тексты —
`CUSTOMER_GROUP_STATUS_MESSAGES` (`src/orders/order-status.ts`, ключуется **сначала
`Locale`, потом** `OrderGroupStatus`, поэтому есть и `PARTIALLY_DELIVERED`; `NEW` не шлётся —
покупатель сам только что оформил). Язык резолвится из `User.locale` (пуши/DM уходят вне
HTTP-запроса, заголовка `Accept-Language` там нет — см. «Мультиязычность»), `null` →
`DEFAULT_LOCALE`. Заголовок и DM — `${ORDER_TITLE[locale]} №<groupNumber>` (`№` = группа,
`#` = `Order`, как в карточках бота).

⚠️ Условие отправки — **реальная смена выведенного статуса группы**, тот же инвариант, что у
`OrderGroupStatusHistory`. Проверку делает `OrdersService`, а не нотифаер: сравнивается
`OrderGroup.status` **до** операции и **после коммита** (`changeStatus`, `changeGroupStatus`,
`cancelMyGroup`). Флаг из `applyStatusTx` наружу не тащится — сравнение «до/после» схлопывает
каскад по N заказам в одну дельту само. Смена одного `Order`, не сдвинувшая
`deriveGroupStatus` (сосед позади), уведомления не даёт вовсе.

⚠️ **Самоотмена — `feedOnly`.** `cancelMyGroup` пишет строку в ленту (история должна быть
полной), но push и DM покупателю не шлёт: это уведомление человека о его же нажатии секунду
назад. Продавцам `cancelledByCustomer` уходит по-прежнему — и только по заказам, отменённым
**этой** операцией, а не по всем в группе.

Payload ленты и `data` пуша: `{ groupId, groupNumber, status }` под типом
`NotificationType.ORDER_GROUP_STATUS_CHANGED`. Старое значение `ORDER_STATUS_CHANGED`
(`{ orderId, orderNumber, status }`) осталось в енаме ради уже накопленных строк, но больше не
эмитится, поэтому **бутстрап-страница ленты бывает смешанной** — клиент обязан игнорировать
незнакомый `type`, а не падать на нём. `orderId` там указывал на сущность, которую мобилка
запросить не может: эндпоинта по одному `Order` в мобильном API нет.

**Push и Telegram-DM покупателю шлются оба, независимо.** `groupStatusChanged` вызывает
`PushService.sendToUser` и `TelegramNotifyService.sendToCustomer` каждый в своём try/catch —
падение одного канала не блокирует другой. Раньше Telegram-DM был фолбэком (слался только если
`sendToUser` вернул `false`), но `sendToUser` возвращает `true` уже по факту принятия
Expo-тикета, а не подтверждённой доставки: реальный вердикт FCM/APNs (например
`DeviceNotRegistered` у протухшего токена) приходит позже, через `checkReceipts`, вне этого
вызова — фолбэк на этом флаге молча оставлял покупателя без единого уведомления. Telegram-канал
и так нужен независимо от пуша: в Mini App и вебе пушей нет вовсе, а сообщение бота там
приходит в чат *под* приложением и невидимо, пока юзер в нём.

**`src/push/`** — отдельный домен по образцу `TelegramNotifyModule`: только исходящие, без
импортов, чтобы `OrdersModule` не получил цикл. `PushTokensService` — реестр (`register` —
upsert **по самому токену**, а не по паре с `userId`: токен принадлежит установке, и после
входа другого юзера на том же устройстве строка обязана переехать к нему, иначе пуши уйдут
прошлому владельцу). `PushService` — отправка через `expo-server-sdk` с двумя проходами
чистки битых токенов: тикеты сразу + receipts через 15 секунд (`DeviceNotRegistered` = снесли
приложение). Тексты берутся из `CUSTOMER_GROUP_STATUS_MESSAGES` — того же источника, что Telegram-DM;
это осознанное отступление от правила «текст живёт на клиенте», потому что тело пуша рендерит
ОС, а клиента в этот момент нет. `EXPO_ACCESS_TOKEN` опционален (пусто = как пустой
`TELEGRAM_BOT_TOKEN`).

⚠️ **Продавцу — веером по всей команде**, а не одному владельцу: `sellerTelegramIds(sellerId)`
собирает всех `User` с этим `sellerId` (плюс владельца отдельной веткой `ownedSeller` — на
случай пустого `sellerId` у него) и непривязанных отсеивает по `staffTelegramId != null`.
Рассылка идёт через `fanOut`, у которого **try/catch на каждого адресата**: заблокировавший
бота сотрудник не должен лишать уведомления остальных. Пустой список — warning в лог, заказ
живёт в админке.

`GET /mobile/notifications?after&limit` → `{ items, cursor, unreadCount }`;
`POST …/read` (`ids?`, без них — все; ownership обеспечивает скоуп по `userId`, id от клиента
ничего не доказывают). Лента — поллинг, без websocket.
`POST …/push-token` (`{ token, platform, deviceId? }` — `deviceId` = Android ID / iOS
idForVendor, переживает переустановку; при регистрации прочие токены того же устройства
удаляются, иначе каждая переустановка оставляла мёртвый токен, который FCM долго принимает без
ошибки) и `DELETE …/push-token` (`{ token }`, зовётся при
логауте: удаляем только этот токен, выход на одном устройстве не гасит пуши на остальных).

⚠️ Курсор — `seq Int @unique @default(autoincrement())`, **не `createdAt`**: в Postgres `now()`
— время старта транзакции, строки одной транзакции делят таймстемп, и `>` терял бы записи, а
`>=` зацикливался. Без `after` отдаётся бутстрап (последние `limit`, развёрнутые по
возрастанию) — клиент рисует их прочитанными и не тостит; `cursor` возвращается всегда (на
пустой странице — эхом присланный). `payload: Json` хранит данные события, а не текст: i18n в
клиенте. `NotificationsService` не знает ни про заказы, ни про Telegram — поэтому
`OrdersModule` импортирует его без `forwardRef`.

### Рассылки (`src/broadcasts/`)

SUPER_ADMIN пишет покупателям вручную из админки: `Broadcast` — история и счётчики, каждому
получателю — строка ленты `NotificationType.BROADCAST`. Аудитория — `ALL` (все `CUSTOMER` без
`deletedAt`) или `SELECTED` (`recipientIds`); кто зарегистрировался после `Broadcast.createdAt`,
не попадает.

- **Тексты — `LocalizedText` сразу всеми языками**: `title`, `body`, `buttonText` (RU
  обязателен, пустые UZ/EN не сохраняются — `pickText` падает на RU). Это исключение из
  «текст живёт на клиенте»: текст свободный, в коде клиента его нет. Payload ленты —
  `{ broadcastId, title, body }`, где `body` уже **plain text** всеми языками, язык выбирает
  клиент. `data` пуша — `{ type: 'BROADCAST', broadcastId }`.
- **`body` — HTML из tiptap.** `telegram-html.ts` приводит его к allowlist'у
  (`sanitizeBroadcastHtml`, это и сохраняется) и рендерит в два формата: HTML-подмножество Bot
  API (абзацы/заголовки/списки разворачиваются в переносы и «• »/«1. » — лишний тег даёт 400
  на всё сообщение) и plain text для push/ленты. Лимит — 3500 символов plain text.
- **Лента пишется синхронно** в `create()` (`createMany` пачками), push и Telegram — в фоне
  (`void deliver()`): очереди нет, прод — одна реплика. Рестарт посреди доставки её обрывает —
  `onModuleInit` переводит зависшие `SENDING` в `FAILED`.
- Push — `PushService.sendMany` (флаг на каждую установку); счётчики — по **людям**: отправлен =
  Expo принял хотя бы на одну установку, юзеры без токенов не считаются. Telegram —
  `TelegramNotifyService.sendBroadcastToCustomer`, который, в отличие от остальных методов,
  **возвращает исход**: ~25 сообщений/с, на 429 ждём `retry_after`, 403 (бот заблокирован)
  считается в `tgBlocked`, а не в ошибки.
- Android-канал пуша — пока `'orders'`: канал должен существовать на устройстве, иначе Android
  8+ пуш не покажет.

## Telegram

**Ботов два.** **Основной** (`TELEGRAM_BOT_TOKEN`) — покупатели: вход в мобилку и уведомления
им же. **Продавца** (`TELEGRAM_SELLER_BOT_TOKEN`) — кабинет заказов и уведомления продавцу.
Разделены потому, что один человек может быть и покупателем, и продавцом; каждый бот ищет
своего юзера по своей колонке (`telegramId` против `staffTelegramId`). Пустой токен любого из
них → приложение поднимается, эта часть просто не работает (warning в лог).

**Bootstrap отдельно от хендлеров, входящие отдельно от исходящих:** `telegram-bot.service.ts`
(только запуск: приватный `startBot()` поднимает оба бота, `handleUpdate(target, update)`),
`telegram-notify.service.ts` (исходящие, свой модуль), `telegram-auth.service.ts` (вход через
Telegram), `telegram-link.service.ts` (привязка/отвязка продавца),
`handlers/{seller,customer}.composer.ts` — по композеру на бот, цепочек `next()` между ними
больше нет. Вход по коду на почту (`src/auth/email-auth.service.ts`) в этом списке
намеренно отсутствует — у него нет ни одной зависимости от бота, см. «Аутентификация».

**Почему исходящие вынесены.** `OrdersModule` шлёт уведомления, а `seller.composer` зовёт
`OrdersService` — прямой цикл модулей. Он разорван тем, что `TelegramNotifyService` держит
собственные `Api` (это просто HTTP-клиенты к Bot API), а не инстансы `Bot`. Иначе нужен
`forwardRef`. Методы разведены по адресату — `sendToCustomer` (по `telegramId`, основной бот)
и `sendToSeller`/`sendLocationToSeller` (по `staffTelegramId`, бот продавца), чтобы нельзя
было перепутать бот и id.

**Вебхуки.** `POST /telegram/webhook` — основной, `POST /telegram/webhook/seller` — продавца,
у каждого свой секрет (`TELEGRAM_WEBHOOK_SECRET` / `TELEGRAM_SELLER_WEBHOOK_SECRET`).
URL продавца производный: `${TELEGRAM_WEBHOOK_URL}/seller` — чтобы на проде не заводить ещё
одну переменную с почти тем же значением.

**Кабинет продавца — без Mini App**, на inline-клавиатурах: активные заказы, «в доставке»,
карточка заказа и URL-кнопкой «Открыть в админке» (`ADMIN_URL`). Кабинет **read-only**:
кнопок статусов у карточки нет, колбэк `ord:<id>:<status>` убран вместе с ними — статус меняет
только `SUPER_ADMIN` из админки, иначе запрет обходился бы в два клика через бота. Старые
кнопки в истории чата (если остались с прошлой версии) просто не находят обработчик — grammy
их молча игнорирует. `/start` без payload от не-продавца — подсказка «вам в @<основной бот>».
Кабинет одинаков для всей команды: `resolveSeller` ищет юзера по `staffTelegramId` и требует
лишь роль + `sellerId`, поэтому сотрудник получает его без единой правки в композере.

> **`callback_data` — данные от клиента:** её можно подделать или нажать кнопку из
> пересланного сообщения. Поэтому роль и принадлежность заказа проверяются заново на **каждый**
> колбэк (`sel:list:*`, `sel:show:*`) — хотя менять тут всё равно нечего, кабинет только читает.

**Привязка продавца.** В админку он входит по email/паролю, `staffTelegramId` обычно `null`.
`POST /admin/auth/telegram/link` → `BotLinkSession(SELLER_LINK)` → ссылка/QR на
`t.me/<бот продавца>?start=sel_<nonce>`. `linkSeller` → `ok | expired | takenByStaff`:
владельца `staffTelegramId` он смотрит **до** апдейта, потому что P2002 знает только «занято»
(P2002 — бэкстоп на гонку). `POST …/telegram/unlink` обнуляет `staffTelegramId`: уведомления
молча перестают уходить, привязаться можно заново.

**Привязка сотрудника — инвайт-ссылкой, а не его собственным входом в админку.**
`POST /admin/sellers/:sellerId/staff/:staffId/telegram/invite` выписывает ту же
`BotLinkSession(SELLER_LINK)`, но на **чужой** `userId` — `TelegramLinkService.createSession`
принимает его параметром, так что новый флоу не понадобился. Сотруднику остаётся открыть
ссылку/QR у себя в Telegram; пароль ему можно вообще не заводить. Ради этого
`TelegramLinkService` вынесен в собственный `TelegramLinkModule` (как и `TelegramNotifyModule`):
`SellersModule` не может импортировать весь `TelegramModule` — тот тянет `OrdersModule`, вышел
бы цикл.

**Покупатель и staff — разные учётки, даже если Telegram один.** `telegramId` — адрес
покупателя в основном боте (и якорь входа в мобилку), `staffTelegramId` — адрес кабинета в
боте продавца; обе колонки unique, но независимы, поэтому совмещение ролей разрешено и
никаких проверок «это staff, не пускаем» больше нет (`src/common/telegram-identity.ts`).
Раньше колонка была одна и запрет был нужен, иначе выходило молчаливое слияние личностей:
заказы и телефон покупателя ложились в учётку продавца. Оставшийся инвариант — один Telegram
= максимум один покупатель и максимум один staff-аккаунт. Автоотвязки у покупателя нет
намеренно: `telegramId` — вход в его учётку, обнуление осиротило бы заказы и корзину.

## Аутентификация

**Мобилка — JWT (Bearer), access + refresh.** Защита `JwtAuthGuard` (`JWT_ACCESS_SECRET`).
Payload узкий — только `sub`/`role`/`sellerId` (`AuthPrincipal`): профильные поля
редактируемые и в токене протухали бы после `PATCH /me`, поэтому `GET /mobile/auth/me` читает
БД, а не claims. `POST /mobile/auth/refresh` — ротация (старый гасится, выдаётся новая пара);
в БД `sha256` от токена, в payload `jti`. `POST /mobile/auth/logout` отзывает refresh.

**Вход — через основной бот или по коду на почту**, оба пути — регистрация.
В `AuthService.issueTokens` сходятся:

1. *nonce + polling* — `POST /mobile/auth/telegram/session` → `{ nonce, botUrl, expiresIn }`,
   бот ловит `/start <nonce>`, `GET …/session/:nonce` отдаёт `pending | expired | confirmed` +
   токены. Токены выдаются **ровно один раз**: `consumedAt` ставится условным `updateMany`
   (`where consumedAt: null`), поэтому гонка двух поллеров не выдаст две пары.
2. *Mini App* — `POST /mobile/auth/telegram/miniapp { initData }`. Подпись проверяется вручную
   на `node:crypto` (`secret = HMAC("WebAppData", botToken)`, сверка `hash`, свежесть
   `auth_date`) — библиотека ради 15 строк не нужна.
3. *По коду на почту* — `EmailAuthService`, см. ниже. Бот в этом пути не участвует вовсе.

**Вход по коду на почту (`src/auth/email-auth.service.ts`, `EmailAuthSession`).**
`POST /mobile/auth/email/session { email }` → код генерится сразу и уходит письмом через
Resend (`src/mail/`) → `{ nonce, expiresIn }` → `POST …/email/verify { nonce, code }` → токены
(тот же однократный claim, что у `TelegramAuthService.poll`). Поллинг-эндпоинта нет: код уже в
письме, ждать нечего. 5 неверных кодов подряд гасят сессию; анти-флуд свой, на подсчёте сессий
по адресу (throttler в проекте нет): 5 за 15 минут на один адрес → **429**. Пустой
`RESEND_API_KEY` → приложение поднимается (warning в лог), `email/session` → **400**; провал
самой отправки письма гасит созданную сессию и превращается в **502**.

⚠️ **Легаси-email.** У части юзеров `email` вписан вручную через профиль ещё до перехода на
email-вход и никем не подтверждён (`emailVerifiedAt = NULL`). Поиск в `verify` идёт по `email`
**без** фильтра по `emailVerifiedAt` — иначе такой юзер попадал бы в тупик (логин его не
находит, а создание новой учётки падает на unique-индексе, и починить через профиль уже
нельзя — поле стало нередактируемым); найденной неподтверждённой учётке `emailVerifiedAt`
проставляется прямо в момент успешной проверки кода. Инвариант «без доступа к ящику войти
нельзя» сохраняется полностью — код ушёл именно на этот адрес.

Коллизии проще телефонных, потому что якорь ровно один (адрес): юзер с этим `email` есть →
логиним его (заодно подтверждая легаси-адрес выше); никого нет → `users.createFromEmailLogin`
заводит нового сразу с `emailVerifiedAt`; P2002 на гонке записи → **409**.

**Привязка почты авторизованному юзеру** (вошедшему через Telegram): `POST
…/email/link/session { email }` (`JwtAuthGuard`) → **409** сразу, если адрес занят **другой**
учёткой, не дожидаясь письма → `POST …/email/link/verify { nonce, code }` → `user.email`/
`emailVerifiedAt` обновляются на текущей учётке, P2002 на гонке → 409. Это единственный способ
попасть на аккаунт адресу — `PATCH /mobile/auth/me` его больше не принимает.

**Тестовый аккаунт Play Store.** `TEST_LOGIN_EMAIL` + `TEST_LOGIN_OTP` (работает, только если
заданы **обе**): с этим адресом `email/session` не отправляет письмо через Resend, а сразу
готовит вечный код, который принимает `email/verify`. У ревьюера Google нет доступа к нашей
почте — без этой ветки верификацию не пройти. Юзер под тест-адрес заводится лениво, при первом
входе (сид намеренно содержит только супер-админа).

Мобилке он виден по флагу **`isTest`** в `AuthUser` (`GET /mobile/auth/me`, там же и ответ
`PATCH /me`, и `GET /admin/auth/me`). Считается в одном месте — `isTestAccount`
(`src/common/test-account.ts`, зовёт `AuthService.toAuthUser`): совпадение `User.email` с
`TEST_LOGIN_EMAIL` при заданных **обеих** env. Колонки в БД нет намеренно — флаг целиком
выводится из env + адреса. ⚠️ Из этого следует **запрет на правку профиля**: `updateProfile`
отдаёт тестовому аккаунту **403** на любой `PATCH /mobile/auth/me`, а `EmailAuthService.
createLinkSession` — тот же **403** на попытку сменить себе почту через link-флоу; иначе
тестовый аккаунт мог бы сам себя «расколдовать», и следующий вход по `TEST_LOGIN_EMAIL` завёл
бы новую учётку. Обе проверки — в сервисах, а не в контроллерах, чтобы их нельзя было обойти
мимо метода.

`PATCH /mobile/auth/me` — `{ name?, phone? }`, пустая строка очищает поле, занятый `phone` →
**409**, тестовый аккаунт → **403**. `email` в теле не принимается вовсе: глобальный
`ValidationPipe({ forbidNonWhitelisted })` отвергает такое тело **400**-й — это якорь входа, и
менять его можно только кодом на почту (см. выше).

⚠️ **Телефон заполняется ровно один раз и дальше неизменяем** (**403** на попытку сменить или
очистить; прислать тот же номер можно — клиент шлёт форму целиком, сверка идёт по
`normalizePhone`, и значение в БД при этом не переписывается). Причина: подтверждения номера в
этом эндпоинте нет, а `phone` уникален, уходит в снапшоты заказов и служит контактом курьеру —
свободный `PATCH` позволял бы занять чужой номер. Пустой `phone` дозаполнить можно, это и есть
тот единственный раз; бэкфилл из checkout работает по тому же правилу (`!user.phone`).

### Удаление аккаунта

`DELETE /mobile/auth/me` → **204** (`UsersService.deleteAccount`). Требование Google Play:
приложение с регистрацией обязано уметь удалять учётку изнутри. Веб-страница запроса —
https://privacy.egen.uz/delete-account (репозиторий `egen-policy`), она же указана в форме
Data Safety.

⚠️ **Строку `users` не удаляем, а обезличиваем.** `Order.userId` стоит `onDelete: Restrict`
намеренно: заказы обязаны пережить уход покупателя ради отчётности продавца. Поэтому в одной
транзакции: удаляются `savedAddresses`/`cartItems`/`notifications`/`refreshTokens`/`pushTokens`
и незавершённые сессии входа (`telegramAuthSession`/`botLinkSession`/`emailAuthSession` — живая
сессия иначе восстановила бы привязку), в группах заказов (`OrderGroup`, не `Order` — снапшот
переехал туда) затирается контактный снапшот (`contactName` → «Удалённый пользователь»,
`contactPhone`/`deliveryAddress` → пусто, `deliveryComment`/`deliveryLat`/`deliveryLng` →
null), а у юзера обнуляются `telegramId`/`staffTelegramId`/`phone`/`email`/`emailVerifiedAt`/
`name`/`passwordHash` и ставится `deletedAt`. Эти колонки nullable+unique, поэтому обнуление
**освобождает** их: повторный вход по тому же адресу/номеру создаст новую учётку.

Отсюда два следствия, которые легко забыть:

- `findByPhone`/`findByEmail`/`findByTelegramId` ходят через `findFirst` c `deletedAt: null`,
  а не `findUnique` — иначе оставшийся хвост воскресил бы удалённую учётку;
- `JwtStrategy.validate` **делает запрос в БД** и кидает 401 при `deletedAt`. Один select по
  первичному ключу на авторизованный вызов — плата за то, что уже выданный access-токен живёт
  до конца TTL и без этой проверки удалённый аккаунт всё это время оставался бы рабочим.

**409, если есть заказы в нетерминальных статусах** («сначала завершите или отмените»): без
телефона и адреса курьер не доедет. Список статусов выводится из `ALLOWED_TRANSITIONS` через
`isTerminal`, второй копии карты переходов не заводим. Тестовому аккаунту → **403**, повторный
вызов на уже удалённом — идемпотентный no-op.

Боты: `TELEGRAM_USE_WEBHOOK=false` → long-polling (dev), `true` → `setWebhook` + контроллер.
Пустой `TELEGRAM_BOT_TOKEN` → приложение поднимается, основной бот не стартует (warning),
входа нет.

**Админка — session (httpOnly cookie).** `POST /admin/auth/login` (`LocalStrategy`) →
passport-сессия, cookie `connect.sid` (`httpOnly`, `sameSite=lax`, `secure` в prod).
Хранилище — Postgres через `connect-pg-simple` (таблица `session` создаётся вне Prisma,
настройка в `src/main.ts`). Защита — `AuthenticatedGuard`; в сессии только `userId`,
пользователь подтягивается в `SessionSerializer`.

**Роли.** `RolesGuard` + `@Roles(...)` ставится **после** guard'а аутентификации;
`getAllAndOverride` берёт роли хендлера поверх ролей класса. Матрица — в таблицах «API».

## Кэш и пагинация

**`CacheService`** (`@Global`, ioredis): `wrap(ns, params, fn)` и `bump()`. Ключ —
`sf:<version>:<ns>:<sha1(stableStringify(params))>`; `stableStringify` сортирует ключи и
выбрасывает `undefined`, иначе порядок полей DTO после `ValidationPipe({transform})` давал бы
разные хэши на один запрос. Инвалидация — `INCR sf:ver`: O(1), старые ключи становятся
недостижимы и истекают сами, без SCAN/DEL.

- Кэшируется **только публичная витрина** (`listings`, `listing`, `categories`, `category`, `countries`,
  `catalog`, `seller`, `settings`, `app-version`); админские списки — никогда. Пустой `REDIS_URL` →
  кэш выключен. ⚠️ `app-version` — единственное исключение из правила «локаль в `params`»:
  в кэш кладётся сырая строка со всеми тремя языками заметок, локаль резолвится уже
  после, в `AppVersionService.check()`.
- Fail-open: любая ошибка Redis = промах. `enableOfflineQueue: false`, `family: 0`
  (IPv6-DNS Railway), лог ошибок троттлится до 1/мин.
- Исключения из `fn` не кэшируются. Значения ходят через JSON, поэтому `Date` возвращается
  строкой — для HTTP-ответа нормально, как Prisma-сущность использовать нельзя.
- `bump()` зовут все мутации каталога/категорий/листингов/продавца и заказы — ⚠️ **после
  коммита**: изнутри транзакции кэш успел бы перезаполниться доккоммитными данными.
- ⚠️ **Локаль обязана входить в `params`** везде, где кэшируются локализуемые данные
  (категории, каталог, листинги, продавец) — иначе три языка (`RU`/`UZ`/`EN`) схлопнутся в
  один ключ и будут отдавать друг другу чужой текст, см. «Мультиязычность» выше.

**Курсорная пагинация** (`src/common/pagination.ts`, `CursorPaginationDto`): `cursor?` (id
последнего элемента) + `limit` (1..100, дефолт 20) → `{ items, nextCursor }`. Контракт: сервис
обязан запрашивать `take: limit + 1` (лишняя строка — признак «есть ещё», `toCursorPage` её
срезает) и держать `orderBy`, **заканчивающийся на `id`** — только это делает курсор
детерминированным. Используют listings, catalog, categories, orders, sellers; лента
уведомлений идёт по своему `seq` и этот контракт не использует. ⚠️ Витрина категорий/каталога
на публичных эндпоинтах (`findStorefront`/`findAll`) строится запросом **от таблицы
переводов**, а не от самой сущности (Prisma не умеет `orderBy` по to-many) — курсор при этом
остаётся id сущности, не id строки перевода, контракт `CursorPage` не меняется. Сортировка
витрины листингов (`sort=price_asc`/`price_desc`/`free_delivery`, `ListingsService.buildOrderBy`)
подчиняется тому же правилу: `id` всегда тайбрейкер последним в `orderBy` (`{ price }, { id }`),
иначе листинги с одинаковой ценой дублируются/пропадают между страницами. Под сортировку по
цене есть композитный индекс `@@index([status, price])` (витрина всегда фильтрует
`status: ACTIVE`).

## Контракт листинга для мобилки

`src/listings/mobile-listing.ts` — **единственное место**, где собирается листинг для
мобилки: `mobileListingInclude` + мапперы `toListingCard` (списки: витрина, избранное),
`toListingDetail` (`GET /mobile/listings/:id`) и `toCartListing` (корзина). `ListingsService`,
`FavoritesService` и `CartService` своих include/мапперов не держат — новое поле добавляется
здесь один раз.

- Ответ **плоский**: артикул `code`, `catalogItemId` (общий id позиции всех вариантов —
  группа вариантов в JSON-LD и фиде товаров веба), `name`/`unit`/`category { id, code, name }` (категория
  товаров, всегда есть)/`subcategory { id, name } | null`/`country { code, name }`/
  `freeDelivery` каталога лежат рядом с `price`/`oldPrice`/`stock` и атрибутами варианта
  (`seedling`, `potVolumeMl`, `stemCount`, `heightCm` — сырыми, подпись собирает клиент).
  Вложенного `catalogItem`, `sellerId`, `status`, `updatedAt` нет; вместо `status` —
  `available` (`ACTIVE && stock > 0`, нужен избранному).
- `media: { id, type, url, posterUrl }[]` — **итоговая** галерея: клиент не знает, фото это
  варианта или каталога. Правило выбора — `resolveMedia` (`src/listings/listing-media.ts`),
  им же пользуется обложка снапшота заказа (`coverUrl`).
- `seller` деталки — `{ id, name, bannerUrl }`: всё для превью продавца, второй запрос клиенту не
  нужен. `bannerUrl` скрытого (не `ACTIVE`) продавца — `null`.
- `promotion` и `seller` — только в деталке (у корзины есть `promotion` и `sellerId` — чекаут
  считает продавцов). HTML-`description` остаётся в карточке: его показывает лента reels,
  которая листает витрину. Деталка несёт `variants` — все доступные варианты той же позиции
  у того же продавца, включая текущий, в порядке `VARIANT_ORDER_BY`.
- Админка получает прежнюю вложенную форму (`listing.response.ts`, `adminListingInclude`)
  плюс атрибуты и `ownMedia`.

Контракт ломался на месте (раньше был вложенный `catalogItem`): бэкенд выкатывался вместе
с OTA мобилки, после чего поднимался `minSupportedVersion`. Так больше не делаем — следующие
ломающие изменения только в v2, v1 держит форму через `toLegacyListing`.

## Фото

`imageUploadOptions` (`src/admin/upload.options.ts`) — общие multer-опции: memoryStorage,
лимит 5 МБ, дешёвый пре-фильтр по клиентскому mimetype.

`ImageService.toWebp` (`sharp`): `metadata()` → проверка **декодированного** формата по белому
списку (jpeg/png/webp/avif/heif/gif/tiff; **SVG запрещён** — бакет публичный, SVG исполняет
скрипты) → `.rotate()` (EXIF-ориентация применяется до того, как метаданные срежутся) → resize
1600 `fit: inside` без апскейла → webp q80. EXIF/GPS не сохраняются; расширение и content-type
берутся из результата конверсии, никогда из `originalname`.

Иконка категории товаров (`POST /admin/categories/:id/icon` → `Category.iconKey`) — тот же
пайплайн, но `toWebp(buf, { maxSide: 256 })`: это плитка на главной, 1600px мобилке ни к чему.
Загрузку делает `CategoriesService.uploadIcon` (сначала проверяет, что категория верхнего
уровня, — иначе в бакете остался бы объект-сирота).

`StorageService` — S3-клиент (`forcePathStyle: true`). ⚠️ **В БД хранится только ключ
объекта** (`catalog/foo.webp`), не полный URL — `upload()` возвращает и в колонки
(`CatalogItemMedia.url`/`posterUrl`, `Seller.bannerUrl`, `OrderItem.catalogItemImageUrl`)
пишется именно ключ. Полный URL собирается только на чтении, `getUrl(key)`/
`getUrlOrNull(key)`: `S3_PUBLIC_URL` указывает на **конкретный бакет**, имя бакета входит в
значение (`http://localhost:9000/catalog` у MinIO, публичный домен у R2); ссылка
склеивается как `${S3_PUBLIC_URL}/${key}`, `S3_BUCKET` нужен только для самих S3-вызовов.
`getUrl` — с гвардом на уже-полный URL (если `key` начинается с `http`, отдаётся как есть):
Redis-кэш переживает редеплой, и без гварда значение, закэшированное до бэкфилла
(`prisma/backfill-media-keys.ts`), задвоило бы префикс. Собирать URL в доменных сервисах
(Catalog/Listings/Cart/Sellers) и в мэппере заказов (`order.response.ts`), не в
контроллерах — контроллеры отдают то, что вернул сервис, без собственной логики.

**Галерея каталога и варианта:** одна таблица `CatalogItemMedia` (`catalog_item_media`),
владелец ровно один — `catalogItemId` **или** `listingId` (CHECK в миграции
`20260929120000_listing_variants`; каскад от владельца). Одна таблица — чтобы видео-воркер
(`MediaProcessingService`) работал по `id`, не зная, чья галерея. Вся логика галереи —
`MediaGalleryService` (`src/storage/media-gallery.service.ts`, владелец — `MediaOwner`):
максимум 10 файлов, всегда `orderBy sortOrder asc`, reorder — обмен `sortOrder` с соседом
(`direction: 'up'|'down'`) в транзакции, удаление сначала гасит объект в S3
(fire-and-forget, ошибка логируется), потом строку. Владение проверяют доменные сервисы
(`CatalogService`/`ListingsService`) до вызова; файл — `assertMediaFile`
(`admin/upload.options.ts`). Удаление листинга гасит объекты его галереи в S3. Обложка
(`coverUrl(resolveMedia(...))`) копируется в `OrderItem.catalogItemImageUrl`. `SELLER` грузит
фото только для своих позиций и своих листингов. Баннер
продавца (`POST /admin/sellers/:id/image` → `Seller.bannerUrl`) — тот же пайплайн.

## Деплой (Railway)

`railway.json`: билд — `Dockerfile`, старт `sh -c 'prisma migrate deploy && exec node dist/main'`
(тот же, что `CMD` в Dockerfile, — `startCommand` его перекрывает, правятся оба), healthcheck
`/health`. **Без pnpm в рантайме**: обёртка висела бы лишним родительским процессом (~50 МБ),
`exec` отдаёт SIGTERM прямо node. Скрипт `start:railway` остался для ручного запуска.

**Память.** В рантайме `LD_PRELOAD` = **jemalloc** (`libjemalloc2`): на glibc нативная куча
sharp/libvips фрагментируется по per-thread аренам и в ОС не возвращается — RSS после первой
загрузки фото залипал с ~300 на ~700 МБ до рестарта. Туда же `sharp.concurrency(1)` +
`sharp.cache(false)` (`image.service.ts`) и `-threads 2` у ffmpeg (`video.service.ts`): по
умолчанию оба берут потоки по числу ядер **хоста**, а не контейнера.

Инфраструктура: Railway (сервис + Postgres + Redis) + **Cloudflare R2** для фото — Railway
Buckets приватные и публичных URL не дают, а ссылка на фото лежит в БД постоянной (presigned
не подходит). Специфика `NODE_ENV=production` (`src/main.ts`):

- `app.set('trust proxy', 1)` — иначе за TLS-терминатором `express-session` не поставит cookie
  с `secure: true`;
- cookie сессии `sameSite: 'none'` — админка на другом домене;
- `app.listen(port, '0.0.0.0')` — на `localhost` прокси не достучится (502);
- `CORS_ORIGIN` — точный список доменов, не `*` (с `credentials: true` браузер отклоняет `*`);
- боты — **только webhook** (оба, режим общий): при редеплое и нескольких репликах два
  поллера конфликтуют.
  `numReplicas: 1` не случайно — масштабирование даёт те же конфликты и гонки на инвентаре.

## Конвенции

- DTO — классы с `class-validator` + `@ApiProperty`; глобальный `ValidationPipe`
  (`whitelist`, `transform`, `forbidNonWhitelisted`) отклоняет лишние поля.
- Типы из `@prisma/client` в **декорированных сигнатурах** (`@CurrentUser() u: AuthUser`) —
  через `import type` (`isolatedModules` + `emitDecoratorMetadata`).
- После правки `schema.prisma` — `pnpm db:migrate`; на проде `pnpm db:deploy`.
- `prisma/` исключена из `nest build` (`tsconfig.build.json`), иначе сдвигается `dist/`.
- `CLAUDE.md` — просто `@AGENTS.md`, копии нет: правится только этот файл.

## Проверка изменений

⚠️ **Автотестов фактически нет:** ни одного `*.spec.ts` в `src/`. `test/app.e2e-spec.ts` —
нетронутый скаффолд Nest, ждёт `GET /` → `Hello World!`, такого роута нет, так что
`pnpm test:e2e` падает by construction. Всё проверяется руками (curl / Swagger). Инварианты,
которые стоит прогонять:

- витрина без токена: `listings`/`categories`/`sellers` — 200, `catalog`/`cart`/`orders`/
  `notifications` — 401;
- старый refresh после ротации → 401; сессии админки появляются в таблице `session`;
- `SELLER`, создавая подкатегорию/позицию каталога, получает `PENDING`, `SUPER_ADMIN` — `APPROVED`;
  категорию товаров (без `parentId`) `SELLER` создать не может (403), у `SUPER_ADMIN` без `code` → 400,
  с занятым `code` → 409; подкатегория у подкатегории → 400;
- позиция каталога: без `categoryId` → 400, `categoryId` подкатегории → 400, `subcategoryId` из
  чужой категории → 400; `PATCH` со сменой `categoryId` без `subcategoryId` снимает подкатегорию;
- `GET /v2/mobile/categories` — только верхний уровень по `position` с `iconUrl`;
  `?parentId=<houseplants>` — роды по имени; `GET /v2/mobile/categories/houseplants` — 200,
  несуществующий код — 404; `GET /v2/mobile/listings?categoryCode=houseplants` отдаёт то же, что
  `?categoryId=<id houseplants>`; `GET /v2/mobile/feed` — те же листинги, что
  `GET /v2/mobile/listings` без параметров, в конвертах `{ type: 'listing', id, listing }`;
- v1 (старые сборки): `GET /mobile/categories` — роды плоским списком по имени;
  `GET /mobile/listings?categoryId=<род>` — листинги рода, в карточке `category` = род
  `{ id, name }` (без `code`); то же `category` в `/mobile/listings/:id`, `/mobile/favorites`,
  `/mobile/cart`; `GET /mobile/feed` и `GET /mobile/categories/houseplants` — 404; admin-роуты
  под `/v2` не отвечают;
- второй `SELLER` не видит чужую кастомную категорию/позицию и не может сослаться на неё
  в листинге (403);
- заказ на количество больше `stock` не проходит; отмена возвращает остаток;
- после мутации каталога витрина сразу отдаёт свежие данные (значит `bump()` не забыт);
- уведомления покупателя считаются по группе: чекаут у двух продавцов, переведённый в
  `CONFIRMED` целиком, даёт **одну** строку в `/mobile/notifications` (`ORDER_GROUP_STATUS_CHANGED`,
  `{ groupId, groupNumber, status }`), **один** пуш и **одно** сообщение в Telegram (оба канала
  шлются независимо — не только пуш ИЛИ только Telegram); смена статуса одного заказа, не
  сдвинувшая `deriveGroupStatus`, не даёт ничего; повторный `PATCH …/group-status` тем же
  статусом — тоже; самоотмена пишет строку в ленту, но не шлёт покупателю ни пуша, ни сообщения в бот;
- вход по почте: верный код логинит, повтор того же `email/verify` → 401, 5 неверных кодов
  подряд гасят сессию, 6 `email/session` на один адрес за 15 мин → 429; легаси-юзеру с
  `emailVerifiedAt = NULL` логин попадает в ту же учётку и проставляет `emailVerifiedAt`;
- с заданными `TEST_LOGIN_EMAIL`/`TEST_LOGIN_OTP` вход по тест-адресу проходит **не отправляя
  письмо** (проверить в дашборде Resend); с пустыми env тот же адрес идёт обычным путём;
  привязка почты авторизованному юзеру (`email/link/session`+`verify`) даёт `emailVerified:
  true` в `GET /me`, а занятый другой учёткой адрес → 409 ещё на шаге `session`;
- тест-аккаунт: `GET /mobile/auth/me` → `isTest: true`, любой `PATCH /mobile/auth/me` → **403**
  (у обычного юзера `isTest: false` и правка профиля работает как раньше);
- телефон: юзеру с пустым `phone` `PATCH /me` его проставляет, повторная смена → **403**,
  очистка (`phone: ""`) → **403**, отправка того же номера в другом формате → 200 и значение
  в БД не изменилось;
- один Telegram даёт две независимые учётки: вход в мобилку через основной бот и кабинет
  через бота продавца (заказ от покупательской учётки приходит продавцу в его бот);
- команда: новый заказ приходит **всем** сотрудникам с привязанным Telegram, а не только
  владельцу; заблокировавший бота сотрудник не мешает доставке остальным; сотрудник без
  привязки просто пропускается; рядовой сотрудник получает 403 на `…/staff`, владелец чужого
  продавца — тоже; владельца удалить нельзя (400).
- ценообразование: листинг с `costPrice` 1 000 000 при одной ступени 20% → `price` 1 200 000;
  ступени `[0 → 60%, 50 000 сум → 40%]` при шаге 1 сум: себестоимость 49 999 сум → 79 999,
  50 000 и 51 000 → 80 000 (полка), 60 000 → 84 000; ни в одном ответе `/mobile/*` (листинги, корзина,
  избранное, заказы) нет `costPrice`; `SELLER` в `/admin/listings` и `/admin/orders` не видит
  розницы и `customMarkupBps`, а его `PATCH` с `customMarkupBps` → 403; смена ступеней в
  настройках и порядка в `admin/price-priorities` сразу пересчитывает витрину; `PUT` с
  `BASE_MARKUP` не последним → 400.
- акции: позиция с розницей 1 200 000 и `promoPrice` 960 000 → `price` 960 000, `oldPrice`
  1 200 000, `promotion.title` на языке `Accept-Language`; `promoPrice` ниже `costPrice` → 400,
  не ниже обычной розницы → `promotion: null`; своя наценка выше акций в приоритетах → у
  листинга со своей наценкой акции нет, у остальных есть; `sort=newest`/`free_delivery` — акционные первыми, курсор без
  дублей; `price_asc`/`price_desc` — строго по цене; корзина отдаёт `savings`; `SELLER` в
  `/admin/listings` не видит `oldPrice`/`promotion`; акция с `startDate` = завтра включается в
  00:00 по Ташкенту сама (в БД `startsAt` = `…T19:00:00Z` предыдущего дня по UTC).
- варианты: два листинга одного продавца по одной позиции (росток / 3 л + 60 см) → оба 201,
  третий с тем же набором → 409, тот же набор у другого продавца → 201; `?seedling=true` —
  только ростки; у варианта со своей галереей `media` только свои, у варианта без неё — фото
  каталога; `GET /mobile/listings/:id` → `variants` без `DRAFT`/`stock = 0`; в элементе
  витрины нет `catalogItem`/`description`/`costPrice`/`sellerId`, у медиа только
  `id/type/url/posterUrl`; чекаут пишет `order_items.variant`, в боте продавца строка
  позиции с подписью варианта; удаление листинга сносит его медиа (строки и объекты S3).
- артикул: `GET /mobile/listings/10001` и `GET /mobile/listings/<cuid>` того же листинга
  отдают одно и то же; `?search=10001` и `?search=%2310001` находят ровно его, `?search=роза`
  ищет по названию как раньше; у существующих листингов после миграции `code` ≥ 10001.
- slug: новый листинг без `slug` в теле получает `<транслит>-<атрибуты>-<code>`;
  `GET /mobile/listings/<slug>`, `/<code>` и `/<cuid>` отдают одно и то же, в ответе и в
  `variants[]` есть `slug`; `PATCH` с занятым slug → 409, с `Abc`/`abc` (без дефиса) → 400;
  переименование позиции каталога slug не меняет.
- код продавца (`sku`): листинг с `sku: "R-60"` → 201, второй у того же продавца с `R-60`
  → 409, у другого продавца → 201, две позиции без кода — ок; `sku: ""` сохраняется как
  `null`; `/admin/listings?search=r-6` находит `R-60`; в `/mobile/listings` поля `sku` нет,
  и `?search=R-60` на витрине его не находит.
- новинки: `GET /mobile/listings` без параметров отдаёт то же, что и раньше;
  `?createdWithinDays=7` — только `createdAt >= now − 7д`, акционные первыми, курсор без дублей;
  `createdWithinDays` = `0`/`91`/`abc` → 400; `/admin/listings?createdWithinDays=3` тоже фильтрует.
- описания: `PATCH /admin/catalog/:id` (и `/admin/sellers/:id`) с RU-описанием
  `<p>ok</p><script>x</script><img src=x><a href="//e">link</a><h1>T</h1>` сохраняет
  `<p>ok</p>link<h2>T</h2>`; `<p></p>` сохраняется как `null`, а UZ/EN без описания получают
  RU-фолбэк.
- мультиязычность: `GET /mobile/categories`/`catalog`/`listings` с `Accept-Language: ru|uz|en`
  отдают плоское `name`/`description`/`unit` на нужном языке, без `nameRu`; без заголовка — RU;
  запрос `ru` → `uz` → `ru` не путает языки (в Redis `KEYS 'sf:*'` три разных ключа на три
  локали); курсорная пагинация по имени работает без дублей/пропусков на каждом языке;
  создание категории только с RU-названием → в ответе админки `translations` содержат
  `auto: true` для UZ/EN, а мобилка с `Accept-Language: uz` показывает русское имя (фолбэк);
  ошибка (`add to cart` сверх остатка, 404 и т.п.) переведена по `Accept-Language`, ошибки
  админских путей остаются русскими; заказ, оформленный на одном языке, читается на другом —
  `catalogItemName`/`unit` в ответе меняются, а `order_items` в БД хранит JSON по всем трём
  сразу; `POST /mobile/auth/locale` проставляет `User.locale`, и следующий пуш/Telegram-DM
  по смене статуса заказа уходит на этом языке. ⚠️ Проверять именно **значение в БД**
  (`select locale from users where id = …`), а не 204 от эндпоинта: `updateMany` при нулевом
  совпадении не ошибка, и сломанный фильтр выглядит как успешный запрос — юзеру с ещё не
  проставленным (`NULL`) языком первый же вызов обязан записать не-NULL.
