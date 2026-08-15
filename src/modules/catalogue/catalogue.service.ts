import type { Listing } from '@domain/catalogue';
import { NotFoundError } from '@platform/errors/app-error';
import { prisma } from '@platform/db/prisma';
import type { ListPromptsQuery } from './catalogue.schemas';
import * as promptRepository from './prompt.repository';
import type { Page } from './prompt.repository';

export interface PromptDetail extends Listing {
  /** A UI hint only. It releases nothing — the gate is GET /prompts/:id/full. */
  owned: boolean;
  related: Listing[];
}

export function listPrompts(query: ListPromptsQuery): Promise<Page<Listing>> {
  return promptRepository.findMany(query);
}

export async function getPrompt(id: string, viewerId?: string): Promise<PromptDetail> {
  const listing = await promptRepository.findById(id);

  // Unknown and unpublished are deliberately indistinguishable: an unpublished
  // id that answered differently would confirm the row exists (SRS FR-2.2).
  if (listing === null) throw new NotFoundError('prompt_not_found');

  const [owned, related] = await Promise.all([
    viewerId === undefined ? Promise.resolve(false) : hasEntitlement(viewerId, id),
    promptRepository.findRelated(id, listing.category),
  ]);

  return { ...listing, owned, related };
}

async function hasEntitlement(userId: string, promptId: string): Promise<boolean> {
  const row = await prisma.entitlement.findUnique({
    where: { userId_promptId: { userId, promptId } },
    select: { id: true },
  });
  return row !== null;
}

export function listCategories(): Promise<{ name: string; slug: string; count: number }[]> {
  return promptRepository.listCategories();
}

export function listCreators(): Promise<{ name: string; slug: string; count: number }[]> {
  return promptRepository.listCreators();
}
