import { OAuth2Client } from 'google-auth-library';
import { env, features } from '@config/env';
import { GatewayUnavailableError, UnauthorizedError } from '@platform/errors/app-error';

export interface GoogleProfile {
  sub: string;
  email: string;
  name: string;
  picture: string | undefined;
}

/**
 * Constructed lazily.
 *
 * `GOOGLE_CLIENT_ID` is optional: a deployment that has not yet obtained one
 * still boots and still sells prompts through email/password signup. What it
 * must not do is pretend Google sign-in works — so the absence surfaces as an
 * explicit 503 on this one endpoint rather than as a boot failure for the whole
 * service or, worse, a verification that silently accepts anything.
 */
let client: OAuth2Client | null = null;

function oauthClient(): OAuth2Client {
  if (!features.googleSignIn) {
    throw new GatewayUnavailableError('google_sign_in_not_configured');
  }
  client ??= new OAuth2Client(env.GOOGLE_CLIENT_ID);
  return client;
}

/**
 * Verifies a Google ID token: signature against Google's JWKS, plus `aud`,
 * `iss` and expiry, all checked by the library.
 *
 * An unverified email is rejected. Accepting one would let anyone who can
 * create a Google account claiming someone else's address take over that
 * person's Promptly account through the linking path below.
 */
export async function verifyGoogleIdToken(idToken: string): Promise<GoogleProfile> {
  const ticket = await oauthClient()
    .verifyIdToken({ idToken, audience: env.GOOGLE_CLIENT_ID ?? '' })
    .catch(() => {
      throw new UnauthorizedError('invalid_google_token');
    });

  const payload = ticket.getPayload();
  if (payload?.sub === undefined) throw new UnauthorizedError('invalid_google_token');
  if (payload.email === undefined) throw new UnauthorizedError('google_email_missing');
  if (payload.email_verified !== true) throw new UnauthorizedError('google_email_unverified');

  return {
    sub: payload.sub,
    email: payload.email.toLowerCase(),
    name: payload.name ?? payload.email,
    picture: payload.picture,
  };
}
