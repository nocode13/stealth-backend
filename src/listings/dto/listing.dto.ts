import {
  ApiProperty,
  ApiPropertyOptional,
  OmitType,
  PartialType,
} from '@nestjs/swagger';
import { ListingStatus } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { CursorPaginationDto } from '../../common/dto/pagination.dto';
import { SLUG_MAX_LENGTH, SLUG_PATTERN } from '../listing-slug';

/**
 * Порядок выдачи витрины. Параметр опционален: без него сортировка остаётся прежней
 * (`createdAt desc`) — этого требуют уже выпущенные сборки мобилки, страница продавца,
 * лента reels и админка.
 */
export enum ListingSort {
  NEWEST = 'newest',
  PRICE_ASC = 'price_asc',
  PRICE_DESC = 'price_desc',
  FREE_DELIVERY = 'free_delivery',
}

export class CreateListingDto {
  @ApiProperty({ description: 'ID позиции справочника' })
  @IsString()
  catalogItemId: string;

  // Код продавца для поиска в админке. Пустая строка из формы = null («кода нет»):
  // иначе unique([sellerId, sku]) не пустил бы вторую позицию без кода.
  @ApiPropertyOptional({
    nullable: true,
    description:
      'Код продавца (необязательный, уникален в пределах продавца); null — снять',
    example: 'R-60-RED',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() || null : value,
  )
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(64)
  sku?: string | null;

  // Человекочитаемый URL карточки. Не прислан (или пустая строка) — при создании
  // генерируется из названия, варианта и артикула, в PATCH поле не трогается.
  @ApiPropertyOptional({
    description:
      'Slug карточки: латиница, цифры и дефисы, минимум один дефис; пусто — сгенерировать',
    example: 'monstera-delikatesnaya-60cm-10001',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() || undefined : value,
  )
  @IsString()
  @MaxLength(SLUG_MAX_LENGTH)
  @Matches(SLUG_PATTERN, {
    message: 'slug: латиница, цифры и дефисы, минимум один дефис',
  })
  slug?: string;

  // Розницу (price) руками не задаёт никто — её считает PricingService поверх
  // себестоимости, поэтому в DTO её нет.
  @ApiProperty({
    description:
      'Себестоимость в тиинах (1 сум = 100 тиинов) — столько платформа должна продавцу',
    example: 2500000,
  })
  @IsInt()
  @Min(0)
  costPrice: number;

  @ApiProperty({ example: 100 })
  @IsInt()
  @Min(0)
  stock: number;

  @ApiPropertyOptional({ enum: ListingStatus, default: ListingStatus.DRAFT })
  @IsOptional()
  @IsEnum(ListingStatus)
  status?: ListingStatus;

  @ApiPropertyOptional({
    nullable: true,
    description:
      'Только для SUPER_ADMIN: своя наценка поверх себестоимости, bps (3500 = 35%); ' +
      'null — базовая ступенчатая наценка платформы',
    example: 3500,
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(0)
  @Max(100000)
  customMarkupBps?: number | null;

  // Атрибуты варианта (src/listings/variant.ts). Набор атрибутов уникален в
  // пределах продавца и позиции каталога — дубль даёт 409.
  @ApiPropertyOptional({ default: false, description: 'Росток' })
  @IsOptional()
  @IsBoolean()
  seedling?: boolean;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Объём горшка, мл (0,5 л = 500); null — не указан',
    example: 3000,
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(1)
  @Max(1000000)
  potVolumeMl?: number | null;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Количество стеблей; null — не указано',
    example: 5,
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(1)
  @Max(10000)
  stemCount?: number | null;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Высота, см; null — не указана',
    example: 60,
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(1)
  @Max(10000)
  heightCm?: number | null;

  // SELLER всегда создаёт листинг себе (поле игнорируется), SUPER_ADMIN не привязан
  // к продавцу и обязан указать его явно.
  @ApiPropertyOptional({
    description: 'Только для SUPER_ADMIN: продавец, которому создаётся листинг',
  })
  @IsOptional()
  @IsString()
  sellerId?: string;
}

// sellerId в PATCH намеренно нет: перенос листинга между продавцами ломает
// уникальность варианта и скоуп видимости.
export class UpdateListingDto extends PartialType(
  OmitType(CreateListingDto, ['sellerId'] as const),
) {}

export class FindListingsQueryDto extends CursorPaginationDto {
  @ApiPropertyOptional({
    description:
      'Поиск по названию позиции справочника или по артикулу («10001» / «#10001»); ' +
      'в админке — ещё и по коду продавца (sku, подстрока без учёта регистра)',
  })
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional({ description: 'Фильтр по категории товаров (id)' })
  @IsOptional()
  @IsString()
  categoryId?: string;

  // Мобилка открывает экран категории по code и шлёт его сразу, не дожидаясь
  // запроса за id категории.
  @ApiPropertyOptional({
    example: 'houseplants',
    description: 'Фильтр по категории товаров (code)',
  })
  @IsOptional()
  @IsString()
  categoryCode?: string;

  @ApiPropertyOptional({ description: 'Фильтр по подкатегории' })
  @IsOptional()
  @IsString()
  subcategoryId?: string;

  @ApiPropertyOptional({ description: 'Фильтр по стране' })
  @IsOptional()
  @IsString()
  countryId?: string;

  // Только для «моих листингов» (админка) — на витрине статус фиксирован (ACTIVE).
  @ApiPropertyOptional({ enum: ListingStatus })
  @IsOptional()
  @IsEnum(ListingStatus)
  status?: ListingStatus;

  // Витрина и SUPER_ADMIN фильтруют по рознице, SELLER — по себестоимости (розницу
  // он не видит).
  @ApiPropertyOptional({ description: 'В тиинах', example: 1000000 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  minPrice?: number;

  @ApiPropertyOptional({ description: 'В тиинах', example: 10000000 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  maxPrice?: number;

  // На витрине мобилки — фильтр листингов конкретного продавца (страница продавца).
  // В админке — только для SUPER_ADMIN (смотреть листинги любого продавца); SELLER
  // всегда скоупится своим sellerId, это поле там игнорируется.
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  sellerId?: string;

  @ApiPropertyOptional({
    enum: ListingSort,
    description:
      'Порядок выдачи. Без параметра — createdAt desc (поведение по умолчанию). ' +
      'free_delivery — сначала позиции из вайтлиста бесплатной доставки ' +
      '(catalogItem.freeDelivery), внутри групп — сначала дешёвые.',
  })
  @IsOptional()
  @IsEnum(ListingSort)
  sort?: ListingSort;

  // Фильтр «Только ростки». false/отсутствие — без фильтра (не «только не ростки»).
  @ApiPropertyOptional({ description: 'true — только ростки' })
  @IsOptional()
  @Transform(({ value }) => value === 'true' || value === true)
  @IsBoolean()
  seedling?: boolean;

  // Секция «Новинки недели» в мобилке. Опционален: без него выдача прежняя — уже
  // выпущенные сборки его не шлют. Число дней, а не дата: ключ кэша витрины стабилен.
  @ApiPropertyOptional({
    description:
      'Только листинги, созданные за последние N дней (скользящее окно от текущего момента)',
    example: 7,
    minimum: 1,
    maximum: 90,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(90)
  createdWithinDays?: number;
}
