import { beforeEach, describe, expect, it } from "vitest";
import { createAdmin, createPlayer, createPlayerUser, createSession, prisma, resetDatabase } from "./helpers.js";

beforeEach(resetDatabase);

describe("admins who also play", () => {
  it("lets an admin link their own roster entry and see their stats", async () => {
    const admin = await createAdmin();
    const player = await createPlayer({ name: "Admin Player" });
    const past = await createSession(-48 * 60);
    await prisma.session.update({ where: { id: past.id }, data: { status: "FINALIZED" } });
    await prisma.attendanceRecord.create({ data: { sessionId: past.id, playerId: player.id, status: "APPROVED" } });
    const match = await prisma.match.create({ data: { opponent: "Colombo Uni", date: new Date(Date.now() - 86_400_000) } });
    await prisma.matchAppearance.create({ data: { matchId: match.id, playerId: player.id, yellowCards: 1 } });

    expect((await admin.get("/me/home")).status).toBe(403);
    await admin.put("/me/player").send({ playerId: player.id }).expect(204);

    const me = await admin.get("/auth/me").expect(200);
    expect(me.body.user).toMatchObject({ role: "ADMIN", playerId: player.id, player: { name: "Admin Player" } });
    const home = await admin.get("/me/home").expect(200);
    expect(home.body.attendance).toMatchObject({ approved: 1, total: 1, percent: 100 });
    const stats = await admin.get(`/players/${player.id}`).expect(200);
    expect(stats.body.points).toMatchObject({ appearances: 1, yellowCards: 1, practicesAttended: 1, points: 3 });
  });

  it("offers only active entries without an account, and refuses the others", async () => {
    const admin = await createAdmin();
    const free = await createPlayer();
    const inactive = await createPlayer({ isActive: false });
    const { player: taken } = await createPlayerUser();

    const options = await admin.get("/me/player-options").expect(200);
    expect(options.body.map((p: { id: string }) => p.id)).toEqual([free.id]);
    expect((await admin.put("/me/player").send({ playerId: taken.id })).status).toBe(409);
    expect((await admin.put("/me/player").send({ playerId: inactive.id })).status).toBe(400);
    expect((await admin.put("/me/player").send({ playerId: "missing" })).status).toBe(404);
  });

  it("can be changed and undone", async () => {
    const admin = await createAdmin();
    const first = await createPlayer();
    const second = await createPlayer();
    await admin.put("/me/player").send({ playerId: first.id }).expect(204);
    await admin.put("/me/player").send({ playerId: second.id }).expect(204);
    expect((await admin.get("/me/player-options")).body.map((p: { id: string }) => p.id)).toEqual([first.id]);
    await admin.put("/me/player").send({ playerId: null }).expect(204);
    expect((await admin.get("/auth/me")).body.user).toMatchObject({ playerId: null, playerConfirmedAt: null });
  });

  it("is admin-only", async () => {
    const { agent: manager } = await createPlayerUser({ role: "MANAGER", batch: "22" });
    const { agent: player } = await createPlayerUser();
    const free = await createPlayer();
    for (const agent of [manager, player]) {
      expect((await agent.get("/me/player-options")).status).toBe(403);
      expect((await agent.put("/me/player").send({ playerId: free.id })).status).toBe(403);
    }
  });

  it("notifies a linked admin about sessions like any other player", async () => {
    const admin = await createAdmin();
    const player = await createPlayer();
    await admin.put("/me/player").send({ playerId: player.id }).expect(204);
    const start = new Date(Date.now() + 24 * 3_600_000);
    await admin
      .post("/sessions")
      .send({ date: start.toISOString().slice(0, 10), startTime: start.toISOString(), endTime: new Date(start.getTime() + 7_200_000).toISOString(), type: "PRACTICE" })
      .expect(201);
    expect((await admin.get("/me/notifications").expect(200)).body.unread).toBe(1);
  });
});

it("lets a manager read their own stats", async () => {
  const { agent, player } = await createPlayerUser({ role: "MANAGER", batch: "22" });
  const res = await agent.get(`/players/${player.id}`).expect(200);
  expect(res.body).toMatchObject({ isManager: true, attendance: { total: 0 }, points: { points: 0 } });
});
