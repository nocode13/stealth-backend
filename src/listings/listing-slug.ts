import type { Prisma } from '@prisma/client';
import { isListingCode } from './listing-code';
import type { VariantFields } from './variant';

/**
 * Slug листинга — человекочитаемый URL карточки: app.egen.uz/l/<slug>.
 * Пример: «Монстера деликатесная», 60 см, артикул 10001 →
 * `monstera-delikatesnaya-60cm-10001`.
 *
 * Формат: транслит RU-названия, атрибуты варианта, артикул. Артикул в конце
 * делает slug уникальным без проверок коллизий. Slug генерируется один раз при
 * создании и сам не меняется при переименовании, чтобы выданные ссылки жили.
 * Руками его правит админка (SLUG_PATTERN).
 *
 * ⚠️ Тот же алгоритм на SQL — в миграции listing_slug (backfill). Правка здесь
 * старые slug не меняет, и это правильно.
 */

// Минимум один дефис: так slug не спутать ни с артикулом (только цифры), ни с
// cuid (буквы и цифры без дефисов), и `GET /mobile/listings/:id` различает их
// по форме параметра.
export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)+$/;
export const SLUG_MAX_LENGTH = 120;
const NAME_MAX_LENGTH = 60;

// Узбекская кириллица (ў қ ғ ҳ) встречается в названиях — её тоже разворачиваем.
// prettier-ignore
const TRANSLIT: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z',
  и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r',
  с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh',
  щ: 'shch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
  ў: 'o', қ: 'q', ғ: 'g', ҳ: 'h',
};

/** Свободный текст → `[a-z0-9-]`, без дефисов по краям и подряд. */
export function slugify(text: string): string {
  return [...text.toLowerCase()]
    .map((ch) => TRANSLIT[ch] ?? ch)
    .join('')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function variantSlugParts(v: VariantFields): string[] {
  return [
    v.seedling ? 'rostok' : null,
    // 500 мл → «0-5l», 3000 → «3l»
    v.potVolumeMl !== null
      ? `${String(v.potVolumeMl / 1000).replace('.', '-')}l`
      : null,
    v.stemCount !== null ? `${v.stemCount}st` : null,
    v.heightCm !== null ? `${v.heightCm}cm` : null,
  ].filter((p): p is string => p !== null);
}

export function buildListingSlug(
  nameRu: string,
  variant: VariantFields,
  code: number,
): string {
  // Пустое после транслита название (одни эмодзи) — заглушка: без неё slug
  // листинга без атрибутов выродился бы в голый артикул без дефиса.
  const name =
    slugify(nameRu).slice(0, NAME_MAX_LENGTH).replace(/-+$/, '') || 'item';
  return [name, ...variantSlugParts(variant), String(code)].join('-');
}

/**
 * Параметр карточки `/l/:param` → where. Артикул — только цифры, slug — с
 * дефисом (SLUG_PATTERN), всё остальное — cuid из старых ссылок.
 */
export function listingParamWhere(param: string): Prisma.ListingWhereInput {
  if (isListingCode(param)) return { code: Number(param) };
  if (param.includes('-')) return { slug: param };
  return { id: param };
}
