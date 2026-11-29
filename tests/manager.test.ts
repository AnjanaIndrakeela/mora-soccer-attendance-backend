import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import app from "../src/app.js";
import { createAdmin, createPlayer, createPlayerUser, createSession, prisma, resetDatabase, sendSignup, signupProfile } from "./helpers.js";

beforeEach(resetDatabase);
afterAll(() => prisma.$disconnect());

/** A session in progress with a PENDING check-in for each given player. */
async function sessionWithCheckIns(...playerIds: string[]) {
  const session = await createSession(-10);
  const records = await Promise.all(
    playerIds.map((playerId) =>
      prisma.attendanceRecord.create({ data: { sessionId: session.id, playerId, status: "PENDING", scannedAt: new Date() } }),
    ),
  );
  return { session, records };
}

const userIdOf = async (playerId: string) => (await prisma.user.findUniqueOrThrow({ where: { playerId } })).id;

describe("making a player a manager", () => {
  it("ignores a role sent at sign-up: everyone signs up as a player", async () => {
    const player = await createPlayer({ batch: "22" });

    const res = await sendSignup(request(app).post("/auth/register"), {
      email: "p@test.lk",
      password: "password123",
      ...signupProfile(player.indexNo),
      role: "MANAGER",
    });

    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe("PLAYER");
  });

  it("lets an admin promote a confirmed player and demote them again", async () => {
    const admin = await createAdmin();
    const { player, agent } = await createPlayerUser({ batch: "22" });
    const userId = await userIdOf(player.id);
    const mate = await createPlayer({ batch: "22" });
    const { session } = await sessionWithCheckIns(mate.id);

    expect((await agent.get(`/sessions/${session.id}/attendance`)).status).toBe(403);

    await admin.patch(`/users/${userId}/role`).send({ role: "MANAGER" }).expect(204);
    const profile = await admin.get(`/players/${player.id}`).expect(200);
    expect(profile.body.isManager).toBe(true);
    expect(profile.body.account).toEqual(expect.objectContaining({ id: userId, role: "MANAGER", confirmed: true }));
    await agent.get(`/sessions/${session.id}/attendance`).expect(200);

    await admin.patch(`/users/${userId}/role`).send({ role: "PLAYER" }).expect(204);
    expect((await agent.get(`/sessions/${session.id}/attendance`)).status).toBe(403);
  });

  it("requires a confirmed account and a batch", async () => {
    const admin = await createAdmin();
    const { player: unconfirmed } = await createPlayerUser({ batch: "22", confirmed: false });
    const { player: noBatch } = await createPlayerUser();

    const res1 = await admin.patch(`/users/${await userIdOf(unconfirmed.id)}/role`).send({ role: "MANAGER" });
    expect(res1.status).toBe(400);
    expect(res1.body.error).toMatch(/Confirm/);

    const res2 = await admin.patch(`/users/${await userIdOf(noBatch.id)}/role`).send({ role: "MANAGER" });
    expect(res2.status).toBe(400);
    expect(res2.body.error).toMatch(/batch/);
  });

  it("is admin-only, and admins' own roles can't be changed", async () => {
    const admin = await createAdmin();
    const { player, agent } = await createPlayerUser({ batch: "22" });
    const userId = await userIdOf(player.id);

    expect((await agent.patch(`/users/${userId}/role`).send({ role: "MANAGER" })).status).toBe(403);
    // Players don't browse team data at all; they submit attendance through the Google Form.
    await agent.get(`/players/${player.id}`).expect(403);

    const adminUser = await prisma.user.findFirstOrThrow({ where: { role: "ADMIN" } });
    expect((await admin.patch(`/users/${adminUser.id}/role`).send({ role: "PLAYER" })).status).toBe(400);
  });
});

describe("manager review", () => {
  it("lists and reviews only players from the manager's batch", async () => {
    const { agent: manager } = await createPlayerUser({ role: "MANAGER", batch: "22" });
    const mate = await createPlayer({ batch: "22" });
    const other = await createPlayer({ batch: "23" });
    const { session, records } = await sessionWithCheckIns(mate.id, other.id);

    const list = await manager.get(`/sessions/${session.id}/attendance`).expect(200);
    expect(list.body.batch).toBe("22");
    expect(list.body.records.map((r: { player: { id: string } }) => r.player.id)).toEqual([mate.id]);
    expect(list.body.session.counts.PENDING).toBe(1);

    await manager.patch(`/attendance/${records[0]!.id}`).send({ status: "APPROVED" }).expect(200);
    const res = await manager.patch(`/attendance/${records[1]!.id}`).send({ status: "APPROVED" });
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/batch 22/);
    expect((await prisma.attendanceRecord.findUniqueOrThrow({ where: { id: records[1]!.id } })).status).toBe("PENDING");
  });

  it("matches batches case-insensitively", async () => {
    const { agent: manager } = await createPlayerUser({ role: "MANAGER", batch: "E22" });
    const mate = await createPlayer({ batch: "e22" });
    const { records } = await sessionWithCheckIns(mate.id);

    await manager.patch(`/attendance/${records[0]!.id}`).send({ status: "REJECTED" }).expect(200);
  });

  it("can't review their own check-in", async () => {
    const { agent: manager, player } = await createPlayerUser({ role: "MANAGER", batch: "22" });
    const { records } = await sessionWithCheckIns(player.id);

    const res = await manager.patch(`/attendance/${records[0]!.id}`).send({ status: "APPROVED" });
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/your own/);
  });

  it("has no access until an admin confirms the account", async () => {
    const { agent: manager } = await createPlayerUser({ role: "MANAGER", batch: "22", confirmed: false });
    const mate = await createPlayer({ batch: "22" });
    const { session, records } = await sessionWithCheckIns(mate.id);

    expect((await manager.get(`/sessions/${session.id}/attendance`)).status).toBe(403);
    const res = await manager.patch(`/attendance/${records[0]!.id}`).send({ status: "APPROVED" });
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/waiting for admin approval/);
  });

  it("can't change a finalized session or run admin-only actions", async () => {
    const { agent: manager } = await createPlayerUser({ role: "MANAGER", batch: "22" });
    const mate = await createPlayer({ batch: "22" });
    const { session, records } = await sessionWithCheckIns(mate.id);

    expect((await manager.post(`/sessions/${session.id}/approve-all`)).status).toBe(403);
    expect((await manager.post(`/sessions/${session.id}/end`)).status).toBe(403);
    expect((await manager.post(`/sessions/${session.id}/finalize`)).status).toBe(403);
    expect((await manager.get(`/sessions/${session.id}/qr`)).status).toBe(403);
    expect((await manager.post(`/sessions/${session.id}/attendance`).send({ playerId: mate.id, status: "APPROVED" })).status).toBe(403);

    await prisma.session.update({ where: { id: session.id }, data: { status: "FINALIZED" } });
    const res = await manager.patch(`/attendance/${records[0]!.id}`).send({ status: "APPROVED" });
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/finalized/);
  });

  it("can still check in like a player", async () => {
    const { agent: manager } = await createPlayerUser({ role: "MANAGER", batch: "22" });
    const session = await createSession(-10);

    await manager.post("/attend").send({ sessionId: session.id, token: session.qrToken }).expect(201);
  });

  it("keeps players out of review", async () => {
    const { agent } = await createPlayerUser({ batch: "22" });
    const mate = await createPlayer({ batch: "22" });
    const { session, records } = await sessionWithCheckIns(mate.id);

    expect((await agent.get(`/sessions/${session.id}/attendance`)).status).toBe(403);
    expect((await agent.patch(`/attendance/${records[0]!.id}`).send({ status: "APPROVED" })).status).toBe(403);
  });
});
