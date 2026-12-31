import bcrypt from "bcrypt";
import { createHash, randomBytes } from "node:crypto";
import { env } from "../config/env.js";
import { uploadPlayerImage } from "../lib/cloudinary.js";
import { verifyGoogleCredential } from "../lib/google-auth.js";
import { badRequest, conflict, HttpError, unauthorized } from "../lib/http-error.js";
import { sendMail } from "../lib/mailer.js";
import { prisma } from "../lib/prisma.js";

const BCRYPT_ROUNDS = 12;
const RESET_TOKEN_TTL_MINUTES = 45;
// Compared against when the email is unknown, so response time does not reveal which emails exist.
const DUMMY_HASH = bcrypt.hashSync("not-a-real-password", BCRYPT_ROUNDS);

const userSelect = {
  id: true,
  email: true,
  role: true,
  playerId: true,
  playerConfirmedAt: true,
  createdAt: true,
  player: { select: { id: true, name: true, indexNo: true, jerseyNumber: true, profilePicUrl: true, batch: true } },
} as const;

export type PublicUser = Awaited<ReturnType<typeof getUser>>;

export function hashPassword(password: string) {
  return bcrypt.hash(password, BCRYPT_ROUNDS);
}

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export async function getUser(userId: string) {
  return prisma.user.findUniqueOrThrow({ where: { id: userId }, select: userSelect });
}

export interface SignupProfile {
  indexNo: string;
  name: string;
  jerseyNumber: number;
  position: string;
  birthday: Date;
  batch: string;
  heightCm: number;
  weightKg: number;
  contactNo: string;
  faculty: string;
  department: string;
}

/**
 * Checks that a sign-up can use this index number: either no roster entry has it yet (sign-up creates one),
 * or an active, unclaimed entry an admin created does (sign-up claims it).
 */
async function checkIndexNumber(indexNo: string) {
  const player = await prisma.player.findUnique({
    where: { indexNo },
    select: { id: true, isActive: true, profilePicUrl: true, user: { select: { id: true } } },
  });
  if (player?.user) throw conflict("This index number has already been claimed");
  if (player && !player.isActive) {
    throw badRequest("This index number belongs to an inactive roster entry. Ask your admin to reactivate it.");
  }
  return player;
}

/**
 * Creates the player's account and links it to a roster entry; everything waits for admin confirmation.
 * A new index number creates an inactive, self-registered roster entry from the submitted profile. An index
 * number an admin already added is claimed instead: the admin's details win, and the sign-up only fills
 * fields that are still empty, so a mistyped index number can't overwrite someone else's profile.
 */
async function createSignup(
  account: { email: string; passwordHash: string | null; googleId?: string },
  profile: SignupProfile,
  photo: Express.Multer.File | undefined,
) {
  if (!photo) throw badRequest("A profile photo is required");
  const existing = await checkIndexNumber(profile.indexNo);
  const profilePicUrl = existing?.profilePicUrl ? undefined : await uploadPlayerImage(photo);
  const { indexNo, ...details } = profile;

  return prisma.$transaction(async (tx) => {
    let playerId: string;
    if (existing) {
      const current = await tx.player.findUniqueOrThrow({ where: { id: existing.id }, include: { positions: true } });
      const fill = <K extends keyof typeof details>(key: K) => (current[key] == null || current[key] === "" ? details[key] : undefined);
      await tx.player.update({
        where: { id: existing.id },
        data: {
          jerseyNumber: fill("jerseyNumber"),
          position: fill("position"),
          birthday: fill("birthday"),
          batch: fill("batch"),
          heightCm: fill("heightCm"),
          weightKg: fill("weightKg"),
          contactNo: fill("contactNo"),
          faculty: fill("faculty"),
          department: fill("department"),
          profilePicUrl,
        },
      });
      if (!current.positions.length) {
        await tx.playerPosition.create({ data: { playerId: existing.id, position: current.position ?? profile.position, isPrimary: true } });
      }
      playerId = existing.id;
    } else {
      const created = await tx.player.create({
        data: {
          ...details,
          indexNo,
          profilePicUrl,
          isActive: false,
          selfRegistered: true,
          positions: { create: { position: profile.position, isPrimary: true } },
        },
      });
      playerId = created.id;
    }
    return tx.user.create({ data: { ...account, role: "PLAYER", playerId }, select: userSelect });
  });
}

/** Everyone signs up as a player; the account waits for admin confirmation. */
export async function register(input: { email: string; password: string } & SignupProfile, photo?: Express.Multer.File) {
  const { email, password, ...profile } = input;
  const existing = await prisma.user.findUnique({ where: { email }, select: { id: true } });
  if (existing) throw conflict("An account with this email already exists");
  return createSignup({ email, passwordHash: await hashPassword(password) }, profile, photo);
}

export async function login(input: { email: string; password: string }) {
  const user = await prisma.user.findUnique({ where: { email: input.email }, select: { id: true, passwordHash: true } });
  const valid = await bcrypt.compare(input.password, user?.passwordHash ?? DUMMY_HASH);
  // Google-only accounts have no password hash; the dummy comparison must never log them in.
  if (!user?.passwordHash || !valid) throw unauthorized("Invalid email or password");
  return getUser(user.id);
}

/**
 * Logs in with a Google credential. Matches the Google account first, then a verified email, linking
 * Google to an existing password account the first time. Unknown accounts must sign up first.
 */
export async function loginWithGoogle(credential: string) {
  const google = await verifyGoogleCredential(credential);
  const linked = await prisma.user.findUnique({ where: { googleId: google.googleId }, select: { id: true } });
  if (linked) return getUser(linked.id);

  if (!google.emailVerified) throw unauthorized("Your Google email address isn't verified");
  const byEmail = await prisma.user.findUnique({ where: { email: google.email }, select: { id: true, googleId: true } });
  if (!byEmail) throw new HttpError(404, "No account uses this Google email yet. Sign up first.");
  if (byEmail.googleId) throw conflict("This account is linked to a different Google account");
  await prisma.user.update({ where: { id: byEmail.id }, data: { googleId: google.googleId } });
  return getUser(byEmail.id);
}

/** Google sign-up: same rules as register(), with the email taken from the verified Google account. */
export async function registerWithGoogle(input: { credential: string } & SignupProfile, photo?: Express.Multer.File) {
  const { credential, ...profile } = input;
  const google = await verifyGoogleCredential(credential);
  if (!google.emailVerified) throw badRequest("Your Google email address isn't verified");

  const existing = await prisma.user.findFirst({
    where: { OR: [{ email: google.email }, { googleId: google.googleId }] },
    select: { id: true },
  });
  if (existing) throw conflict("An account with this Google email already exists. Log in instead.");

  return createSignup({ email: google.email, googleId: google.googleId, passwordHash: null }, profile, photo);
}

/** Always resolves the same way, whether or not the email exists. */
export async function forgotPassword(email: string) {
  const user = await prisma.user.findUnique({ where: { email }, select: { id: true, email: true } });
  if (!user) return;

  const token = randomBytes(32).toString("hex");
  await prisma.passwordResetToken.create({
    data: {
      userId: user.id,
      tokenHash: hashToken(token),
      expiresAt: new Date(Date.now() + RESET_TOKEN_TTL_MINUTES * 60 * 1000),
    },
  });

  const link = `${env.clientUrl}/reset-password?token=${token}`;
  await sendMail({
    to: user.email,
    subject: "Reset your Mora Soccer password",
    text: `Someone requested a password reset for your Mora Soccer account.\n\nReset it here (valid for ${RESET_TOKEN_TTL_MINUTES} minutes):\n${link}\n\nIf this wasn't you, ignore this email.`,
    html: `<p>Someone requested a password reset for your Mora Soccer account.</p><p><a href="${link}">Reset your password</a> (valid for ${RESET_TOKEN_TTL_MINUTES} minutes).</p><p>If this wasn't you, ignore this email.</p>`,
  });
}

export async function resetPassword(input: { token: string; password: string }) {
  const record = await prisma.passwordResetToken.findUnique({ where: { tokenHash: hashToken(input.token) } });
  if (!record || record.usedAt || record.expiresAt < new Date()) {
    throw badRequest("This reset link is invalid or has expired");
  }

  const passwordHash = await hashPassword(input.password);
  await prisma.$transaction([
    prisma.user.update({ where: { id: record.userId }, data: { passwordHash } }),
    // Invalidate this and any other outstanding tokens for the user.
    prisma.passwordResetToken.updateMany({ where: { userId: record.userId, usedAt: null }, data: { usedAt: new Date() } }),
  ]);
}
