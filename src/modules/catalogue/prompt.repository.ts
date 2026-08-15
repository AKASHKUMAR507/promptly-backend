import { Prisma } from '@prisma/client';
import { OUTPUT_TO_DB, type Listing } from '@domain/catalogue';
import { prisma } from '@platform/db/prisma';
import type { ListPromptsQuery } from './catalogue.schemas';
import { LISTING_SELECT, toListing, type PromptListingRow } from './listing.mapper';

export interface PageMeta {
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
  hasNext: boolean;
}

export interface Page<T> {
  items: T[];
  page: PageMeta;
}

/**
 * The tsvector expression.
 *
 * It must match the expression index in the constraints migration EXACTLY, or
 * the planner will not use the index and every search becomes a sequential scan
 * over the whole catalogue. Kept here, once, for that reason.
 */
const SEARCH_VECTOR_SQL = Prisma.sql`(
     setweight(to_tsvector('english', coalesce(p.title, '')),        'A')
  || setweight(to_tsvector('english', coalesce(p.model, '')),        'B')
  || setweight(to_tsvector('english', coalesce(p.preview_text, '')), 'C')
  || setweight(to_tsvector('english', coalesce(p.prompt_text, '')),  'D')
)`;

function buildWhere(params: ListPromptsQuery): Prisma.PromptWhereInput {
  return {
    status: 'PUBLISHED',
    ...(params.category !== undefined && { category: { name: params.category } }),
    ...(params.outputType !== undefined && { outputType: OUTPUT_TO_DB[params.outputType] }),
    ...(params.model !== undefined && { model: params.model }),
    ...(params.creator !== undefined && { creator: { name: params.creator } }),
    ...((params.minPrice !== undefined || params.maxPrice !== undefined) && {
      priceMinor: {
        ...(params.minPrice !== undefined && { gte: params.minPrice }),
        ...(params.maxPrice !== undefined && { lte: params.maxPrice }),
      },
    }),
  };
}

/**
 * Ordering always ends in `id`.
 *
 * Without a total order, two rows sharing a `publishedAt` or a price can swap
 * places between page 1 and page 2, so a paginating client silently sees one
 * twice and never sees the other (SRS FR-1.15).
 */
const ORDER_BY: Record<
  Exclude<ListPromptsQuery['sort'], 'relevance'>,
  Prisma.PromptOrderByWithRelationInput[]
> = {
  newest: [{ publishedAt: 'desc' }, { id: 'asc' }],
  price_asc: [{ priceMinor: 'asc' }, { id: 'asc' }],
  price_desc: [{ priceMinor: 'desc' }, { id: 'asc' }],
};

function pageMeta(params: ListPromptsQuery, totalItems: number): PageMeta {
  const totalPages = Math.ceil(totalItems / params.pageSize);
  return {
    page: params.page,
    pageSize: params.pageSize,
    totalItems,
    totalPages,
    hasNext: params.page < totalPages,
  };
}

export async function findMany(params: ListPromptsQuery): Promise<Page<Listing>> {
  const skip = (params.page - 1) * params.pageSize;

  if (params.query !== undefined) {
    return searchMany(params, skip);
  }

  const where = buildWhere(params);
  const sort = params.sort === 'relevance' ? 'newest' : params.sort;

  // Page and count run in one transaction so both observe the same snapshot; a
  // publish landing between the two queries would otherwise report a total the
  // page does not agree with.
  const [rows, totalItems] = await prisma.$transaction([
    prisma.prompt.findMany({
      where,
      select: LISTING_SELECT,
      orderBy: ORDER_BY[sort],
      skip,
      take: params.pageSize,
    }),
    prisma.prompt.count({ where }),
  ]);

  return { items: rows.map((row) => toListing(row as PromptListingRow)), page: pageMeta(params, totalItems) };
}

/**
 * Full-text search.
 *
 * Raw SQL because Prisma cannot express `ts_rank` over an expression index.
 * `websearch_to_tsquery` rather than `plainto_tsquery` so a buyer can type
 * `"golden hour" -portrait` and get what they expect, without this endpoint
 * having to parse query syntax itself.
 *
 * The ids come back ranked; the listings are then hydrated through
 * LISTING_SELECT, so the search path cannot become a second way for
 * `promptText` to reach a response — and no snippet, highlight or match offset
 * is ever produced (SRS FR-1.12).
 */
async function searchMany(params: ListPromptsQuery, skip: number): Promise<Page<Listing>> {
  const tsquery = Prisma.sql`websearch_to_tsquery('english', ${params.query})`;

  const filters: Prisma.Sql[] = [Prisma.sql`p.status = 'PUBLISHED'`, Prisma.sql`${SEARCH_VECTOR_SQL} @@ ${tsquery}`];

  if (params.category !== undefined) {
    filters.push(Prisma.sql`c.name = ${params.category}`);
  }
  if (params.outputType !== undefined) {
    filters.push(Prisma.sql`p.output_type = ${OUTPUT_TO_DB[params.outputType]}::"OutputType"`);
  }
  if (params.model !== undefined) {
    filters.push(Prisma.sql`p.model = ${params.model}`);
  }
  if (params.creator !== undefined) {
    filters.push(Prisma.sql`cr.name = ${params.creator}`);
  }
  if (params.minPrice !== undefined) {
    filters.push(Prisma.sql`p.price_minor >= ${params.minPrice}`);
  }
  if (params.maxPrice !== undefined) {
    filters.push(Prisma.sql`p.price_minor <= ${params.maxPrice}`);
  }

  const where = Prisma.join(filters, ' AND ');

  const order =
    params.sort === 'price_asc'
      ? Prisma.sql`p.price_minor ASC, p.id ASC`
      : params.sort === 'price_desc'
        ? Prisma.sql`p.price_minor DESC, p.id ASC`
        : params.sort === 'newest'
          ? Prisma.sql`p.published_at DESC, p.id ASC`
          : Prisma.sql`ts_rank(${SEARCH_VECTOR_SQL}, ${tsquery}) DESC, p.published_at DESC, p.id ASC`;

  const [ranked, counted] = await Promise.all([
    prisma.$queryRaw<{ id: string }[]>`
      SELECT p.id
      FROM prompts p
      JOIN categories c ON c.id = p.category_id
      JOIN creators   cr ON cr.id = p.creator_id
      WHERE ${where}
      ORDER BY ${order}
      LIMIT ${params.pageSize} OFFSET ${skip}
    `,
    prisma.$queryRaw<{ count: bigint }[]>`
      SELECT count(*)::bigint AS count
      FROM prompts p
      JOIN categories c ON c.id = p.category_id
      JOIN creators   cr ON cr.id = p.creator_id
      WHERE ${where}
    `,
  ]);

  const totalItems = Number(counted[0]?.count ?? 0n);
  if (ranked.length === 0) return { items: [], page: pageMeta(params, totalItems) };

  const ids = ranked.map((row) => row.id);
  const rows = await prisma.prompt.findMany({ where: { id: { in: ids } }, select: LISTING_SELECT });

  // Restore the rank order the database produced; `IN` does not preserve it.
  const byId = new Map(rows.map((row) => [row.id, toListing(row as PromptListingRow)]));
  const items = ids.flatMap((id) => {
    const listing = byId.get(id);
    return listing === undefined ? [] : [listing];
  });

  return { items, page: pageMeta(params, totalItems) };
}

export async function findById(id: string): Promise<Listing | null> {
  const row = await prisma.prompt.findFirst({
    where: { id, status: 'PUBLISHED' },
    select: LISTING_SELECT,
  });
  return row === null ? null : toListing(row as PromptListingRow);
}

export async function findRelated(id: string, categoryName: string, limit = 6): Promise<Listing[]> {
  const rows = await prisma.prompt.findMany({
    where: { status: 'PUBLISHED', id: { not: id }, category: { name: categoryName } },
    select: LISTING_SELECT,
    orderBy: [{ publishedAt: 'desc' }, { id: 'asc' }],
    take: limit,
  });
  return rows.map((row) => toListing(row as PromptListingRow));
}

export async function listCategories(): Promise<{ name: string; slug: string; count: number }[]> {
  const rows = await prisma.category.findMany({
    orderBy: { sortOrder: 'asc' },
    select: {
      name: true,
      slug: true,
      _count: { select: { prompts: { where: { status: 'PUBLISHED' } } } },
    },
  });
  return rows.map((row) => ({ name: row.name, slug: row.slug, count: row._count.prompts }));
}

export async function listCreators(): Promise<{ name: string; slug: string; count: number }[]> {
  const rows = await prisma.creator.findMany({
    orderBy: { name: 'asc' },
    select: {
      name: true,
      slug: true,
      _count: { select: { prompts: { where: { status: 'PUBLISHED' } } } },
    },
  });
  return rows.map((row) => ({ name: row.name, slug: row.slug, count: row._count.prompts }));
}
