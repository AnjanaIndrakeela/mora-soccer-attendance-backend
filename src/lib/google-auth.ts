import { OAuth2Client } from "google-auth-library";
import { env } from "../config/env.js";
import { HttpError, unauthorized } from "./http-error.js";

export interface GoogleIdentity {
  googleId: string;
  email: string;
  emailVerified: boolean;
}

const client = new OAuth2Client();

/**
 * Verifies a Google Identity Services ID token (the `credential` the sign-in button returns):
 * signature, expiry, issuer and that it was issued for this app's client ID.
 */
export async function verifyGoogleCredential(credential: string): Promise<GoogleIdentity> {
  if (!env.googleClientId) throw new HttpError(503, "Google sign-in isn't set up on this server");
  let payload;
  try {
    const ticket = await client.verifyIdToken({ idToken: credential, audience: env.googleClientId });
    payload = ticket.getPayload();
  } catch {
    throw unauthorized("Google sign-in failed. Please try again.");
  }
  if (!payload?.sub || !payload.email) throw unauthorized("Google didn't share an email address for this account");
  return { googleId: payload.sub, email: payload.email.toLowerCase(), emailVerified: payload.email_verified === true };
}
