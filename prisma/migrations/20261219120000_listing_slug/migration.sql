-- Slug листинга: человекочитаемый URL карточки (app.egen.uz/l/<slug>).
-- Формат и алгоритм — src/listings/listing-slug.ts (buildListingSlug); здесь он же
-- на SQL, только для backfill существующих листингов. Новые slug пишет сервис.

ALTER TABLE "listings" ADD COLUMN "slug" TEXT;

-- Временная функция транслита, удаляется в конце миграции.
CREATE FUNCTION "tmp_slugify"(input TEXT) RETURNS TEXT AS $$
  SELECT trim(both '-' from regexp_replace(
    translate(
      replace(replace(replace(replace(replace(replace(replace(replace(replace(
        -- lower() при локали C кириллицу не понижает — заглавные явно.
        lower(translate(input,
          'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯЎҚҒҲ',
          'абвгдеёжзийклмнопрстуфхцчшщъыьэюяўқғҳ')),
        'щ', 'shch'), 'ж', 'zh'), 'х', 'kh'), 'ц', 'ts'), 'ч', 'ch'),
        'ш', 'sh'), 'ю', 'yu'), 'я', 'ya'), 'ё', 'e'),
      'абвгдезийклмнопрстуфыэўқғҳъь',
      'abvgdeziyklmnoprstufyeoqgh'
    ),
    '[^a-z0-9]+', '-', 'g'
  ));
$$ LANGUAGE SQL IMMUTABLE;

UPDATE "listings" l
SET "slug" = concat_ws('-',
  coalesce(nullif(trim(trailing '-' from left("tmp_slugify"(t."name"), 60)), ''), 'item'),
  CASE WHEN l."seedling" THEN 'rostok' END,
  CASE WHEN l."potVolumeMl" IS NOT NULL THEN
    replace(rtrim(rtrim(to_char(l."potVolumeMl" / 1000.0, 'FM9999990.999'), '0'), '.'), '.', '-') || 'l'
  END,
  CASE WHEN l."stemCount" IS NOT NULL THEN l."stemCount" || 'st' END,
  CASE WHEN l."heightCm" IS NOT NULL THEN l."heightCm" || 'cm' END,
  l."code"::TEXT
)
FROM "catalog_item_translations" t
WHERE t."catalogItemId" = l."catalogItemId" AND t."locale" = 'RU';

-- Страховка: перевод RU есть всегда (инвариант переводов), но slug NOT NULL.
UPDATE "listings" SET "slug" = 'item-' || "code" WHERE "slug" IS NULL;

DROP FUNCTION "tmp_slugify"(TEXT);

ALTER TABLE "listings" ALTER COLUMN "slug" SET NOT NULL;

CREATE UNIQUE INDEX "listings_slug_key" ON "listings"("slug");
