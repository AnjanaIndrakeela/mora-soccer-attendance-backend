import request from "supertest";
import app from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { signQrToken } from "../src/lib/qr-token.js";
import { hashPassword } from "../src/services/auth.service.js";

const MINUTE = 60 * 1000;
const PASSWORD = "password123";

export async function resetDatabase() {
  await prisma.$executeRawUnsafe(
    `TRUNCATE "AttendanceRecord", "Session", "PasswordResetToken", "User", "MatchAppearance", "Player", "Match", "Tournament" CASCADE`,
  );
}

/** Returns a supertest agent that keeps the auth cookie. */
export async function loginAs(email: string) {
  const agent = request.agent(app);
  const res = await agent.post("/auth/login").send({ email, password: PASSWORD });
  if (res.status !== 200) throw new Error(`Login failed for ${email}: ${res.status} ${JSON.stringify(res.body)}`);
  return agent;
}

export async function createAdmin(email = "admin@test.lk") {
  await prisma.user.create({ data: { email, role: "ADMIN", passwordHash: await hashPassword(PASSWORD) } });
  return loginAs(email);
}

export async function createPlayer(overrides: { name?: string; joinedAt?: Date; isActive?: boolean; batch?: string } = {}) {
  const n = Math.floor(Math.random() * 1e8);
  return prisma.player.create({
    data: {
      name: overrides.name ?? `Player ${n}`,
      indexNo: `IDX${n}`,
      joinedAt: overrides.joinedAt ?? new Date(Date.now() - 30 * 24 * 60 * MINUTE),
      isActive: overrides.isActive ?? true,
      batch: overrides.batch,
    },
  });
}

/** A player (or manager) with a confirmed login, returned with a logged-in agent. */
export async function createPlayerUser(opts: { confirmed?: boolean; role?: "PLAYER" | "MANAGER"; batch?: string } = {}) {
  const player = await createPlayer({ batch: opts.batch });
  const email = `${player.indexNo.toLowerCase()}@test.lk`;
  await prisma.user.create({
    data: {
      email,
      role: opts.role ?? "PLAYER",
      passwordHash: await hashPassword(PASSWORD),
      playerId: player.id,
      playerConfirmedAt: opts.confirmed === false ? null : new Date(),
    },
  });
  return { player, agent: await loginAs(email) };
}

/** Creates a session starting `startsInMinutes` from now (negative = already started). */
export async function createSession(startsInMinutes: number, durationMinutes = 90) {
  const startTime = new Date(Date.now() + startsInMinutes * MINUTE);
  const endTime = new Date(startTime.getTime() + durationMinutes * MINUTE);
  const session = await prisma.session.create({
    data: { date: new Date(startTime.toISOString().slice(0, 10)), startTime, endTime, type: "PRACTICE" },
  });
  const qrToken = signQrToken(session.id, endTime);
  return prisma.session.update({ where: { id: session.id }, data: { qrToken } });
}

/** A 1x1 PNG, enough for the photo upload (stored inline when Cloudinary isn't configured). */
export const PHOTO = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

/** The profile a player enters at sign-up. */
export const signupProfile = (indexNo: string, overrides: Record<string, string> = {}) => ({
  indexNo,
  name: "Kasun Perera",
  jerseyNumber: "7",
  position: "ST",
  birthday: "2003-04-12",
  batch: "22",
  heightCm: "175",
  weightKg: "68",
  contactNo: "+94 77 123 4567",
  faculty: "Engineering",
  department: "Civil Engineering",
  ...overrides,
});

/** Sends sign-up fields as multipart form data, with a profile photo unless `photo` is false. */
export function sendSignup(req: request.Test, fields: Record<string, string>, photo = true) {
  for (const [key, value] of Object.entries(fields)) req.field(key, value);
  return photo ? req.attach("profilePic", PHOTO, { filename: "me.png", contentType: "image/png" }) : req;
}

export { prisma };
