import request from "supertest";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../src/app.js";
import { unauthorized } from "../src/lib/http-error.js";
import { createPlayer, prisma, resetDatabase, sendSignup, signupProfile } from "./helpers.js";
import { hashPassword } from "../src/services/auth.service.js";

// The test "credential" is a JSON-encoded identity, so tests control what Google would return.
// A real deployment verifies a signed ID token with google-auth-library.
vi.mock("../src/lib/google-auth.js", () => ({
  verifyGoogleCredential: vi.fn(async (credential: string) => {
    if (credential === "bad") throw unauthorized("Google sign-in failed. Please try again.");
    return JSON.parse(credential);
  }),
}));

beforeEach(resetDatabase);
afterAll(() => prisma.$disconnect());

const credential = (googleId: string, email: string, emailVerified = true) => JSON.stringify({ googleId, email, emailVerified });

describe("POST /auth/google/register", () => {
  it("creates a password-less account that claims the roster entry and logs in", async () => {
    const player = await createPlayer();
    const agent = request.agent(app);

    const res = await sendSignup(agent.post("/auth/google/register"), { credential: credential("g-1", "kasun@gmail.com"), ...signupProfile(player.indexNo.toLowerCase()) });

    expect(res.status).toBe(201);
    expect(res.body.user).toMatchObject({ email: "kasun@gmail.com", role: "PLAYER", playerId: player.id, playerConfirmedAt: null });
    expect(res.headers["set-cookie"]?.[0]).toMatch(/^token=/);
    const user = await prisma.user.findUniqueOrThrow({ where: { googleId: "g-1" } });
    expect(user.passwordHash).toBeNull();
    expect((await agent.get("/auth/me")).status).toBe(200);
  });

  it("applies the same roster rules as email sign-up", async () => {
    const player = await createPlayer();
    await sendSignup(request(app).post("/auth/google/register"), { credential: credential("g-1", "a@gmail.com"), ...signupProfile(player.indexNo) });

    const claimed = await sendSignup(request(app).post("/auth/google/register"), { credential: credential("g-2", "b@gmail.com"), ...signupProfile(player.indexNo) });
    const newPlayer = await sendSignup(request(app).post("/auth/google/register"), { credential: credential("g-3", "c@gmail.com"), ...signupProfile("NEW1") });
    const noPhoto = await sendSignup(request(app).post("/auth/google/register"), { credential: credential("g-4", "d@gmail.com"), ...signupProfile("NEW2") }, false);

    expect(claimed.status).toBe(409);
    expect(newPlayer.status).toBe(201);
    expect(await prisma.player.findUniqueOrThrow({ where: { indexNo: "NEW1" } })).toMatchObject({ isActive: false, selfRegistered: true });
    expect(noPhoto.status).toBe(400);
  });

  it("refuses an email that already has an account, and unverified Google emails", async () => {
    const [p1, p2] = [await createPlayer(), await createPlayer()];
    await prisma.user.create({ data: { email: "taken@gmail.com", passwordHash: await hashPassword("password123") } });

    const taken = await sendSignup(request(app).post("/auth/google/register"), { credential: credential("g-1", "taken@gmail.com"), ...signupProfile(p1.indexNo) });
    const unverified = await sendSignup(request(app).post("/auth/google/register"), { credential: credential("g-2", "new@gmail.com", false), ...signupProfile(p2.indexNo) });

    expect(taken.status).toBe(409);
    expect(unverified.status).toBe(400);
  });

  it("rejects an invalid Google credential", async () => {
    const player = await createPlayer();
    const res = await sendSignup(request(app).post("/auth/google/register"), { credential: "bad", ...signupProfile(player.indexNo) });
    expect(res.status).toBe(401);
  });
});

describe("POST /auth/google", () => {
  it("logs in a Google account that signed up before", async () => {
    const player = await createPlayer();
    await sendSignup(request(app).post("/auth/google/register"), { credential: credential("g-1", "kasun@gmail.com"), ...signupProfile(player.indexNo) });

    const res = await request(app).post("/auth/google").send({ credential: credential("g-1", "kasun@gmail.com") });

    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe("kasun@gmail.com");
  });

  it("links Google to an existing password account with the same verified email", async () => {
    await prisma.user.create({ data: { email: "coach@gmail.com", role: "ADMIN", passwordHash: await hashPassword("password123") } });

    const res = await request(app).post("/auth/google").send({ credential: credential("g-9", "coach@gmail.com") });

    expect(res.status).toBe(200);
    expect(res.body.user.role).toBe("ADMIN");
    expect((await prisma.user.findUniqueOrThrow({ where: { email: "coach@gmail.com" } })).googleId).toBe("g-9");
  });

  it("does not link an unverified Google email to an existing account", async () => {
    await prisma.user.create({ data: { email: "coach@gmail.com", passwordHash: await hashPassword("password123") } });

    const res = await request(app).post("/auth/google").send({ credential: credential("g-9", "coach@gmail.com", false) });

    expect(res.status).toBe(401);
    expect((await prisma.user.findUniqueOrThrow({ where: { email: "coach@gmail.com" } })).googleId).toBeNull();
  });

  it("asks unknown Google accounts to sign up first", async () => {
    const res = await request(app).post("/auth/google").send({ credential: credential("g-1", "new@gmail.com") });
    expect(res.status).toBe(404);
    expect(res.body.error).toMatch(/Sign up/);
  });
});

describe("password login for Google-only accounts", () => {
  it("never succeeds, even with the internal dummy password", async () => {
    const player = await createPlayer();
    await sendSignup(request(app).post("/auth/google/register"), { credential: credential("g-1", "kasun@gmail.com"), ...signupProfile(player.indexNo) });

    for (const password of ["not-a-real-password", "anything"]) {
      const res = await request(app).post("/auth/login").send({ email: "kasun@gmail.com", password });
      expect(res.status).toBe(401);
    }
  });
});
