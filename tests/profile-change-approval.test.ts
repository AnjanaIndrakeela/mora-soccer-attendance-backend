import { beforeEach, describe, expect, it } from "vitest";
import { createAdmin, createPlayerUser, prisma, resetDatabase } from "./helpers.js";

beforeEach(resetDatabase);

describe("profile change approvals", () => {
  it("lists player proposals for admins only and includes them in the pending count", async () => {
    const admin = await createAdmin();
    const { player, agent } = await createPlayerUser({ batch: "22" });
    await agent.patch("/me/profile").field("name", "New Player Name").expect(200);

    const inbox = await admin.get("/approvals").expect(200);
    expect(inbox.body.profileChanges).toHaveLength(1);
    expect(inbox.body.profileChanges[0]).toMatchObject({ player: { id: player.id, name: player.name }, proposed: { name: "New Player Name" } });
    expect((await admin.get("/approvals/count")).body.total).toBe(1);

    const manager = (await createPlayerUser({ role: "MANAGER", batch: "22" })).agent;
    expect((await manager.get("/approvals")).body.profileChanges).toEqual([]);
    expect((await manager.post(`/approvals/profile-changes/${inbox.body.profileChanges[0].id}/approve`)).status).toBe(403);
  });

  it("applies a proposal only after admin approval and rejects duplicate decisions", async () => {
    const admin = await createAdmin();
    const { player, agent } = await createPlayerUser();
    await agent.patch("/me/profile").field("name", "Approved Name").field("contactNo", "0771234567").expect(200);
    const pending = await prisma.profileChangeRequest.findFirstOrThrow({ where: { playerId: player.id, approvalStatus: "PENDING" } });

    expect(await prisma.player.findUniqueOrThrow({ where: { id: player.id } })).toMatchObject({ name: player.name, contactNo: null });
    await admin.post(`/approvals/profile-changes/${pending.id}/approve`).expect(200);
    expect(await prisma.player.findUniqueOrThrow({ where: { id: player.id } })).toMatchObject({ name: "Approved Name", contactNo: "0771234567" });
    expect((await admin.post(`/approvals/profile-changes/${pending.id}/approve`)).status).toBe(409);
    expect((await agent.get("/me/profile")).body.latestProfileChange).toMatchObject({ approvalStatus: "APPROVED" });
  });

  it("does not apply a rejected change and allows a later resubmission", async () => {
    const admin = await createAdmin();
    const { player, agent } = await createPlayerUser();
    await agent.patch("/me/profile").field("name", "Rejected Name").expect(200);
    const pending = await prisma.profileChangeRequest.findFirstOrThrow({ where: { playerId: player.id, approvalStatus: "PENDING" } });
    await admin.post(`/approvals/profile-changes/${pending.id}/reject`).send({ reason: "Use your legal name" }).expect(200);

    expect(await prisma.player.findUniqueOrThrow({ where: { id: player.id } })).toMatchObject({ name: player.name });
    expect((await agent.get("/me/profile")).body.latestProfileChange).toMatchObject({ approvalStatus: "REJECTED", rejectionReason: "Use your legal name" });
    await agent.patch("/me/profile").field("name", "Corrected Name").expect(200);
    expect((await prisma.profileChangeRequest.findMany({ where: { playerId: player.id, approvalStatus: "PENDING" } })).length).toBe(1);
  });

  it("replaces an existing pending proposal rather than queuing stale versions", async () => {
    const { player, agent } = await createPlayerUser();
    await agent.patch("/me/profile").field("name", "First Proposal").expect(200);
    await agent.patch("/me/profile").field("name", "Second Proposal").expect(200);
    expect(await prisma.profileChangeRequest.count({ where: { playerId: player.id, approvalStatus: "PENDING" } })).toBe(1);
    expect((await prisma.profileChangeRequest.findFirstOrThrow({ where: { playerId: player.id, approvalStatus: "PENDING" } })).proposed).toMatchObject({ name: "Second Proposal" });
  });
});
