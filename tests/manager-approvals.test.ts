import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import app from "../src/app.js";
import { createAdmin, createPlayer, createPlayerUser, createSession, prisma, resetDatabase, sendSignup, signupProfile } from "./helpers.js";

beforeEach(resetDatabase);
afterAll(() => prisma.$disconnect());

const HOUR = 60 * 60 * 1000;
const userIdOf = async (playerId: string) => (await prisma.user.findUniqueOrThrow({ where: { playerId } })).id;
const manager = (batch = "22") => createPlayerUser({ role: "MANAGER", batch });

const sessionBody = (startsInHours: number) => {
  const start = new Date(Date.now() + startsInHours * HOUR);
  return { date: start.toISOString().slice(0, 10), startTime: start.toISOString(), endTime: new Date(start.getTime() + 2 * HOUR).toISOString(), type: "PRACTICE" };
};

describe("managers per batch", () => {
  it("allows at most 3 managers in a batch", async () => {
    const admin = await createAdmin();
    for (let i = 0; i < 3; i++) await manager("22");
    const { player } = await createPlayerUser({ batch: " 22 " });
    const { player: other } = await createPlayerUser({ batch: "23" });

    const res = await admin.patch(`/users/${await userIdOf(player.id)}/role`).send({ role: "MANAGER" });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/already has 3 managers/);
    await admin.patch(`/users/${await userIdOf(other.id)}/role`).send({ role: "MANAGER" }).expect(204);
  });

  it("won't move a manager into a batch that is full", async () => {
    const admin = await createAdmin();
    for (let i = 0; i < 3; i++) await manager("22");
    const { player } = await manager("23");

    const res = await admin.patch(`/players/${player.id}`).field("batch", "22");
    expect(res.status).toBe(400);
  });

  it("only lets the admin change roles", async () => {
    const { agent } = await manager("22");
    const { player } = await createPlayerUser({ batch: "22" });
    expect((await agent.patch(`/users/${await userIdOf(player.id)}/role`).send({ role: "MANAGER" })).status).toBe(403);
  });
});

describe("managers approving sign-ups", () => {
  const signUp = (indexNo: string, batch: string) =>
    sendSignup(request(app).post("/auth/register"), { email: `${indexNo.toLowerCase()}@test.lk`, password: "password123", ...signupProfile(indexNo, { batch }) });

  it("lets a manager see and confirm sign-ups from their own batch only", async () => {
    const { agent } = await manager("22");
    await signUp("S1", "22");
    await signUp("S2", "23");

    const pending = await agent.get("/users/pending").expect(200);
    expect(pending.body.map((u: { player: { indexNo: string } }) => u.player.indexNo)).toEqual(["S1"]);

    const own = (await prisma.user.findFirstOrThrow({ where: { player: { indexNo: "S1" } } })).id;
    const other = (await prisma.user.findFirstOrThrow({ where: { player: { indexNo: "S2" } } })).id;
    await agent.post(`/users/${own}/confirm`).expect(204);
    expect((await agent.post(`/users/${other}/confirm`)).status).toBe(403);
    expect((await agent.delete(`/users/${other}`)).status).toBe(403);
    expect(await prisma.player.findUniqueOrThrow({ where: { indexNo: "S1" } })).toMatchObject({ isActive: true });
  });

  it("refuses plain players", async () => {
    const { agent } = await createPlayerUser({ batch: "22" });
    expect((await agent.get("/users/pending")).status).toBe(403);
  });
});

describe("session requests", () => {
  it("keeps a manager's session hidden until the admin approves it, then notifies players", async () => {
    const admin = await createAdmin();
    const { agent: mgr } = await manager();
    const { agent: player } = await createPlayerUser();

    const created = await mgr.post("/sessions").send(sessionBody(24)).expect(201);
    expect(created.body.approvalStatus).toBe("PENDING");
    expect((await admin.get("/sessions")).body).toHaveLength(0);
    expect((await player.get("/me/home")).body.upcomingSessions).toHaveLength(0);
    expect(await prisma.notification.count()).toBe(0);
    expect((await admin.get(`/sessions/${created.body.id}/qr`)).status).toBe(409);

    const inbox = await admin.get("/approvals").expect(200);
    expect(inbox.body.sessions.map((s: { id: string }) => s.id)).toEqual([created.body.id]);

    await admin.post(`/sessions/${created.body.id}/approve`).expect(200);
    expect((await admin.get("/sessions")).body).toHaveLength(1);
    expect((await player.get("/me/home")).body.upcomingSessions).toHaveLength(1);
    // Both the player and the manager (also a player) are told.
    expect((await player.get("/me/notifications")).body.items[0]).toMatchObject({ kind: "SESSION_CREATED", sessionId: created.body.id });
  });

  it("puts admin-created sessions live straight away", async () => {
    const admin = await createAdmin();
    const res = await admin.post("/sessions").send(sessionBody(24)).expect(201);
    expect(res.body.approvalStatus).toBe("APPROVED");
  });

  it("keeps a rejected request visible with the reason, and editing it resubmits", async () => {
    const admin = await createAdmin();
    const { agent: mgr } = await manager();
    const { body: session } = await mgr.post("/sessions").send(sessionBody(24)).expect(201);

    expect((await admin.post(`/sessions/${session.id}/reject`).send({ reason: "" })).status).toBe(400);
    await admin.post(`/sessions/${session.id}/reject`).send({ reason: "Pitch is booked, pick Friday" }).expect(200);

    const mine = await mgr.get("/approvals").expect(200);
    expect(mine.body.sessions[0]).toMatchObject({ id: session.id, approvalStatus: "REJECTED", rejectionReason: "Pitch is booked, pick Friday" });

    const resubmitted = await mgr.patch(`/sessions/${session.id}`).send({ type: "FITNESS" }).expect(200);
    expect(resubmitted.body).toMatchObject({ approvalStatus: "PENDING", rejectionReason: null });
  });

  it("lets a manager change only their own unapproved requests", async () => {
    const admin = await createAdmin();
    const { agent: mgr } = await manager();
    const { agent: otherMgr } = await manager();
    const { body: session } = await mgr.post("/sessions").send(sessionBody(24)).expect(201);

    expect((await otherMgr.patch(`/sessions/${session.id}`).send({ type: "FITNESS" })).status).toBe(403);
    expect((await otherMgr.get(`/sessions/${session.id}`)).status).toBe(404);
    await admin.post(`/sessions/${session.id}/approve`).expect(200);
    expect((await mgr.delete(`/sessions/${session.id}`)).status).toBe(403);
  });

  it("refuses plain players", async () => {
    const { agent } = await createPlayerUser();
    expect((await agent.post("/sessions").send(sessionBody(24))).status).toBe(403);
  });
});

describe("match requests", () => {
  it("hides a manager's match until approved, then notifies players", async () => {
    const admin = await createAdmin();
    const { agent: mgr } = await manager();
    const { agent: player } = await createPlayerUser();
    const date = new Date(Date.now() + 72 * HOUR).toISOString();

    const { body: match } = await mgr.post("/matches").send({ opponent: "Colombo Uni", date }).expect(201);
    expect(match.approvalStatus).toBe("PENDING");
    expect((await admin.get("/matches")).body).toHaveLength(0);
    expect((await admin.get("/approvals")).body.matches).toHaveLength(1);

    await admin.post(`/matches/${match.id}/approve`).expect(200);
    expect((await admin.get("/matches")).body).toHaveLength(1);
    expect((await player.get("/me/home")).body.upcomingMatches.map((m: { opponent: string }) => m.opponent)).toEqual(["Colombo Uni"]);
    expect((await player.get("/me/notifications")).body.items[0]).toMatchObject({ kind: "MATCH_CREATED", opponent: "Colombo Uni" });
  });

  it("puts admin-created matches live and notifies players", async () => {
    const admin = await createAdmin();
    const { agent: player } = await createPlayerUser();
    await admin.post("/matches").send({ opponent: "Kelaniya", date: new Date(Date.now() + 72 * HOUR).toISOString() }).expect(201);
    expect((await player.get("/me/notifications")).body.unread).toBe(1);
  });

  it("can be rejected with a reason", async () => {
    const admin = await createAdmin();
    const { agent: mgr } = await manager();
    const { body: match } = await mgr.post("/matches").send({ opponent: "X", date: new Date(Date.now() + 72 * HOUR).toISOString() }).expect(201);
    await admin.post(`/matches/${match.id}/reject`).send({ reason: "Duplicate" }).expect(200);
    expect((await mgr.get("/approvals")).body.matches[0]).toMatchObject({ approvalStatus: "REJECTED", rejectionReason: "Duplicate" });
  });
});

describe("batch attendance lists", () => {
  /** An ended session with check-ins for two batches. */
  async function endedSession() {
    const session = await createSession(-3 * 60, 60);
    const a1 = await createPlayer({ batch: "22" });
    const a2 = await createPlayer({ batch: "22" });
    const b1 = await createPlayer({ batch: "23" });
    await prisma.attendanceRecord.create({ data: { sessionId: session.id, playerId: a1.id, status: "PENDING", scannedAt: new Date() } });
    await prisma.attendanceRecord.create({ data: { sessionId: session.id, playerId: b1.id, status: "PENDING", scannedAt: new Date() } });
    return { session, a1, a2, b1 };
  }
  const recordOf = (sessionId: string, playerId: string) =>
    prisma.attendanceRecord.findUnique({ where: { sessionId_playerId: { sessionId, playerId } } });

  it("runs manager review → submit → admin approval → auto-finalize", async () => {
    const admin = await createAdmin();
    const { agent: m22, player: mgr22 } = await manager("22");
    const { agent: m23, player: mgr23 } = await manager("23");
    const { session, a1, a2, b1 } = await endedSession();

    // Pending check-ins block submission.
    expect((await m22.post(`/sessions/${session.id}/batch-lists/submit`)).status).toBe(409);

    const records = (await m22.get(`/sessions/${session.id}/attendance`)).body.records;
    await m22.patch(`/attendance/${records[0].id}`).send({ status: "APPROVED" }).expect(200);
    await m22.post(`/sessions/${session.id}/batch-lists/submit`).expect(201);

    // Once sent, the manager can't change their batch's records.
    expect((await m22.patch(`/attendance/${records[0].id}`).send({ status: "REJECTED" })).status).toBe(403);
    const inbox = await admin.get("/approvals").expect(200);
    expect(inbox.body.batchLists).toEqual([expect.objectContaining({ batch: "22", status: "SUBMITTED" })]);

    const approved22 = await admin.post(`/sessions/${session.id}/batch-lists/approve`).send({ batch: "22" }).expect(200);
    // a2 and the batch-22 manager never checked in: marked absent.
    expect(approved22.body).toMatchObject({ absentMarked: 2, sessionFinalized: false });
    expect(await recordOf(session.id, a2.id)).toMatchObject({ status: "ABSENT" });
    expect(await recordOf(session.id, mgr22.id)).toMatchObject({ status: "ABSENT" });

    const b1Record = (await m23.get(`/sessions/${session.id}/attendance`)).body.records.find((r: { player: { id: string } }) => r.player.id === b1.id);
    await m23.patch(`/attendance/${b1Record.id}`).send({ status: "APPROVED" }).expect(200);
    await m23.post(`/sessions/${session.id}/batch-lists/submit`).expect(201);
    const approved23 = await admin.post(`/sessions/${session.id}/batch-lists/approve`).send({ batch: "23" }).expect(200);

    expect(approved23.body.sessionFinalized).toBe(true);
    expect((await prisma.session.findUniqueOrThrow({ where: { id: session.id } })).status).toBe("FINALIZED");
    expect(await recordOf(session.id, a1.id)).toMatchObject({ status: "APPROVED" });
    expect(await recordOf(session.id, mgr23.id)).toMatchObject({ status: "ABSENT" });
  });

  it("lets the admin send a list back, and the manager fix and resend it", async () => {
    const admin = await createAdmin();
    const { agent: m22 } = await manager("22");
    const { session } = await endedSession();
    const records = (await m22.get(`/sessions/${session.id}/attendance`)).body.records;
    await m22.patch(`/attendance/${records[0].id}`).send({ status: "APPROVED" }).expect(200);
    await m22.post(`/sessions/${session.id}/batch-lists/submit`).expect(201);

    await admin.post(`/sessions/${session.id}/batch-lists/reject`).send({ batch: "22", note: "Check the first player" }).expect(200);
    const mine = await m22.get(`/sessions/${session.id}/batch-lists`).expect(200);
    expect(mine.body.batches).toHaveLength(1);
    expect(mine.body.batches[0].list).toMatchObject({ status: "REJECTED", note: "Check the first player" });

    await m22.patch(`/attendance/${records[0].id}`).send({ status: "REJECTED" }).expect(200);
    await m22.post(`/sessions/${session.id}/batch-lists/submit`).expect(201);
  });

  it("can't be submitted before the session ends", async () => {
    const { agent: m22 } = await manager("22");
    const session = await createSession(-10);
    expect((await m22.post(`/sessions/${session.id}/batch-lists/submit`)).status).toBe(409);
  });
});
