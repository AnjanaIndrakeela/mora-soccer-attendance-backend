import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import app from "../src/app.js";
import { createAdmin, createPlayerUser, createSession, prisma, resetDatabase, sendSignup, signupProfile } from "./helpers.js";

beforeEach(resetDatabase);

const accountOf = (playerId: string) => prisma.user.findUniqueOrThrow({ where: { playerId } });

describe("DELETE /users/:id/account", () => {
  it("deletes a player's login, signs them out and retires their roster entry with its history", async () => {
    const admin = await createAdmin();
    const { player, agent } = await createPlayerUser();
    const session = await createSession(-10);
    await prisma.attendanceRecord.create({ data: { sessionId: session.id, playerId: player.id, status: "APPROVED" } });
    const user = await accountOf(player.id);

    expect((await admin.delete(`/users/${user.id}/account`)).status).toBe(204);

    expect((await agent.get("/auth/me")).status).toBe(401);
    expect(await prisma.user.findUnique({ where: { id: user.id } })).toBeNull();
    expect((await admin.get(`/players/${player.id}`)).body).toMatchObject({ isActive: false, account: null });
    expect(await prisma.attendanceRecord.count({ where: { playerId: player.id } })).toBe(1);
  });

  it("starts a completely new account when the same email and index number sign up again", async () => {
    const admin = await createAdmin();
    const { player } = await createPlayerUser({ role: "MANAGER", batch: "19" });
    await prisma.player.update({ where: { id: player.id }, data: { contactNo: "0771234567", heightCm: 180, profilePicUrl: "https://old.test/me.png" } });
    const session = await createSession(-300);
    await prisma.session.update({ where: { id: session.id }, data: { status: "FINALIZED" } });
    await prisma.attendanceRecord.create({ data: { sessionId: session.id, playerId: player.id, status: "APPROVED" } });
    const match = await prisma.match.create({ data: { opponent: "Colombo Uni", date: new Date(), manOfTheMatchId: player.id } });
    await prisma.matchAppearance.create({ data: { matchId: match.id, playerId: player.id } });
    const old = await accountOf(player.id);

    // Twice, so a second deletion can't clash with the first retired entry.
    for (let round = 0; round < 2; round++) {
      const current = await prisma.user.findUniqueOrThrow({ where: { email: old.email } });
      await admin.delete(`/users/${current.id}/account`).expect(204);
      const agent = request.agent(app);
      const res = await sendSignup(agent.post("/auth/register"), { email: old.email, password: "newpassword1", ...signupProfile(player.indexNo) });

      expect(res.status).toBe(201);
      expect(res.body.user).toMatchObject({ role: "PLAYER", playerConfirmedAt: null });
      expect(res.body.user.id).not.toBe(old.id);
      expect(res.body.user.playerId).not.toBe(player.id);
      expect((await agent.get("/me/profile")).body).toMatchObject({ name: "Kasun Perera", batch: "22", contactNo: "+94 77 123 4567", heightCm: 175, isActive: false });

      await admin.post(`/users/${res.body.user.id}/confirm`).expect(204);
      const fresh = await admin.get(`/players/${res.body.user.playerId}`).expect(200);
      expect(fresh.body).toMatchObject({ isManager: false, attendance: { total: 0 }, points: { points: 0 }, matchHistory: [], recentAttendance: [] });
      expect(fresh.body.profilePicUrl).toMatch(/^data:image/);
      expect((await agent.get("/me/notifications")).body.items).toEqual([]);
    }
    // The match report still knows who played.
    expect((await admin.get(`/matches/${match.id}`)).body.appearances).toHaveLength(1);
    expect((await admin.get("/players")).body.items).toHaveLength(1);
  });

  it("deletes a manager's login but keeps the sessions they created", async () => {
    const admin = await createAdmin();
    const { player } = await createPlayerUser({ role: "MANAGER", batch: "22" });
    const user = await accountOf(player.id);
    const session = await createSession(60);
    await prisma.session.update({ where: { id: session.id }, data: { createdById: user.id, approvalStatus: "PENDING" } });

    expect((await admin.delete(`/users/${user.id}/account`)).status).toBe(204);

    expect((await prisma.session.findUniqueOrThrow({ where: { id: session.id } })).createdById).toBeNull();
    const approvals = await admin.get("/approvals");
    expect(approvals.status).toBe(200);
    expect(approvals.body.sessions).toMatchObject([{ id: session.id, createdBy: null }]);
  });

  it("refuses admin accounts, pending sign-ups and unknown ids", async () => {
    const admin = await createAdmin();
    const self = await prisma.user.findFirstOrThrow({ where: { role: "ADMIN" } });
    const { player } = await createPlayerUser({ confirmed: false });

    expect((await admin.delete(`/users/${self.id}/account`)).status).toBe(400);
    expect((await admin.delete(`/users/${(await accountOf(player.id)).id}/account`)).status).toBe(400);
    expect((await admin.delete("/users/nope/account")).status).toBe(404);
    expect(await prisma.user.count()).toBe(2);
  });

  it("is admin-only", async () => {
    const { player, agent: playerAgent } = await createPlayerUser({ batch: "22" });
    const { agent: manager } = await createPlayerUser({ role: "MANAGER", batch: "22" });
    const user = await accountOf(player.id);

    expect((await manager.delete(`/users/${user.id}/account`)).status).toBe(403);
    expect((await playerAgent.delete(`/users/${user.id}/account`)).status).toBe(403);
    expect((await request(app).delete(`/users/${user.id}/account`)).status).toBe(401);
    expect(await prisma.user.count()).toBe(2);
  });
});
