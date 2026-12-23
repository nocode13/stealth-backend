import { ListingStatus, Locale, Prisma, SellerStatus } from '@prisma/client';
import { pickTranslation } from '../i18n/pick';
import { CategoryRef, toCategoryRef } from '../categories/category.response';
import {
  ListingPromotionResponse,
  toListingPromotionResponse,
} from '../promotions/promotion.response';
import { MediaResponse, readyMedia, resolveMedia } from './listing-media';
import { VariantFields, pickVariant } from './variant';

/**
 * Контракт листинга для мобилки — ЕДИНСТВЕННОЕ место, где он собирается. Им
 * пользуются витрина (ListingsService), избранное (FavoritesService) и корзина
 * (CartService): новое поле листинга добавляется здесь один раз, а не в трёх копиях
 * include и мапперов.
 *
 * Ответ плоский: каталог, вариант и цена лежат на одном уровне, мобилка не знает,
 * что под листингом есть позиция каталога. `media` — итоговая галерея (см.
 * resolveMedia): свои фото варианта, иначе фото каталога.
 *
 * ⚠️ Поля перечислены явно, без спреда Prisma-строки: в ней лежат costPrice и
 * customMarkupBps, себестоимость покупателю не уходит никогда.
 *
 * URL медиа здесь — ещё ключи S3: мапперы зовутся ВНУТРИ cache.wrap, а полный URL
 * навешивает withMediaUrls уже на выходе (как в CatalogService).
 */
export const mobileListingInclude = {
  catalogItem: {
    include: {
      translations: true,
      category: { include: { translations: true } },
      subcategory: { include: { translations: true } },
      country: { include: { translations: true } },
      media: readyMedia,
    },
  },
  media: readyMedia,
  seller: {
    select: { id: true, translations: true, bannerUrl: true, status: true },
  },
  promotion: { include: { translations: true } },
} satisfies Prisma.ListingInclude;

export type MobileListingRow = Prisma.ListingGetPayload<{
  include: typeof mobileListingInclude;
}>;

/** Карточка в списках: витрина, новинки, продавец, reels, избранное. */
export interface ListingCardResponse extends VariantFields {
  id: string;
  /** Артикул: показывается как «#10001», идёт в короткую ссылку app.egen.uz/l/<code>. */
  code: number;
  /** Человекочитаемый URL карточки: app.egen.uz/l/<slug> — каноничная ссылка. */
  slug: string;
  /**
   * Позиция каталога, общая для всех вариантов: группа вариантов в JSON-LD карточки веба
   * (`ProductGroup`) и `item_group_id` в фиде товаров (`app.egen.uz/feed.xml`).
   */
  catalogItemId: string;
  name: string;
  /** HTML (tiptap, санитизирован на входе). Нужен и в списке — его показывает лента reels. */
  description: string | null;
  unit: string;
  /** Розница — с акцией, если она есть. */
  price: number;
  /** Розница без акции (зачёркнутая «было»); null — не на акции. */
  oldPrice: number | null;
  stock: number;
  /** ACTIVE и есть остаток. Витрина отдаёт только такие; избранному — нет. */
  available: boolean;
  freeDelivery: boolean;
  /** Категория товаров: code — ключ, по которому фронт различает категории. */
  category: CategoryRef;
  /** Подкатегория (у растений — род); бейдж карточки. */
  subcategory: { id: string; name: string } | null;
  country: { code: string; name: string } | null;
  media: MediaResponse[];
  createdAt: Date;
}

/** Вариант той же позиции у того же продавца — чипы на карточке товара. */
export interface ListingVariantResponse extends VariantFields {
  id: string;
  code: number;
  slug: string;
  price: number;
  oldPrice: number | null;
}

/** GET /mobile/listings/:id. */
export interface ListingDetailResponse extends ListingCardResponse {
  promotion: ListingPromotionResponse | null;
  /**
   * Всё, что нужно превью продавца на карточке, — чтобы клиент не ходил за ним вторым
   * запросом. bannerUrl: null — баннера нет или продавец скрыт (не ACTIVE).
   */
  seller: { id: string; name: string; bannerUrl: string | null };
  /** Все доступные варианты, включая текущий, в порядке VARIANT_ORDER_BY. */
  variants: ListingVariantResponse[];
}

/**
 * Листинг внутри корзины: акция и id продавца (чекаут предупреждает, что заказ
 * разделится по продавцам). Имя продавца корзине не нужно.
 */
export interface CartListingResponse extends ListingCardResponse {
  sellerId: string;
  promotion: ListingPromotionResponse | null;
}

/** select для соседних вариантов (findOnePublic). */
export const listingVariantSelect = {
  id: true,
  code: true,
  slug: true,
  price: true,
  oldPrice: true,
  promotionId: true,
  seedling: true,
  potVolumeMl: true,
  stemCount: true,
  heightCm: true,
} satisfies Prisma.ListingSelect;

export const toListingVariant = (
  l: Prisma.ListingGetPayload<{ select: typeof listingVariantSelect }>,
): ListingVariantResponse => ({
  id: l.id,
  code: l.code,
  slug: l.slug,
  ...pickVariant(l),
  price: l.price,
  // Инвариант PricingService: oldPrice есть ровно тогда, когда есть акция.
  oldPrice: l.promotionId ? l.oldPrice : null,
});

export function toListingCard(
  l: MobileListingRow,
  locale: Locale,
): ListingCardResponse {
  const item = l.catalogItem;
  const t = pickTranslation(item.translations, locale);
  return {
    id: l.id,
    code: l.code,
    slug: l.slug,
    catalogItemId: l.catalogItemId,
    name: t.name,
    description: t.description,
    unit: t.unit,
    ...pickVariant(l),
    price: l.price,
    oldPrice: l.promotion ? l.oldPrice : null,
    stock: l.stock,
    available: l.status === ListingStatus.ACTIVE && l.stock > 0,
    freeDelivery: item.freeDelivery,
    category: toCategoryRef(item.category, locale),
    subcategory: item.subcategory
      ? {
          id: item.subcategory.id,
          name: pickTranslation(item.subcategory.translations, locale).name,
        }
      : null,
    country: item.country
      ? {
          code: item.country.code,
          name: pickTranslation(item.country.translations, locale).name,
        }
      : null,
    media: resolveMedia(l),
    createdAt: l.createdAt,
  };
}

export function toListingDetail(
  l: MobileListingRow,
  variants: ListingVariantResponse[],
  locale: Locale,
): ListingDetailResponse {
  return {
    ...toListingCard(l, locale),
    promotion: l.promotion
      ? toListingPromotionResponse(l.promotion, locale)
      : null,
    seller: {
      id: l.seller.id,
      name: pickTranslation(l.seller.translations, locale).name,
      bannerUrl:
        l.seller.status === SellerStatus.ACTIVE ? l.seller.bannerUrl : null,
    },
    variants,
  };
}

/**
 * API v1 (сборки до дерева категорий): там `category` — род, `{ id, name } | null`.
 * Миграция category_tree унесла род в `subcategory`, а в `category` положила категорию
 * товаров — v1 получает род на прежнем месте. Зовётся в контроллерах mobile/ на выходе
 * сервиса: внутри cache.wrap лежит только v2-форма.
 */
export const toLegacyListing = <T extends ListingCardResponse>(l: T) => ({
  ...l,
  category: l.subcategory,
});

export const toCartListing = (
  l: MobileListingRow,
  locale: Locale,
): CartListingResponse => ({
  ...toListingCard(l, locale),
  sellerId: l.sellerId,
  promotion: l.promotion
    ? toListingPromotionResponse(l.promotion, locale)
    : null,
});
