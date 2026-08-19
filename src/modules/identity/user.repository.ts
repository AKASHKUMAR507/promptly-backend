import type { AuthProvider, User } from '@prisma/client';
import { prisma } from '@platform/db/prisma';
import type { Tx } from '@platform/db/transaction';

export type { User };

/** Email is stored lower-cased; every lookup normalises so case cannot fork an account. */
export function normaliseEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function byId(id: string, tx: Tx | typeof prisma = prisma): Promise<User | null> {
  return tx.user.findUnique({ where: { id } });
}

export function byIdOrThrow(id: string): Promise<User> {
  return prisma.user.findUniqueOrThrow({ where: { id } });
}

export function byEmail(email: string): Promise<User | null> {
  return prisma.user.findUnique({ where: { email: normaliseEmail(email) } });
}

export function byPhone(phone: string): Promise<User | null> {
  return prisma.user.findUnique({ where: { phone } });
}

/**
 * The login lookup. `identifier` is whichever of email or phone the buyer typed;
 * the endpoint does not ask them to declare which, and must not behave
 * differently depending on the answer.
 */
export function byIdentifier(identifier: string): Promise<User | null> {
  const value = identifier.trim();
  return value.includes('@') ? byEmail(value) : byPhone(value);
}

export interface CreateUserInput {
  name: string;
  email?: string;
  phone?: string;
  passwordHash?: string;
  avatarUrl?: string;
  emailVerifiedAt?: Date;
  provider: AuthProvider;
  providerAccountId: string;
}

/**
 * Creates the user and their first proof of identity together.
 *
 * A User without an AuthIdentity is an account nobody can ever sign in to, so
 * the two are one write.
 */
export function create(input: CreateUserInput): Promise<User> {
  return prisma.user.create({
    data: {
      name: input.name,
      ...(input.email === undefined ? {} : { email: normaliseEmail(input.email) }),
      ...(input.phone === undefined ? {} : { phone: input.phone }),
      ...(input.passwordHash === undefined ? {} : { passwordHash: input.passwordHash }),
      ...(input.avatarUrl === undefined ? {} : { avatarUrl: input.avatarUrl }),
      ...(input.emailVerifiedAt === undefined ? {} : { emailVerifiedAt: input.emailVerifiedAt }),
      identities: {
        create: { provider: input.provider, providerAccountId: input.providerAccountId },
      },
    },
  });
}

export function setPasswordHash(userId: string, passwordHash: string): Promise<User> {
  return prisma.user.update({ where: { id: userId }, data: { passwordHash } });
}

export function markPhoneVerified(userId: string): Promise<User> {
  return prisma.user.update({ where: { id: userId }, data: { phoneVerifiedAt: new Date() } });
}

/* ── Google identity linking ─────────────────────────────────────────────── */

export function userByGoogleSub(tx: Tx, sub: string): Promise<User | null> {
  return tx.authIdentity
    .findUnique({
      where: { provider_providerAccountId: { provider: 'GOOGLE', providerAccountId: sub } },
      include: { user: true },
    })
    .then((identity) => identity?.user ?? null);
}

export function linkGoogleIdentity(tx: Tx, userId: string, sub: string): Promise<unknown> {
  return tx.authIdentity.create({
    data: { userId, provider: 'GOOGLE', providerAccountId: sub },
  });
}
