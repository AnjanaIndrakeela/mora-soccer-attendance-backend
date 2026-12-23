import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import app from "../src/app.js";
import { createAdmin, createPlayerUser, createSession, prisma, resetDatabase, sendSignup, signupProfile } from "./helpers.js";

beforeEach(resetDatabase);

const accountOf = (playerId: string) => prisma.user.findUniqueOrThrow({ where: { playerId } });

describe("DELETE /users/:id/account", () => {
  it("deletes a player's login, signs them out and keeps their roster entry and attendance", async () => {
    const admin = await createAdmin();
    const { player, agent } = await createPlayerUser();
    const session = await createSession(-10);
    await prisma.attendanceRecord.create({ data: { sessionId: session.id, playerId: player.id, status: "APPROVED" } });
    const user = await accountOf(player.id);

    expect((await admin.delete(`/users/${user.id}/account`)).status).toBe(204);

    expect((await agent.get("/auth/me")).status).toBe(401);
    expect(await prisma.user.findUnique({ where: { id: user.id } })).toBeNull();
    expect((await admin.get(`/players/${player.id}`)).body).toMatchObject({ isActive: true, account: null });
    expect(await prisma.attendanceRecord.count({ where: { playerId: player.id } })).toBe(1);

    // The same email and index number can sign up again and claim the kept entry.
    const again = await sendSignup(request(app).post("/auth/register"), {
      email: user.email,
      password: "password123",
      ...signupProfile(player.indexNo),
    });
    expect(again.status).toBe(201);
    expect((await accountOf(player.id)).playerConfirmedAt).toBeNull();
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
