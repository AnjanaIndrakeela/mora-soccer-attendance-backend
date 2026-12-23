import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import app from "../src/app.js";
import { createAdmin, createPlayer, createPlayerUser, PHOTO, prisma, resetDatabase, sendSignup, signupProfile } from "./helpers.js";

beforeEach(resetDatabase);

const edits = { name: "New Name", jerseyNumber: "11", position: "GK", heightCm: "181", weightKg: "74", birthday: "2002-01-05", department: "CSE", faculty: "Engineering", contactNo: "0771234567" };
const saved = { ...edits, jerseyNumber: 11, heightCm: 181, weightKg: 74, birthday: "2002-01-05T00:00:00.000Z" };

describe("PATCH /me/profile", () => {
  it("lets players, managers and admins edit their own details and photo", async () => {
    const admin = await createAdmin();
    const adminPlayer = await createPlayer();
    await admin.put("/me/player").send({ playerId: adminPlayer.id }).expect(204);
    const agents = [admin, (await createPlayerUser()).agent, (await createPlayerUser({ role: "MANAGER", batch: "22" })).agent];

    for (const agent of agents) {
      const req = agent.patch("/me/profile");
      for (const [key, value] of Object.entries(edits)) req.field(key, value);
      const res = await req.attach("profilePic", PHOTO, { filename: "me.png", contentType: "image/png" });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ ...saved, positions: [{ position: "GK", isPrimary: true }] });
      expect(res.body.profilePicUrl).toMatch(/^data:image\/png/);
      expect((await agent.get("/auth/me")).body.user.player.name).toBe("New Name");
    }
  });

  it("changes only the fields sent, and never the index number, batch or status", async () => {
    const { player, agent } = await createPlayerUser({ role: "MANAGER", batch: "22" });
    await agent.patch("/me/profile").field("contactNo", "0771234567").field("batch", "23").field("indexNo", "HACK").field("isActive", "false").expect(200);
    expect(await prisma.player.findUniqueOrThrow({ where: { id: player.id } })).toMatchObject({
      name: player.name, contactNo: "0771234567", batch: "22", indexNo: player.indexNo, isActive: true,
    });
  });

  it("keeps other playing positions when the main one changes", async () => {
    const { player, agent } = await createPlayerUser();
    await prisma.playerPosition.createMany({ data: [{ playerId: player.id, position: "ST", isPrimary: true }, { playerId: player.id, position: "LW" }] });
    const res = await agent.patch("/me/profile").field("position", "AM").expect(200);
    expect(res.body.positions).toEqual([{ position: "AM", isPrimary: true }, { position: "LW", isPrimary: false }]);
  });

  it("lets a pending sign-up fix the entry it created, but not one an admin added", async () => {
    await prisma.player.create({ data: { name: "Admin Added", indexNo: "220007G" } });
    for (const [indexNo, status] of [["220006F", 200], ["220007G", 403]] as const) {
      const agent = request.agent(app);
      await sendSignup(agent.post("/auth/register"), { email: `${indexNo.toLowerCase()}@test.lk`, password: "password123", ...signupProfile(indexNo) }).expect(201);
      expect((await agent.get("/me/profile")).body.canEdit).toBe(status === 200);
      expect((await agent.patch("/me/profile").field("name", "Fixed")).status).toBe(status);
    }
    expect((await prisma.player.findUniqueOrThrow({ where: { indexNo: "220007G" } })).name).toBe("Admin Added");
  });

  it("rejects bad values, accounts without a profile and signed-out requests", async () => {
    const { agent } = await createPlayerUser();
    expect((await agent.patch("/me/profile").field("name", " ")).status).toBe(400);
    expect((await agent.patch("/me/profile").field("birthday", "2999-01-01")).status).toBe(400);
    expect((await (await createAdmin()).patch("/me/profile").field("name", "X")).status).toBe(403);
    expect((await request(app).patch("/me/profile").field("name", "X")).status).toBe(401);
  });
});

describe("logout", () => {
  it("ends the session for every role", async () => {
    const agents = [await createAdmin(), (await createPlayerUser()).agent, (await createPlayerUser({ role: "MANAGER", batch: "22" })).agent];
    for (const agent of agents) {
      await agent.get("/auth/me").expect(200);
      await agent.post("/auth/logout").expect(204);
      await agent.get("/auth/me").expect(401);
    }
  });
});
