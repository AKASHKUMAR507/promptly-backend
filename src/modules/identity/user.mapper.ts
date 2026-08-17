import type { User } from './user.repository';

/**
 * The public projection of a user.
 *
 * `passwordHash`, `role` and `status` are absent. Two of those are secrets and
 * the third is an authorisation input — a client that could read its own role
 * would learn what roles exist, and a client that believed its own copy of it
 * would be trusting a value it can edit.
 */
export interface UserView {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  avatarUrl: string | null;
  emailVerified: boolean;
  phoneVerified: boolean;
  createdAt: string;
}

export function toUserView(user: User): UserView {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    phone: user.phone,
    avatarUrl: user.avatarUrl,
    emailVerified: user.emailVerifiedAt !== null,
    phoneVerified: user.phoneVerifiedAt !== null,
    createdAt: user.createdAt.toISOString(),
  };
}
