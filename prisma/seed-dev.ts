/**
 * Демо-витрина для ЛОКАЛЬНОЙ разработки: `pnpm db:seed:dev`.
 *
 * Заполняет каталог разнообразными данными, чтобы руками прогнать мобилку и админку:
 * все четыре категории товаров, подкатегории (роды растений), страны, три продавца,
 * растения с несколькими вариантами (высота, горшок, стебли, росток), разный остаток
 * (0, «последний», много), черновики и архив, акция со скидкой, бесплатная доставка,
 * новинки и старые позиции, переводы на RU/UZ/EN.
 *
 * Правила:
 * - ⚠️ Отказывается работать не на localhost — прод и staging этим не трогаем.
 * - Повторный запуск ничего не дублирует: если демо-продавец уже есть, сид выходит.
 * - Фото — уже загруженные в локальный MinIO объекты (`S3_PUBLIC_URL`), новых не грузим.
 * - Цена считается тем же движком, что и в приложении (`resolvePrice`), slug — тем же
 *   `buildListingSlug`; после записи версия кэша витрины поднимается (как `cache.bump()`).
 */
import 'dotenv/config';
import { ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
import { Locale, PriceSource, PrismaClient, ReviewStatus, Role, ListingStatus } from '@prisma/client';
import Redis from 'ioredis';

import { buildListingSlug } from '../src/listings/listing-slug';
import { DEFAULT_PRICE_ORDER, resolvePrice, type PromotionCandidate } from '../src/pricing/price-engine';

const prisma = new PrismaClient();

const SEED_SELLER_EMAIL = 'greenhouse@seed.egen.local';
const DAY = 24 * 60 * 60 * 1000;
/** Сумы → тийины. */
const sum = (value: number) => value * 100;

type L10n = Record<Locale, string>;
const l10n = (RU: string, UZ: string, EN: string): L10n => ({ RU, UZ, EN });

// ─── справочники ────────────────────────────────────────────────────────────

const TOP_CATEGORIES: { code: string; position: number; names: L10n }[] = [
  { code: 'houseplants', position: 0, names: l10n('Комнатные растения', "Xona o'simliklari", 'Houseplants') },
  { code: 'pots', position: 1, names: l10n('Горшки и кашпо', 'Tuvaklar', 'Pots & Planters') },
  { code: 'soil-fertilizers', position: 2, names: l10n('Грунт и удобрения', "Tuproq va o'g'itlar", 'Soil & Fertilizers') },
  { code: 'supplies', position: 3, names: l10n('Инструменты', 'Asboblar', 'Tools & Supplies') },
];

const SUBCATEGORIES: { parent: string; key: string; names: L10n }[] = [
  { parent: 'houseplants', key: 'monstera', names: l10n('Монстера', 'Monstera', 'Monstera') },
  { parent: 'houseplants', key: 'ficus', names: l10n('Фикус', 'Fikus', 'Ficus') },
  { parent: 'houseplants', key: 'aglaonema', names: l10n('Аглаонема', 'Aglaonema', 'Aglaonema') },
  { parent: 'houseplants', key: 'sansevieria', names: l10n('Сансевиерия', 'Sansevieriya', 'Sansevieria') },
  { parent: 'houseplants', key: 'zamioculcas', names: l10n('Замиокулькас', 'Zamiokulkas', 'Zamioculcas') },
  { parent: 'houseplants', key: 'spathiphyllum', names: l10n('Спатифиллум', 'Spatifillum', 'Peace lily') },
  { parent: 'houseplants', key: 'calathea', names: l10n('Калатея', 'Kalateya', 'Calathea') },
  { parent: 'houseplants', key: 'philodendron', names: l10n('Филодендрон', 'Filodendron', 'Philodendron') },
  { parent: 'houseplants', key: 'succulents', names: l10n('Суккуленты', 'Sukkulentlar', 'Succulents') },
  { parent: 'pots', key: 'ceramic', names: l10n('Керамические', 'Keramik', 'Ceramic') },
  { parent: 'pots', key: 'plastic', names: l10n('Пластиковые', 'Plastik', 'Plastic') },
];

const COUNTRIES: { code: string; names: L10n }[] = [
  { code: 'NL', names: l10n('Голландия', 'Gollandiya', 'Netherlands') },
  { code: 'CN', names: l10n('Китай', 'Xitoy', 'China') },
  { code: 'UZ', names: l10n('Узбекистан', "O'zbekiston", 'Uzbekistan') },
  { code: 'TR', names: l10n('Турция', 'Turkiya', 'Turkey') },
];

const SELLERS: { email: string; phone: string; names: L10n; description: string }[] = [
  {
    email: SEED_SELLER_EMAIL,
    phone: '+998900000101',
    names: l10n('Green House Tashkent', 'Green House Tashkent', 'Green House Tashkent'),
    description: 'Тепличное хозяйство в Ташкенте: крупномеры и редкие сорта.',
  },
  {
    email: 'botanika@seed.egen.local',
    phone: '+998900000102',
    names: l10n('Ботаника', 'Botanika', 'Botanika'),
    description: 'Горшки, грунт и всё для ухода за растениями.',
  },
];

// ─── каталог ────────────────────────────────────────────────────────────────

type Variant = {
  heightCm?: number;
  potVolumeMl?: number;
  stemCount?: number;
  seedling?: boolean;
  /** Себестоимость, сумы. Розницу считает движок цены. */
  cost: number;
  stock: number;
  status?: ListingStatus;
  /** Цена по акции, сумы. */
  promo?: number;
  /** Сколько дней назад создан — < 14 даёт бейдж «Новинка». */
  ageDays?: number;
  seller?: 0 | 1;
};

type Item = {
  category: string;
  sub?: string;
  country?: string;
  names: L10n;
  description: string;
  freeDelivery?: boolean;
  photos: number;
  variants: Variant[];
};

const html = (...paragraphs: string[]) => paragraphs.map((p) => `<p>${p}</p>`).join('');

const ITEMS: Item[] = [
  {
    category: 'houseplants',
    sub: 'monstera',
    country: 'NL',
    names: l10n('Монстера деликатесная', 'Monstera deliciosa', 'Monstera deliciosa'),
    description: html(
      'Крупные резные листья и быстрый рост. Любит рассеянный свет и полив после подсыхания верхнего слоя грунта.',
      'Не переносит прямого солнца и сквозняков.',
    ),
    photos: 3,
    variants: [
      { heightCm: 40, potVolumeMl: 3000, cost: 180_000, stock: 12, ageDays: 3 },
      { heightCm: 70, potVolumeMl: 7000, cost: 380_000, stock: 4, promo: 399_000 },
      { heightCm: 120, potVolumeMl: 15000, cost: 900_000, stock: 1 },
      { seedling: true, potVolumeMl: 500, cost: 45_000, stock: 30, ageDays: 1 },
    ],
  },
  {
    category: 'houseplants',
    sub: 'monstera',
    country: 'NL',
    names: l10n('Монстера Тай Констелейшн', 'Monstera Thai Constellation', 'Monstera Thai Constellation'),
    description: html('Редкая вариегатная монстера с кремовыми крапинами. Растёт медленнее зелёной формы.'),
    photos: 2,
    variants: [
      { heightCm: 35, potVolumeMl: 2000, cost: 1_400_000, stock: 2 },
      { heightCm: 60, potVolumeMl: 5000, cost: 2_800_000, stock: 0 },
    ],
  },
  {
    category: 'houseplants',
    sub: 'ficus',
    country: 'NL',
    names: l10n('Фикус лировидный', 'Lirasimon fikus', 'Fiddle-leaf fig'),
    description: html('Скульптурные листья-скрипки. Нужен яркий свет; не любит переставлений.'),
    photos: 2,
    variants: [
      { heightCm: 60, potVolumeMl: 5000, cost: 320_000, stock: 6 },
      { heightCm: 150, potVolumeMl: 20000, cost: 1_200_000, stock: 2, promo: 1_250_000 },
    ],
  },
  {
    category: 'houseplants',
    sub: 'ficus',
    country: 'CN',
    names: l10n('Фикус Бенджамина', 'Benjamin fikusi', 'Weeping fig'),
    description: html('Классическое деревце с мелкими листьями. Хорошо формируется обрезкой.'),
    photos: 1,
    variants: [
      { heightCm: 50, potVolumeMl: 3000, cost: 150_000, stock: 15, ageDays: 40 },
      { heightCm: 90, potVolumeMl: 7000, cost: 290_000, stock: 7, ageDays: 40 },
    ],
  },
  {
    category: 'houseplants',
    sub: 'aglaonema',
    country: 'CN',
    names: l10n('Аглаонема Саншайн', 'Aglaonema Sunshine', 'Aglaonema Sunshine'),
    description: html('Яркие светло-зелёные листья. Неприхотлива, переносит полутень.'),
    photos: 2,
    variants: [
      { heightCm: 30, potVolumeMl: 1500, cost: 95_000, stock: 20, promo: 89_000 },
      { heightCm: 50, potVolumeMl: 3000, cost: 170_000, stock: 9 },
      { seedling: true, potVolumeMl: 500, cost: 35_000, stock: 0 },
    ],
  },
  {
    category: 'houseplants',
    sub: 'aglaonema',
    country: 'CN',
    names: l10n('Аглаонема Красная', 'Qizil aglaonema', 'Red Aglaonema'),
    description: html('Розово-красные листья с зелёной каймой. Любит тепло и влажность.'),
    photos: 1,
    variants: [{ heightCm: 35, potVolumeMl: 2000, cost: 140_000, stock: 3, ageDays: 2 }],
  },
  {
    category: 'houseplants',
    sub: 'sansevieria',
    country: 'UZ',
    names: l10n('Сансевиерия Лауренти', 'Sansevieriya Laurentii', 'Snake plant Laurentii'),
    description: html('«Щучий хвост» с жёлтой каймой. Переживёт редкий полив и тень — лучший выбор для новичков.'),
    freeDelivery: true,
    photos: 2,
    variants: [
      { heightCm: 40, potVolumeMl: 2000, stemCount: 5, cost: 85_000, stock: 25 },
      { heightCm: 70, potVolumeMl: 5000, stemCount: 8, cost: 190_000, stock: 8 },
    ],
  },
  {
    category: 'houseplants',
    sub: 'zamioculcas',
    country: 'NL',
    names: l10n('Замиокулькас', 'Zamiokulkas', 'ZZ plant'),
    description: html('«Долларовое дерево»: глянцевые листья, запасает воду в клубнях. Поливать редко.'),
    photos: 2,
    variants: [
      { heightCm: 45, potVolumeMl: 3000, stemCount: 6, cost: 130_000, stock: 11 },
      { heightCm: 80, potVolumeMl: 7000, stemCount: 12, cost: 310_000, stock: 1 },
    ],
  },
  {
    category: 'houseplants',
    sub: 'spathiphyllum',
    country: 'NL',
    names: l10n('Спатифиллум Свит Чико', 'Spatifillum Sweet Chico', 'Peace lily Sweet Chico'),
    description: html('Цветёт белыми «парусами» несколько раз в год. Сигнализирует о поливе, опуская листья.'),
    photos: 1,
    variants: [
      { heightCm: 40, potVolumeMl: 2000, cost: 90_000, stock: 18, promo: 85_000 },
      { heightCm: 60, potVolumeMl: 4000, cost: 160_000, stock: 5 },
    ],
  },
  {
    category: 'houseplants',
    sub: 'calathea',
    country: 'NL',
    names: l10n('Калатея Орбифолия', 'Kalateya Orbifoliya', 'Calathea Orbifolia'),
    description: html('Круглые полосатые листья складываются на ночь. Капризна: нужна высокая влажность.'),
    photos: 2,
    variants: [{ heightCm: 50, potVolumeMl: 3000, cost: 210_000, stock: 4, ageDays: 5 }],
  },
  {
    category: 'houseplants',
    sub: 'philodendron',
    country: 'NL',
    names: l10n('Филодендрон Биркин', 'Filodendron Birkin', 'Philodendron Birkin'),
    description: html('Тёмно-зелёные листья с белыми штрихами. Компактный, подходит для стола.'),
    photos: 2,
    variants: [
      { heightCm: 25, potVolumeMl: 1000, cost: 120_000, stock: 10 },
      { heightCm: 40, potVolumeMl: 2000, cost: 220_000, stock: 0 },
    ],
  },
  {
    category: 'houseplants',
    sub: 'philodendron',
    country: 'TR',
    names: l10n('Филодендрон Скандэнс', 'Filodendron Skandens', 'Heartleaf philodendron'),
    description: html('Ампельный, с листьями-сердечками. Быстро растёт и легко черенкуется.'),
    photos: 1,
    variants: [
      { potVolumeMl: 1500, cost: 60_000, stock: 22, ageDays: 70 },
      { seedling: true, potVolumeMl: 300, cost: 20_000, stock: 40, ageDays: 70 },
    ],
  },
  {
    category: 'houseplants',
    sub: 'succulents',
    country: 'UZ',
    names: l10n('Набор суккулентов', "Sukkulentlar to'plami", 'Succulent set'),
    description: html('Пять мини-суккулентов в горшочках 6 см. Отличный подарок.'),
    freeDelivery: true,
    photos: 1,
    variants: [{ stemCount: 5, potVolumeMl: 300, cost: 75_000, stock: 14 }],
  },
  {
    category: 'houseplants',
    names: l10n('Олива европейская', "Yevropa zaytuni", 'European olive'),
    description: html('Средиземноморское деревце для светлого подоконника. Подкатегория и страна не указаны — так тоже бывает.'),
    photos: 1,
    variants: [{ heightCm: 80, potVolumeMl: 10000, cost: 650_000, stock: 2, status: ListingStatus.DRAFT }],
  },
  {
    category: 'houseplants',
    sub: 'ficus',
    country: 'NL',
    names: l10n('Фикус Эластика Тинеке', 'Fikus Elastika Tineke', 'Rubber plant Tineke'),
    description: html('Снят с продажи: позиция в архиве и в выдаче не видна.'),
    photos: 1,
    variants: [{ heightCm: 60, potVolumeMl: 4000, cost: 240_000, stock: 3, status: ListingStatus.ARCHIVED }],
  },
  {
    category: 'pots',
    sub: 'ceramic',
    country: 'TR',
    names: l10n('Керамическое кашпо «Терракота»', '"Terrakota" keramik tuvak', 'Terracotta ceramic planter'),
    description: html('Ручная работа, глазурь внутри, дренажное отверстие.'),
    photos: 1,
    variants: [
      { potVolumeMl: 2000, cost: 70_000, stock: 16, seller: 1 },
      { potVolumeMl: 5000, cost: 130_000, stock: 6, seller: 1 },
    ],
  },
  {
    category: 'pots',
    sub: 'plastic',
    country: 'CN',
    names: l10n('Пластиковый горшок с поддоном', 'Taglikli plastik tuvak', 'Plastic pot with saucer'),
    description: html('Лёгкий, не бьётся. Подходит для пересадки крупномеров.'),
    freeDelivery: true,
    photos: 1,
    variants: [
      { potVolumeMl: 3000, cost: 18_000, stock: 50, seller: 1 },
      { potVolumeMl: 10000, cost: 40_000, stock: 20, seller: 1, promo: 42_000 },
    ],
  },
  {
    category: 'soil-fertilizers',
    country: 'NL',
    names: l10n('Грунт для ароидных', "Aroidlar uchun tuproq", 'Aroid potting mix'),
    description: html('Кора, перлит и торф — рыхлая смесь для монстер, филодендронов и антуриумов.'),
    photos: 1,
    variants: [
      { potVolumeMl: 5000, cost: 45_000, stock: 30, seller: 1 },
      { potVolumeMl: 20000, cost: 150_000, stock: 0, seller: 1 },
    ],
  },
  {
    category: 'soil-fertilizers',
    country: 'UZ',
    names: l10n('Удобрение для лиственных', "Bargli o'simliklar uchun o'g'it", 'Foliage plant fertilizer'),
    description: html('Жидкое комплексное удобрение, 500 мл. Подкармливать раз в две недели весной и летом.'),
    photos: 1,
    variants: [{ potVolumeMl: 500, cost: 38_000, stock: 24, seller: 1, ageDays: 4 }],
  },
  {
    category: 'supplies',
    country: 'CN',
    names: l10n('Опрыскиватель 1 л', 'Purkagich 1 l', 'Plant mister 1 L'),
    description: html('Мелкодисперсный распылитель для повышения влажности.'),
    photos: 1,
    variants: [{ potVolumeMl: 1000, cost: 25_000, stock: 35, seller: 1 }],
  },
  {
    category: 'supplies',
    country: 'CN',
    names: l10n('Секатор садовый', "Bog' sekatori", 'Pruning shears'),
    description: html('Острые лезвия из нержавеющей стали, фиксатор.'),
    photos: 1,
    variants: [{ cost: 55_000, stock: 1, seller: 1 }],
  },
];

// ─── сид ────────────────────────────────────────────────────────────────────

function assertLocalDatabase(): void {
  const url = process.env.DATABASE_URL ?? '';
  const host = (() => {
    try {
      return new URL(url).hostname;
    } catch {
      return '';
    }
  })();
  if (!['localhost', '127.0.0.1', 'postgres'].includes(host)) {
    throw new Error(`seed-dev: база не локальная (${host || 'нет DATABASE_URL'}) — отказ.`);
  }
}

const translations = (names: L10n) =>
  (Object.keys(names) as Locale[]).map((locale) => ({ locale, name: names[locale], auto: false }));

async function upsertTopCategory(code: string, position: number, names: L10n) {
  return prisma.category.upsert({
    where: { code },
    update: {},
    create: { code, position, status: ReviewStatus.APPROVED, translations: { create: translations(names) } },
  });
}

/** Подкатегория ищется по RU-имени внутри родителя — кода у неё нет. */
async function upsertSubcategory(parentId: string, position: number, names: L10n) {
  const existing = await prisma.category.findFirst({
    where: { parentId, translations: { some: { locale: Locale.RU, name: names.RU } } },
  });
  if (existing) return existing;
  return prisma.category.create({
    data: { parentId, position, status: ReviewStatus.APPROVED, translations: { create: translations(names) } },
  });
}

async function upsertCountry(code: string, names: L10n) {
  return prisma.country.upsert({ where: { code }, update: {}, create: { code, translations: { create: translations(names) } } });
}

async function createSeller(email: string, phone: string, names: L10n, description: string) {
  const owner = await prisma.user.upsert({
    where: { email },
    update: {},
    create: { email, phone, role: Role.SELLER, name: names.RU },
  });
  const seller = await prisma.seller.create({
    data: {
      ownerUserId: owner.id,
      members: { connect: { id: owner.id } },
      translations: {
        create: (Object.keys(names) as Locale[]).map((locale) => ({
          locale,
          name: names[locale],
          description: locale === Locale.RU ? description : null,
          auto: false,
        })),
      },
    },
  });
  return seller;
}

/**
 * Фото — ключи картинок, которые реально лежат в бакете (`catalog/<name>.webp`).
 * В БД пишется именно ключ, полный URL собирает `StorageService.getUrl` на чтении.
 */
async function loadPhotoPool(): Promise<string[]> {
  const s3 = new S3Client({
    endpoint: process.env.S3_ENDPOINT,
    region: process.env.S3_REGION ?? 'us-east-1',
    forcePathStyle: true,
    credentials: { accessKeyId: process.env.S3_ACCESS_KEY ?? '', secretAccessKey: process.env.S3_SECRET_KEY ?? '' },
  });
  try {
    const { Contents = [] } = await s3.send(
      new ListObjectsV2Command({ Bucket: process.env.S3_BUCKET, Prefix: 'catalog/' }),
    );
    return Contents.map((o) => o.Key!)
      .filter((key) => /^catalog\/[^/]+\.(webp|jpe?g|png)$/i.test(key))
      .sort();
  } catch (error) {
    console.warn('seed-dev: бакет недоступен, позиции будут без фото:', (error as Error).message);
    return [];
  } finally {
    s3.destroy();
  }
}

async function recalculatePrices(listingIds: string[]): Promise<void> {
  const [settings, markupTiers, priorities, promoItems] = await Promise.all([
    prisma.platformSettings.findUnique({ where: { id: 'default' } }),
    prisma.markupTier.findMany({ select: { minCost: true, markupBps: true }, orderBy: { minCost: 'asc' } }),
    prisma.pricePriority.findMany({ orderBy: { position: 'asc' } }),
    prisma.promotionItem.findMany({
      where: { listingId: { in: listingIds } },
      select: { listingId: true, promoPrice: true, promotion: { select: { id: true, startsAt: true, endsAt: true } } },
    }),
  ]);
  const config = {
    markupTiers: markupTiers.length > 0 ? markupTiers : [{ minCost: 0, markupBps: 0 }],
    roundingStep: settings?.priceRoundingStep ?? 100,
    order: priorities.length > 0 ? priorities.map((p) => p.source) : DEFAULT_PRICE_ORDER,
  };
  const promos = new Map<string, PromotionCandidate[]>();
  for (const item of promoItems) {
    const list = promos.get(item.listingId) ?? [];
    list.push({
      promotionId: item.promotion.id,
      promoPrice: item.promoPrice,
      startsAt: item.promotion.startsAt,
      endsAt: item.promotion.endsAt,
    });
    promos.set(item.listingId, list);
  }

  const now = new Date();
  const listings = await prisma.listing.findMany({
    where: { id: { in: listingIds } },
    select: { id: true, costPrice: true, customMarkupBps: true },
  });
  for (const l of listings) {
    const resolved = resolvePrice(l, config, promos.get(l.id) ?? [], now);
    await prisma.listing.update({
      where: { id: l.id },
      data: {
        price: resolved.price,
        priceSource: resolved.source,
        oldPrice: resolved.oldPrice,
        promotionId: resolved.promotionId,
        onPromo: resolved.promotionId !== null,
      },
    });
  }
}

async function bumpStorefrontCache(): Promise<void> {
  const url = process.env.REDIS_URL;
  if (!url) return;
  const redis = new Redis(url, { lazyConnect: true, maxRetriesPerRequest: 1 });
  try {
    await redis.connect();
    // Тот же ключ, что у CacheService.bump(): новая версия — старые ключи витрины мертвы.
    await redis.incr('sf:ver');
  } catch (error) {
    console.warn('seed-dev: кэш витрины не сброшен (Redis недоступен):', (error as Error).message);
  } finally {
    redis.disconnect();
  }
}

async function main() {
  assertLocalDatabase();

  if (await prisma.user.findUnique({ where: { email: SEED_SELLER_EMAIL } })) {
    console.log('seed-dev: демо-витрина уже заведена — пропускаю.');
    return;
  }

  const photos = await loadPhotoPool();
  if (photos.length === 0) console.warn('seed-dev: в базе нет фото — позиции будут без медиа.');

  const top = new Map<string, string>();
  for (const c of TOP_CATEGORIES) top.set(c.code, (await upsertTopCategory(c.code, c.position, c.names)).id);

  const subs = new Map<string, string>();
  for (const [position, s] of SUBCATEGORIES.entries()) {
    subs.set(s.key, (await upsertSubcategory(top.get(s.parent)!, position, s.names)).id);
  }

  const countries = new Map<string, string>();
  for (const c of COUNTRIES) countries.set(c.code, (await upsertCountry(c.code, c.names)).id);

  const sellers: { id: string }[] = [];
  for (const s of SELLERS) sellers.push(await createSeller(s.email, s.phone, s.names, s.description));

  const promotion = await prisma.promotion.create({
    data: {
      enabled: true,
      startsAt: new Date(Date.now() - DAY),
      endsAt: new Date(Date.now() + 30 * DAY),
      translations: {
        create: [
          { locale: Locale.RU, title: 'Зимняя распродажа', description: 'Скидки на зелень до конца месяца' },
          { locale: Locale.UZ, title: 'Qishki chegirmalar', description: null },
          { locale: Locale.EN, title: 'Winter sale', description: null },
        ],
      },
    },
  });

  const listingIds: string[] = [];
  let photoCursor = 0;

  for (const item of ITEMS) {
    const catalogItem = await prisma.catalogItem.create({
      data: {
        categoryId: top.get(item.category)!,
        subcategoryId: item.sub ? subs.get(item.sub) : null,
        countryId: item.country ? countries.get(item.country) : null,
        freeDelivery: item.freeDelivery ?? false,
        status: ReviewStatus.APPROVED,
        translations: {
          create: (Object.keys(item.names) as Locale[]).map((locale) => ({
            locale,
            name: item.names[locale],
            // Описание — только RU: UZ/EN нарочно пустые, клиент должен это переживать.
            description: locale === Locale.RU ? item.description : null,
            auto: false,
          })),
        },
        media: {
          create: Array.from({ length: Math.min(item.photos, photos.length) }, (_, sortOrder) => ({
            url: photos[photoCursor++ % photos.length],
            sortOrder,
          })),
        },
      },
    });

    for (const v of item.variants) {
      const variant = {
        seedling: v.seedling ?? false,
        potVolumeMl: v.potVolumeMl ?? null,
        stemCount: v.stemCount ?? null,
        heightCm: v.heightCm ?? null,
      };
      const [{ code }] = await prisma.$queryRaw<{ code: number }[]>`SELECT nextval('listings_code_seq')::int AS code`;
      const listing = await prisma.listing.create({
        data: {
          ...variant,
          code,
          slug: buildListingSlug(item.names.RU, variant, code),
          sellerId: sellers[v.seller ?? 0].id,
          catalogItemId: catalogItem.id,
          costPrice: sum(v.cost),
          price: sum(v.cost),
          priceSource: PriceSource.BASE_MARKUP,
          stock: v.stock,
          status: v.status ?? ListingStatus.ACTIVE,
          createdAt: new Date(Date.now() - (v.ageDays ?? 30) * DAY),
        },
      });
      if (v.promo !== undefined) {
        await prisma.promotionItem.create({
          data: { promotionId: promotion.id, listingId: listing.id, promoPrice: sum(v.promo) },
        });
      }
      listingIds.push(listing.id);
    }
  }

  await recalculatePrices(listingIds);
  await bumpStorefrontCache();

  console.log(
    `seed-dev: ${ITEMS.length} позиций каталога, ${listingIds.length} листингов, ${sellers.length} продавца, акция «Зимняя распродажа».`,
  );
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
