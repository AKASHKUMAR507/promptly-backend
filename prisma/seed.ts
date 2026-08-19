import { PrismaClient, type AccessType, type Aspect, type OutputType } from '@prisma/client';
import { toPreviewText } from '../src/modules/catalogue/preview';
import { PROMPT_CATALOGUE, type CatalogueRow } from './catalogue-fixture';

/**
 * Seeds the catalogue from the frontend's own fixture table.
 *
 * Using `payments-web/src/test/msw/prompt-catalogue.ts` verbatim means the
 * gallery looks identical the moment MSW is switched off — the same twenty
 * listings, the same prices in paise, the same ten categories the frontend's
 * `CATEGORIES` constant enumerates and its Zod schema will accept.
 */
const prisma = new PrismaClient();

/** Exactly the frontend's CATEGORIES, in its order. A name outside this set
 *  fails the client's `z.enum(CATEGORIES)` parse and blanks the gallery. */
const CATEGORIES = [
  'Nature',
  'Professional',
  'House',
  'Person',
  'Animal',
  'Abstract',
  'Food',
  'Architecture',
  'Product',
  'Fantasy',
] as const;

const ASPECT_TO_ENUM: Record<CatalogueRow['aspect'], Aspect> = {
  '3/4': 'R3_4',
  '1/1': 'R1_1',
  '4/3': 'R4_3',
  '2/3': 'R2_3',
  '16/9': 'R16_9',
  '9/16': 'R9_16',
};

const ACCESS_TO_ENUM: Record<CatalogueRow['access'], AccessType> = {
  free: 'FREE',
  paid: 'PAID',
};

const OUTPUT_TO_ENUM: Record<CatalogueRow['outputType'], OutputType> = {
  image: 'IMAGE',
  video: 'VIDEO',
  gif: 'GIF',
};

function slugify(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

async function main(): Promise<void> {
  for (const [index, name] of CATEGORIES.entries()) {
    await prisma.category.upsert({
      where: { name },
      create: { name, slug: slugify(name), sortOrder: index },
      update: { sortOrder: index },
    });
  }

  const creatorNames = [...new Set(PROMPT_CATALOGUE.map((row) => row.creator))];
  for (const name of creatorNames) {
    await prisma.creator.upsert({
      where: { name },
      create: { name, slug: slugify(name) },
      update: {},
    });
  }

  for (const row of PROMPT_CATALOGUE) {
    const category = await prisma.category.findUniqueOrThrow({ where: { name: row.category } });
    const creator = await prisma.creator.findUniqueOrThrow({ where: { name: row.creator } });

    const access = ACCESS_TO_ENUM[row.access];

    const data = {
      title: row.title,
      categoryId: category.id,
      creatorId: creator.id,
      access,
      // Already paise in the fixture. No conversion — this is the one number in
      // the system where a stray multiplication is somebody's money.
      //
      // A free prompt is stored at zero. The fixture's figure is what the prompt
      // would cost if it were sold, kept there so that flipping `access` back to
      // `paid` restores the price with it; `prompts_access_price` rejects any
      // other pairing, so this is the only value the row can take.
      priceMinor: access === 'FREE' ? 0 : row.priceMinor,
      currency: 'INR' as const,
      outputType: OUTPUT_TO_ENUM[row.outputType],
      aspect: ASPECT_TO_ENUM[row.aspect],
      model: row.model,
      tokens: row.tokens,
      promptText: row.promptText,
      previewText: toPreviewText(row.promptText),
      status: 'PUBLISHED' as const,
      publishedAt: new Date(),
    };

    await prisma.prompt.upsert({
      where: { slug: slugify(row.title) },
      create: { slug: slugify(row.title), ...data },
      update: data,
    });
  }

  const [categories, creators, prompts, free] = await Promise.all([
    prisma.category.count(),
    prisma.creator.count(),
    prisma.prompt.count({ where: { status: 'PUBLISHED' } }),
    prisma.prompt.count({ where: { status: 'PUBLISHED', access: 'FREE' } }),
  ]);
  console.log(
    `seeded ${categories} categories, ${creators} creators, ${prompts} published prompts ` +
      `(${free} free, ${prompts - free} paid)`,
  );
}

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => void prisma.$disconnect());
