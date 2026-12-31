import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import app from "../src/app.js";
import { createAdmin, createPlayer, createPlayerUser, createSession, prisma, resetDatabase, sendSignup, signupProfile } from "./helpers.js";

beforeEach(resetDatabase);
afterAll(() => prisma.$disconnect());

const HOUR = 60 * 60 * 1000;

/** Signs up with email + password and returns the logged-in agent and response. */
async function signUp(indexNo: string, overrides: Record<string, string> = {}, photo = true) {
  const agent = request.agent(app);
  const res = await sendSignup(
    agent.post("/auth/register"),
    { email: `${indexNo.toLowerCase()}@test.lk`, password: "password123", ...signupProfile(indexNo, overrides) },
    photo,
  );
  return { agent, res };
}

const userIdFor = async (indexNo: string) =>
  (await prisma.user.findFirstOrThrow({ where: { player: { indexNo } }, select: { id: true } })).id;

describe("player self sign-up", () => {
  it("creates an inactive, self-registered roster entry from the submitted profile", async () => {
    const { res } = await signUp("220001a");

    expect(res.status).toBe(201);
    expect(res.body.user).toMatchObject({ role: "PLAYER", playerConfirmedAt: null });
    const player = await prisma.player.findUniqueOrThrow({ where: { indexNo: "220001A" }, include: { positions: true } });
    expect(player).toMatchObject({ name: "Kasun Perera", jerseyNumber: 7, position: "ST", batch: "22", isActive: false, selfRegistered: true });
    expect(player).toMatchObject({ heightCm: 175, weightKg: 68, contactNo: "+94 77 123 4567", faculty: "Engineering", department: "Civil Engineering" });
    expect(player.birthday?.toISOString().slice(0, 10)).toBe("2003-04-12");
    expect(player.profilePicUrl).toMatch(/^data:image\/png;base64,/);
    expect(player.positions).toEqual([expect.objectContaining({ position: "ST", isPrimary: true })]);
  });

  it("requires every profile field and a photo", async () => {
    const missing = await Promise.all([
      signUp("A1", { name: "" }),
      signUp("A2", { jerseyNumber: "" }),
      signUp("A3", { position: "Striker" }),
      signUp("A4", { birthday: "" }),
      signUp("A5", { batch: " " }),
      signUp("A6", {}, false),
      signUp("A7", { heightCm: "" }),
      signUp("A8", { weightKg: "500" }),
      signUp("A9", { contactNo: "call me" }),
      signUp("A10", { faculty: "" }),
      signUp("A11", { department: " " }),
    ]);
    for (const { res } of missing) expect(res.status).toBe(400);
    expect(await prisma.player.count()).toBe(0);
    expect(await prisma.user.count()).toBe(0);
  });

  it("claims an admin-created entry without overwriting the admin's details", async () => {
    const existing = await prisma.player.create({ data: { name: "Admin Name", indexNo: "220002B", jerseyNumber: 10, batch: "21", heightCm: 180, faculty: "IT" } });

    const { res } = await signUp("220002B", { name: "Someone Else", jerseyNumber: "99", position: "GK" });

    expect(res.status).toBe(201);
    const player = await prisma.player.findUniqueOrThrow({ where: { id: existing.id }, include: { positions: true } });
    // Admin-entered fields win; only empty ones are filled from the sign-up.
    expect(player).toMatchObject({ name: "Admin Name", jerseyNumber: 10, batch: "21", position: "GK", isActive: true, selfRegistered: false });
    expect(player).toMatchObject({ heightCm: 180, faculty: "IT", weightKg: 68, contactNo: "+94 77 123 4567", department: "Civil Engineering" });
    expect(player.profilePicUrl).not.toBeNull();
    expect(player.positions).toEqual([expect.objectContaining({ position: "GK", isPrimary: true })]);
  });

  it("refuses an index number that is already claimed or belongs to an inactive entry", async () => {
    await signUp("220003C");
    await prisma.player.create({ data: { name: "Left", indexNo: "220004D", isActive: false } });

    const claimed = await sendSignup(request(app).post("/auth/register"), { email: "other@test.lk", password: "password123", ...signupProfile("220003C") });
    const inactive = await signUp("220004D");

    expect(claimed.status).toBe(409);
    expect(inactive.res.status).toBe(400);
  });

  it("keeps a pending player off the roster until an admin confirms them", async () => {
    const admin = await createAdmin();
    await signUp("220005E");

    expect((await admin.get("/players")).body.items).toHaveLength(0);
    const pending = await admin.get("/users/pending").expect(200);
    expect(pending.body[0].player).toMatchObject({ indexNo: "220005E", position: "ST", batch: "22", selfRegistered: true });

    await admin.post(`/users/${await userIdFor("220005E")}/confirm`).expect(204);

    const player = await prisma.player.findUniqueOrThrow({ where: { indexNo: "220005E" } });
    expect(player).toMatchObject({ isActive: true, selfRegistered: false });
    expect(player.joinedAt.getTime()).toBeGreaterThan(Date.now() - 60_000);
    expect((await admin.get("/players")).body.items).toHaveLength(1);
  });

  it("deletes a self-registered entry on rejection, but keeps an admin-created one", async () => {
    const admin = await createAdmin();
    await prisma.player.create({ data: { name: "Admin Added", indexNo: "220007G" } });
    await signUp("220006F");
    await signUp("220007G");

    await admin.delete(`/users/${await userIdFor("220006F")}`).expect(204);
    await admin.delete(`/users/${await userIdFor("220007G")}`).expect(204);

    expect(await prisma.player.findUnique({ where: { indexNo: "220006F" } })).toBeNull();
    expect(await prisma.player.findUnique({ where: { indexNo: "220007G" } })).not.toBeNull();
    expect(await prisma.user.count({ where: { role: "PLAYER" } })).toBe(0);
    // The rejected index number can be used again.
    expect((await signUp("220006F")).res.status).toBe(201);
  });
});

describe("GET /me", () => {
  it("shows a pending player their profile but nothing else", async () => {
    const { agent } = await signUp("220008H");

    const profile = await agent.get("/me/profile").expect(200);
    expect(profile.body).toMatchObject({ indexNo: "220008H", name: "Kasun Perera", confirmed: false });

    for (const path of ["/me/home", "/me/notifications"]) {
      const res = await agent.get(path);
      expect(res.status).toBe(403);
      expect(res.body.error).toMatch(/waiting for admin confirmation/);
    }
  });

  it("gives a confirmed player their attendance, upcoming sessions and matches", async () => {
    const { agent, player } = await createPlayerUser();
    const past = await createSession(-48 * 60);
    await prisma.session.update({ where: { id: past.id }, data: { status: "FINALIZED" } });
    await prisma.attendanceRecord.create({ data: { sessionId: past.id, playerId: player.id, status: "APPROVED" } });
    const upcoming = await createSession(24 * 60);
    await prisma.match.create({ data: { opponent: "Colombo Uni", date: new Date(Date.now() + 72 * HOUR) } });
    await prisma.match.create({ data: { opponent: "Old match", date: new Date(Date.now() - 72 * HOUR) } });

    const res = await agent.get("/me/home").expect(200);

    expect(res.body.attendance).toMatchObject({ approved: 1, total: 1, percent: 100 });
    expect(res.body.upcomingSessions.map((s: { id: string }) => s.id)).toEqual([upcoming.id]);
    expect(res.body.recentSessions).toEqual([expect.objectContaining({ id: past.id, myStatus: "APPROVED" })]);
    expect(res.body.upcomingMatches.map((m: { opponent: string }) => m.opponent)).toEqual(["Colombo Uni"]);
  });

  it("shows a player the tournaments and matches an admin creates, until they are over", async () => {
    const admin = await createAdmin();
    const { agent } = await createPlayerUser();
    const at = (hours: number) => new Date(Date.now() + hours * HOUR).toISOString();
    const addTournament = async (name: string, start: number, end?: number) =>
      (await admin.post("/tournaments").send({ name, venue: "Moratuwa", startDate: at(start), endDate: end === undefined ? null : at(end) }).expect(201)).body;

    const later = await addTournament("Later Cup", 96, 120);
    await addTournament("Running Cup", -24, 24);
    await addTournament("One-day Cup today", -2);
    await addTournament("Finished Cup", -72, -48);
    await addTournament("One-day Cup last week", -168);
    await admin.post("/matches").send({ opponent: "Friendly Uni", date: at(48) }).expect(201);
    await admin.post(`/tournaments/${later.id}/matches`).send({ opponent: "Cup Uni", date: at(97) }).expect(201);

    const { body } = await agent.get("/me/home").expect(200);

    expect(body.upcomingTournaments.map((t: { name: string }) => t.name)).toEqual(["Running Cup", "One-day Cup today", "Later Cup"]);
    expect(body.upcomingTournaments[2]).toEqual({ id: later.id, name: "Later Cup", venue: "Moratuwa", startDate: later.startDate, endDate: later.endDate });
    expect(body.upcomingMatches).toMatchObject([
      { opponent: "Friendly Uni", tournament: null },
      { opponent: "Cup Uni", tournament: { name: "Later Cup" } },
    ]);
  });

  it("is limited to players: staff-only routes stay closed", async () => {
    const { agent } = await createPlayerUser();
    expect((await agent.get("/sessions")).status).toBe(403);
    expect((await agent.get("/players")).status).toBe(403);
  });
});

describe("session notifications", () => {
  const sessionBody = (startsInHours: number) => {
    const start = new Date(Date.now() + startsInHours * HOUR);
    return { date: start.toISOString().slice(0, 10), startTime: start.toISOString(), endTime: new Date(start.getTime() + 2 * HOUR).toISOString(), type: "PRACTICE" };
  };

  it("notifies confirmed players when an upcoming session is created, moved or cancelled", async () => {
    const admin = await createAdmin();
    const { agent } = await createPlayerUser();
    await signUp("220009I"); // pending: gets nothing
    await createPlayer(); // no account: gets nothing

    const created = await admin.post("/sessions").send(sessionBody(24)).expect(201);
    await admin.patch(`/sessions/${created.body.id}`).send({ type: "FITNESS" }).expect(200);
    await admin.patch(`/sessions/${created.body.id}`).send({ type: "FITNESS" }).expect(200); // no change: no notice
    await admin.delete(`/sessions/${created.body.id}`).expect(204);

    const list = await agent.get("/me/notifications").expect(200);
    expect(list.body.unread).toBe(3);
    expect(list.body.items.map((n: { kind: string }) => n.kind)).toEqual(["SESSION_CANCELLED", "SESSION_UPDATED", "SESSION_CREATED"]);
    expect(list.body.items[1]).toMatchObject({ sessionId: created.body.id, sessionType: "FITNESS" });
    expect(await prisma.notification.count()).toBe(3);
  });

  it("doesn't notify about sessions that already started", async () => {
    const admin = await createAdmin();
    await createPlayerUser();
    await admin.post("/sessions").send(sessionBody(-1)).expect(201);
    expect(await prisma.notification.count()).toBe(0);
  });

  it("lets a player mark their own notifications read, one or all", async () => {
    const admin = await createAdmin();
    const { agent } = await createPlayerUser();
    const { agent: other } = await createPlayerUser();
    await admin.post("/sessions").send(sessionBody(24)).expect(201);
    await admin.post("/sessions").send(sessionBody(48)).expect(201);

    const [first] = (await agent.get("/me/notifications")).body.items;
    expect((await other.post(`/me/notifications/${first.id}/read`)).status).toBe(404);
    await agent.post(`/me/notifications/${first.id}/read`).expect(204);
    expect((await agent.get("/me/notifications")).body.unread).toBe(1);
    await agent.post("/me/notifications/read-all").expect(204);
    expect((await agent.get("/me/notifications")).body.unread).toBe(0);
    expect((await other.get("/me/notifications")).body.unread).toBe(2);
  });
});
