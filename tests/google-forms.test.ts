import request from "supertest";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../src/app.js";
import { env } from "../src/config/env.js";
import * as forms from "../src/services/google-forms.service.js";
import { createAdmin, createPlayer, createSession, prisma, resetDatabase } from "./helpers.js";

// Never call a real Apps Script deployment from tests.
vi.mock("../src/services/google-forms.service.js", () => ({
  createAttendanceForm: vi.fn(async () => null),
  openAttendanceForm: vi.fn(async () => ({ ok: true })),
  rescheduleAttendanceForm: vi.fn(async () => ({ ok: true })),
  closeAttendanceForm: vi.fn(async () => ({ ok: true })),
}));

const SECRET = "test-google-forms-secret";
env.googleFormsWebhookSecret = SECRET;

beforeEach(async () => {
  vi.clearAllMocks();
  await resetDatabase();
});
afterAll(() => prisma.$disconnect());

let formCounter = 0;
/** A session linked to its own Google Form, starting `startsInMinutes` from now. */
async function sessionWithForm(startsInMinutes: number, durationMinutes = 90) {
  const session = await createSession(startsInMinutes, durationMinutes);
  const googleFormId = `form-${Date.now()}-${formCounter++}`;
  return prisma.session.update({
    where: { id: session.id },
    data: { googleFormId, googleFormUrl: `https://docs.google.com/forms/d/${googleFormId}/viewform` },
  });
}

const submit = (body: Record<string, unknown>, secret = SECRET) =>
  request(app).post("/attendance/google-form-webhook").set("X-Google-Forms-Secret", secret).send(body);

const response = (formId: string, indexNo: string, overrides: Record<string, unknown> = {}) => ({
  formId,
  responseId: `resp-${Math.random()}`,
  indexNo,
  presence: "Present",
  specialNote: "",
  submittedAt: new Date().toISOString(),
  ...overrides,
});

describe("POST /attendance/google-form-webhook", () => {
  it("rejects a request without the shared secret", async () => {
    const session = await sessionWithForm(-10);
    const player = await createPlayer();

    const res = await submit(response(session.googleFormId!, player.indexNo), "wrong-secret-of-same-len");

    expect(res.status).toBe(401);
    expect(await prisma.attendanceRecord.count()).toBe(0);
  });

  it("saves a response as a PENDING record with the reported status and note", async () => {
    const session = await sessionWithForm(-10);
    const player = await createPlayer();

    const res = await submit(response(session.googleFormId!, player.indexNo.toLowerCase(), { presence: "Absent", specialNote: "Exam" }));

    expect(res.status).toBe(201);
    const record = await prisma.attendanceRecord.findUniqueOrThrow({
      where: { sessionId_playerId: { sessionId: session.id, playerId: player.id } },
    });
    expect(record).toMatchObject({ status: "PENDING", reportedPresent: false, specialNote: "Exam" });
  });

  it("treats a repeated delivery of the same response as a duplicate", async () => {
    const session = await sessionWithForm(-10);
    const player = await createPlayer();
    const body = response(session.googleFormId!, player.indexNo);

    await submit(body);
    const res = await submit(body);

    expect(res.status).toBe(201);
    expect(res.body.duplicate).toBe(true);
    expect(await prisma.attendanceRecord.count()).toBe(1);
  });

  it("rejects a response submitted outside the attendance window", async () => {
    const session = await sessionWithForm(60);
    const player = await createPlayer();

    const res = await submit(response(session.googleFormId!, player.indexNo));

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/outside its attendance window/);
  });

  it("rejects an index number that isn't on the active roster", async () => {
    const session = await sessionWithForm(-10);
    const inactive = await createPlayer({ isActive: false });

    expect((await submit(response(session.googleFormId!, "NOPE123"))).status).toBe(400);
    expect((await submit(response(session.googleFormId!, inactive.indexNo))).status).toBe(400);
  });
});

describe("reviewing Google Form responses", () => {
  it("records an approved Absent response as ABSENT", async () => {
    const admin = await createAdmin();
    const session = await sessionWithForm(-10);
    const player = await createPlayer();
    await submit(response(session.googleFormId!, player.indexNo, { presence: "Absent" }));
    const record = await prisma.attendanceRecord.findFirstOrThrow({ where: { sessionId: session.id } });

    const res = await admin.patch(`/attendance/${record.id}`).send({ status: "APPROVED" });

    expect(res.status).toBe(200);
    expect(res.body.status).toBe("ABSENT");
  });

  it("approve-all splits Present and Absent responses", async () => {
    const admin = await createAdmin();
    const session = await sessionWithForm(-10);
    const [here, away] = await Promise.all([createPlayer(), createPlayer()]);
    await submit(response(session.googleFormId!, here.indexNo, { presence: "Present" }));
    await submit(response(session.googleFormId!, away.indexNo, { presence: "Absent" }));

    const res = await admin.post(`/sessions/${session.id}/approve-all`);

    expect(res.status).toBe(200);
    const statusOf = async (playerId: string) =>
      (await prisma.attendanceRecord.findUniqueOrThrow({ where: { sessionId_playerId: { sessionId: session.id, playerId } } })).status;
    expect(await statusOf(here.id)).toBe("APPROVED");
    expect(await statusOf(away.id)).toBe("ABSENT");
  });
});

describe("GET /attendance/form-access/:sessionId", () => {
  it("keeps the form URL hidden before the window opens", async () => {
    const session = await sessionWithForm(60);

    const res = await request(app).get(`/attendance/form-access/${session.id}`);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ available: false, ended: false });
    expect(res.body.url).toBeUndefined();
    expect(forms.openAttendanceForm).not.toHaveBeenCalled();
  });

  it("opens the form once and then serves the URL without calling Apps Script again", async () => {
    const session = await sessionWithForm(-10);

    const first = await request(app).get(`/attendance/form-access/${session.id}`);
    const second = await request(app).get(`/attendance/form-access/${session.id}`);

    expect(first.body).toEqual({ available: true, url: session.googleFormUrl });
    expect(second.body).toEqual({ available: true, url: session.googleFormUrl });
    expect(forms.openAttendanceForm).toHaveBeenCalledTimes(1);
  });

  it("reports the form as closed after the window", async () => {
    const session = await sessionWithForm(-120, 90);

    const res = await request(app).get(`/attendance/form-access/${session.id}`);

    expect(res.body).toMatchObject({ available: false, ended: true });
  });
});

describe("editing a session with a Google Form", () => {
  it("rolls back the session change when the form can't be rescheduled", async () => {
    const admin = await createAdmin();
    const session = await sessionWithForm(60);
    vi.mocked(forms.rescheduleAttendanceForm).mockRejectedValueOnce(new Error("Apps Script unavailable"));
    const newEnd = new Date(session.endTime.getTime() + 30 * 60 * 1000);

    const res = await admin.patch(`/sessions/${session.id}`).send({ endTime: newEnd.toISOString() });

    expect(res.status).toBe(500);
    const after = await prisma.session.findUniqueOrThrow({ where: { id: session.id } });
    expect(after.endTime).toEqual(session.endTime);
  });

  it("reschedules the form with the new times", async () => {
    const admin = await createAdmin();
    const session = await sessionWithForm(60);
    const newEnd = new Date(session.endTime.getTime() + 30 * 60 * 1000);

    const res = await admin.patch(`/sessions/${session.id}`).send({ endTime: newEnd.toISOString() });

    expect(res.status).toBe(200);
    expect(forms.rescheduleAttendanceForm).toHaveBeenCalledWith(
      expect.objectContaining({ formId: session.googleFormId, endTime: newEnd }),
    );
  });
});
