import QRCode from "qrcode";
import { env } from "../config/env.js";
import type { AttendanceStatus, Session, SessionStatus, SessionType } from "../generated/prisma/client.js";
import { type Actor, batchKey, inBatch, managerScope, sameBatch } from "../lib/batch-scope.js";
import { badRequest, conflict, forbidden, HttpError, notFound } from "../lib/http-error.js";
import { prisma } from "../lib/prisma.js";
import { attendanceWindow, isPastScanWindow, isWithinScanWindow, signQrToken, verifyQrToken } from "../lib/qr-token.js";
import { notifySessionChange } from "./notification.service.js";
import { closeAttendanceForm, createAttendanceForm, openAttendanceForm, rescheduleAttendanceForm } from "./google-forms.service.js";

export interface SessionInput {
  date: Date;
  startTime: Date;
  endTime: Date;
  type: SessionType;
}

/**
 * Stored status plus the clock: a SCHEDULED/ACTIVE session is shown as ACTIVE inside its scan window
 * and as ENDED once the window has passed, even if an admin never pressed "End session".
 */
export function effectiveStatus(session: Pick<Session, "status" | "startTime" | "endTime">, now = new Date()): SessionStatus {
  if (session.status === "ENDED" || session.status === "FINALIZED") return session.status;
  if (isPastScanWindow(session, now)) return "ENDED";
  if (isWithinScanWindow(session, now)) return "ACTIVE";
  return session.status;
}

async function getSessionOrThrow(id: string) {
  const session = await prisma.session.findUnique({ where: { id } });
  if (!session) throw notFound("Session");
  return session;
}

/** Check-in, QR codes, ending and finalizing only apply to sessions an admin has approved. */
function assertApproved(session: Pick<Session, "approvalStatus">) {
  if (session.approvalStatus !== "APPROVED") throw conflict("This session is waiting for admin approval");
}

/** A session that only exists as a manager's request is readable by an admin or the manager who asked. */
function canSeeRequest(session: Pick<Session, "approvalStatus" | "createdById">, actor?: Actor) {
  return session.approvalStatus === "APPROVED" || actor?.role === "ADMIN" || session.createdById === actor?.id;
}

/** A manager may only change their own request while it isn't approved; editing a rejected one resubmits it. */
export function assertCanChangeRequest(item: { approvalStatus: string; createdById: string | null }, actor: Actor, what: string) {
  if (actor.role === "ADMIN") return;
  if (item.createdById !== actor.id) throw forbidden(`You can only change a ${what} you requested`);
  if (item.approvalStatus === "APPROVED") throw forbidden(`Only an admin can change an approved ${what}`);
}

type Counts = Record<AttendanceStatus, number>;
const emptyCounts = (): Counts => ({ PENDING: 0, APPROVED: 0, REJECTED: 0, ABSENT: 0 });

async function countsBySession(sessionIds: string[]) {
  const groups = await prisma.attendanceRecord.groupBy({
    by: ["sessionId", "status"],
    where: { sessionId: { in: sessionIds } },
    _count: { _all: true },
  });
  const map = new Map<string, Counts>();
  for (const g of groups) {
    const counts = map.get(g.sessionId) ?? emptyCounts();
    counts[g.status] = g._count._all;
    map.set(g.sessionId, counts);
  }
  return map;
}

function toDto(session: Session, counts: Counts = emptyCounts()) {
  const { qrToken: _qrToken, googleFormId: _googleFormId, googleFormUrl: _googleFormUrl, ...rest } = session;
  const total = counts.PENDING + counts.APPROVED + counts.REJECTED + counts.ABSENT;
  return {
    ...rest,
    status: effectiveStatus(session),
    counts,
    // Only meaningful once finalized (every eligible player then has a record).
    attendancePercent: session.status === "FINALIZED" && total > 0 ? Math.round((counts.APPROVED / total) * 1000) / 10 : null,
  };
}

/** Approved sessions only; manager requests are listed by the approvals service. */
export async function listSessions(opts: { limit: number; status?: SessionStatus }) {
  const sessions = await prisma.session.findMany({
    where: { approvalStatus: "APPROVED", ...(opts.status ? { status: opts.status } : {}) },
    orderBy: { startTime: "desc" },
    take: opts.limit,
  });
  const counts = await countsBySession(sessions.map((s) => s.id));
  return sessions.map((s) => toDto(s, counts.get(s.id)));
}

export async function getSession(id: string, actor?: Actor) {
  const session = await getSessionOrThrow(id);
  if (actor && !canSeeRequest(session, actor)) throw notFound("Session");
  const counts = await countsBySession([id]);
  return toDto(session, counts.get(id));
}

/**
 * Admins create live sessions and players are notified. A manager's session is a request: it stays
 * PENDING, hidden from players, until an admin approves it.
 */
export async function createSession(input: SessionInput, actor: Actor) {
  if (input.endTime <= input.startTime) throw badRequest("End time must be after start time");
  const approved = actor.role === "ADMIN";
  if (!approved) await managerScope(actor);

  const session = await prisma.$transaction(async (tx) => {
    const created = await tx.session.create({
      data: { ...input, createdById: actor.id, approvalStatus: approved ? "APPROVED" : "PENDING" },
    });
    if (approved) await notifySessionChange(tx, "SESSION_CREATED", created);
    return tx.session.update({ where: { id: created.id }, data: { qrToken: signQrToken(created.id, created.endTime) } });
  });
  return toDto(session);
}

export async function updateSession(id: string, input: Partial<SessionInput>, actor: Actor) {
  const current = await getSessionOrThrow(id);
  assertCanChangeRequest(current, actor, "session");
  if (current.status === "FINALIZED") throw conflict("Finalized sessions cannot be edited");
  const resubmit = actor.role !== "ADMIN" && current.approvalStatus === "REJECTED";

  const startTime = input.startTime ?? current.startTime;
  const endTime = input.endTime ?? current.endTime;
  if (endTime <= startTime) throw badRequest("End time must be after start time");

  // The Google Form is rescheduled inside the transaction, so a failed Apps Script call rolls back
  // the database change and a failed database write never leaves the form on a different schedule.
  await prisma.$transaction(async (tx) => {
    // Re-sign so the QR expires with the new end time; previously shared QR codes stop working.
    const updated = await tx.session.update({
      where: { id },
      data: {
        ...input,
        qrToken: input.endTime ? signQrToken(id, endTime) : undefined,
        ...(resubmit ? { approvalStatus: "PENDING" as const, rejectionReason: null, approvalReviewedAt: null, approvalReviewedById: null } : {}),
      },
    });
    const changed = updated.type !== current.type || +updated.startTime !== +current.startTime || +updated.endTime !== +current.endTime;
    if (changed && updated.approvalStatus === "APPROVED") await notifySessionChange(tx, "SESSION_UPDATED", updated);
    if (current.googleFormId) {
      openedForms.delete(current.googleFormId);
      await rescheduleAttendanceForm({ formId: current.googleFormId, sessionId: current.id, startTime, endTime });
    }
  }, { timeout: APPS_SCRIPT_TX_TIMEOUT_MS });
  return getSession(id, actor);
}

/** Admin approves a manager's session request: it goes live and players are notified. */
export async function approveSession(id: string, admin: Actor) {
  const session = await getSessionOrThrow(id);
  if (session.approvalStatus === "APPROVED") throw conflict("This session is already approved");
  await prisma.$transaction(async (tx) => {
    const approved = await tx.session.update({
      where: { id },
      data: { approvalStatus: "APPROVED", rejectionReason: null, approvalReviewedAt: new Date(), approvalReviewedById: admin.id },
    });
    await notifySessionChange(tx, "SESSION_CREATED", approved);
  });
  return getSession(id);
}

/** Admin turns down a manager's request; it stays visible to the manager with the reason. */
export async function rejectSession(id: string, reason: string, admin: Actor) {
  const session = await getSessionOrThrow(id);
  if (session.approvalStatus !== "PENDING") throw conflict("Only pending session requests can be rejected");
  await prisma.session.update({
    where: { id },
    data: { approvalStatus: "REJECTED", rejectionReason: reason, approvalReviewedAt: new Date(), approvalReviewedById: admin.id },
  });
  return getSession(id, admin);
}

/** Apps Script calls can take several seconds, longer than Prisma's default 5s transaction timeout. */
const APPS_SCRIPT_TX_TIMEOUT_MS = 30_000;

/**
 * Forms this process has already opened for responses. The public gate is unauthenticated, so without this
 * every page load would make an outbound Apps Script call. Rescheduling or closing a form removes its entry.
 */
const openedForms = new Map<string, Promise<unknown>>();

function ensureFormOpen(formId: string) {
  let pending = openedForms.get(formId);
  if (!pending) {
    pending = openAttendanceForm(formId).catch((error: unknown) => {
      openedForms.delete(formId);
      throw error;
    });
    openedForms.set(formId, pending);
  }
  return pending;
}

export async function deleteSession(id: string, actor: Actor) {
  const session = await getSessionOrThrow(id);
  assertCanChangeRequest(session, actor, "session");
  await prisma.$transaction(async (tx) => {
    await tx.session.delete({ where: { id } });
    // Players never heard about a request, so only a live session's cancellation is announced.
    if (session.approvalStatus === "APPROVED") await notifySessionChange(tx, "SESSION_CANCELLED", session);
    if (session.googleFormId) {
      openedForms.delete(session.googleFormId);
      await closeAttendanceForm(session.googleFormId);
    }
  }, { timeout: APPS_SCRIPT_TX_TIMEOUT_MS });
}

export async function getSessionQr(id: string) {
  let session = await getSessionOrThrow(id);
  assertApproved(session);
  const qrToken = session.qrToken;
  if (!qrToken) throw conflict("This session has no QR code");

  if (!session.googleFormId) {
    const form = await createAttendanceForm({ sessionId: session.id, startTime: session.startTime, endTime: session.endTime });
    if (form?.formId && form.responderUrl) {
      session = await prisma.session.update({ where: { id }, data: { googleFormId: form.formId, googleFormUrl: form.responderUrl } });
    }
  }

  const url = session.googleFormUrl
    ? `${env.clientUrl}/attendance-form/${session.id}`
    : `${env.clientUrl}/attend/${session.id}?t=${encodeURIComponent(qrToken)}`;
  const [pngDataUrl, svg] = await Promise.all([
    QRCode.toDataURL(url, { width: 1024, margin: 2, errorCorrectionLevel: "M" }),
    QRCode.toString(url, { type: "svg", margin: 2, errorCorrectionLevel: "M" }),
  ]);
  return { url, pngDataUrl, svg, status: effectiveStatus(session), startTime: session.startTime, endTime: session.endTime };
}

/** Public gate used by QR/link landing page; do not reveal Google's responder URL until the window opens. */
export async function getGoogleFormAccess(sessionId: string) {
  const approval = await prisma.session.findUnique({ where: { id: sessionId }, select: { approvalStatus: true } });
  if (approval && approval.approvalStatus !== "APPROVED") throw notFound("Session");
  const session = await prisma.session.findUnique({ where: { id: sessionId }, select: { googleFormId: true, googleFormUrl: true, startTime: true, endTime: true, type: true } });
  if (!session?.googleFormUrl) throw notFound("Session attendance form");
  const { opensAt, closesAt } = attendanceWindow(session);
  const now = Date.now();
  if (now < opensAt.getTime()) return { available: false, ended: false, opensAt, closesAt, type: session.type, startTime: session.startTime, endTime: session.endTime };
  if (now > closesAt.getTime()) return { available: false, ended: true, opensAt, closesAt, type: session.type, startTime: session.startTime, endTime: session.endTime };
  if (session.googleFormId) await ensureFormOpen(session.googleFormId);
  return { available: true, url: session.googleFormUrl };
}

export async function endSession(id: string) {
  const session = await getSessionOrThrow(id);
  assertApproved(session);
  if (session.status === "FINALIZED") throw conflict("Session is already finalized");
  await prisma.session.update({ where: { id }, data: { status: "ENDED" } });
  return getSession(id);
}

type Reviewer = Actor;

/** Admins review every record; a confirmed manager only the players in their own batch. */
const reviewScope = managerScope;

export async function listSessionAttendance(id: string, reviewer: Reviewer) {
  const scope = await reviewScope(reviewer);
  const session = await getSession(id, reviewer);
  const records = await prisma.attendanceRecord.findMany({
    where: { sessionId: id, player: scope ? inBatch(scope.batch) : undefined },
    orderBy: [{ scannedAt: { sort: "asc", nulls: "last" } }],
    select: {
      id: true,
      status: true,
      reportedPresent: true,
      specialNote: true,
      googleFormResponseId: true,
      scannedAt: true,
      reviewedAt: true,
      reviewedBy: { select: { id: true, email: true } },
      player: { select: { id: true, name: true, jerseyNumber: true, profilePicUrl: true, batch: true, position: true } },
    },
  });
  if (!scope) return { session, records, batch: null };

  // Managers see their batch only, so the counts cover their batch too.
  const counts = emptyCounts();
  for (const r of records) counts[r.status]++;
  return { session: { ...session, counts }, records, batch: scope.batch };
}

/** Admin adds or corrects a record by hand (e.g. a player without their phone). */
export async function setPlayerAttendance(sessionId: string, playerId: string, status: AttendanceStatus, reviewerId: string) {
  await getSessionOrThrow(sessionId);
  const player = await prisma.player.findUnique({ where: { id: playerId }, select: { id: true } });
  if (!player) throw notFound("Player");

  const reviewed = { status, reviewedAt: new Date(), reviewedById: reviewerId };
  return prisma.attendanceRecord.upsert({
    where: { sessionId_playerId: { sessionId, playerId } },
    create: { sessionId, playerId, ...reviewed },
    update: reviewed,
  });
}

export async function reviewAttendance(recordId: string, status: "APPROVED" | "REJECTED" | "ABSENT", reviewer: Reviewer) {
  const scope = await reviewScope(reviewer);
  const submitted = await prisma.attendanceRecord.findUnique({ where: { id: recordId }, select: { reportedPresent: true, sessionId: true } });
  if (!submitted) throw notFound("Attendance record");
  if (scope) {
    const record = await prisma.attendanceRecord.findUnique({
      where: { id: recordId },
      select: { playerId: true, reportedPresent: true, player: { select: { batch: true } }, session: { select: { status: true } } },
    });
    if (!record) throw notFound("Attendance record");
    if (record.playerId === scope.playerId) throw forbidden("You can't review your own attendance");
    if (!sameBatch(record.player.batch, scope.batch)) throw forbidden(`You can only review players from batch ${scope.batch}`);
    if (record.session.status === "FINALIZED") throw forbidden("Only an admin can change attendance in a finalized session");
    const list = await prisma.batchAttendanceList.findUnique({
      where: { sessionId_batchKey: { sessionId: submitted.sessionId, batchKey: batchKey(scope.batch) } },
      select: { status: true },
    });
    if (list && list.status !== "REJECTED") {
      throw forbidden(`The batch ${scope.batch} list has been sent to the admin, so it can no longer be changed`);
    }
  }

  return prisma.attendanceRecord.update({
    where: { id: recordId },
    data: { status: status === "APPROVED" && submitted.reportedPresent === false ? "ABSENT" : status, reviewedAt: new Date(), reviewedById: reviewer.id },
    select: { id: true, status: true, reviewedAt: true, sessionId: true },
  });
}

export async function approveAllPending(sessionId: string, reviewerId: string) {
  await getSessionOrThrow(sessionId);
  const reviewed = { reviewedAt: new Date(), reviewedById: reviewerId };
  const [present, absent] = await prisma.$transaction([
    prisma.attendanceRecord.updateMany({
      where: { sessionId, status: "PENDING", OR: [{ reportedPresent: true }, { reportedPresent: null }] },
      data: { ...reviewed, status: "APPROVED" },
    }),
    prisma.attendanceRecord.updateMany({
      where: { sessionId, status: "PENDING", reportedPresent: false },
      data: { ...reviewed, status: "ABSENT" },
    }),
  ]);
  return { approved: present.count + absent.count };
}

/** Marks every eligible active player without a record ABSENT and locks the session into the stats. */
export async function finalizeSession(id: string) {
  const session = await getSessionOrThrow(id);
  assertApproved(session);
  const status = effectiveStatus(session);
  if (status === "FINALIZED") throw conflict("Session is already finalized");
  if (status !== "ENDED") throw conflict("End the session before finalizing it");

  const pending = await prisma.attendanceRecord.count({ where: { sessionId: id, status: "PENDING" } });
  if (pending > 0) throw conflict(`${pending} record${pending === 1 ? " is" : "s are"} still pending review`);

  const absentees = await prisma.player.findMany({
    where: { isActive: true, joinedAt: { lte: session.endTime }, attendanceRecords: { none: { sessionId: id } } },
    select: { id: true },
  });

  await prisma.$transaction([
    prisma.attendanceRecord.createMany({
      data: absentees.map((p) => ({ sessionId: id, playerId: p.id, status: "ABSENT" as const })),
      skipDuplicates: true,
    }),
    prisma.session.update({ where: { id }, data: { status: "FINALIZED" } }),
  ]);
  return getSession(id);
}

type CheckInUser = { playerId: string | null; playerConfirmedAt: Date | null };

/**
 * Validates a scanned QR token and works out whether this user can check in.
 * An invalid token throws; every other problem is returned as `blocked` so the scan page can still show the session.
 */
async function checkInState(user: CheckInUser, sessionId: string, token: string) {
  if (env.googleFormsScriptUrl) throw badRequest("Use this session's Google Form to submit attendance");
  const session = await prisma.session.findUnique({ where: { id: sessionId } });
  if (!session || session.approvalStatus !== "APPROVED" || !session.qrToken || token !== session.qrToken || !verifyQrToken(token, sessionId)) {
    throw badRequest("This QR code is invalid or has expired");
  }

  const player = user.playerId
    ? await prisma.player.findUnique({ where: { id: user.playerId }, select: { id: true, isActive: true, name: true } })
    : null;
  const record = player
    ? await prisma.attendanceRecord.findUnique({
        where: { sessionId_playerId: { sessionId, playerId: player.id } },
        select: { id: true, status: true, scannedAt: true, reportedPresent: true },
      })
    : null;

  const status = effectiveStatus(session);
  let blocked: { status: 400 | 409; message: string } | null = null;
  if (record) {
    const message = record.reportedPresent === false ? "You have already marked yourself absent for this session" : "You have already checked in to this session";
    blocked = { status: 409, message };
  }
  else if (status === "ENDED" || status === "FINALIZED") blocked = { status: 409, message: "This session has ended" };
  else if (status !== "ACTIVE") blocked = { status: 409, message: "Check-in for this session hasn't opened yet" };
  else if (!player) blocked = { status: 400, message: "Your account is not linked to a player" };
  else if (!user.playerConfirmedAt) blocked = { status: 400, message: "Your account is waiting for admin confirmation" };
  else if (!player.isActive) blocked = { status: 400, message: "Your player profile is inactive" };

  return {
    session: { id: session.id, type: session.type, status, startTime: session.startTime, endTime: session.endTime },
    player: player ? { name: player.name } : null,
    record,
    blocked,
  };
}

/** What the scan page shows before the player confirms. */
export async function getCheckInPreview(user: CheckInUser, sessionId: string, token: string) {
  const { session, player, record, blocked } = await checkInState(user, sessionId, token);
  return { session, player, record, canCheckIn: !blocked, reason: blocked?.message ?? null };
}

/** Player confirms participation, or reports being absent, from the QR page. The record waits for approval either way. */
export async function attend(user: CheckInUser, sessionId: string, token: string, present: boolean) {
  const { session, player, blocked } = await checkInState(user, sessionId, token);
  if (blocked) throw new HttpError(blocked.status, blocked.message);

  const [record] = await prisma.$transaction([
    prisma.attendanceRecord.create({
      data: { sessionId, playerId: user.playerId!, status: "PENDING", reportedPresent: present, scannedAt: new Date() },
      select: { id: true, status: true, scannedAt: true, reportedPresent: true },
    }),
    prisma.session.updateMany({ where: { id: sessionId, status: "SCHEDULED" }, data: { status: "ACTIVE" } }),
  ]);
  return { record, session, player: { name: player!.name } };
}

/** Persists an authenticated Apps Script form submission as a manager-reviewable pending record. */
export async function importGoogleFormAttendance(input: {
  formId: string; responseId: string; indexNo: string; presence: "Present" | "Absent"; specialNote: string; submittedAt: Date;
}) {
  const prior = await prisma.attendanceRecord.findUnique({ where: { googleFormResponseId: input.responseId }, select: { id: true, status: true } });
  if (prior) return { duplicate: true, record: prior };

  const session = await prisma.session.findUnique({ where: { googleFormId: input.formId } });
  if (!session) throw notFound("Google Form session");
  const { opensAt, closesAt } = attendanceWindow(session);
  if (input.submittedAt < opensAt || input.submittedAt > closesAt) {
    throw badRequest("This session form was submitted outside its attendance window");
  }

  const player = await prisma.player.findUnique({ where: { indexNo: input.indexNo }, select: { id: true, isActive: true } });
  if (!player?.isActive) throw badRequest("No active player has that index number");

  const existing = await prisma.attendanceRecord.findUnique({ where: { sessionId_playerId: { sessionId: session.id, playerId: player.id } }, select: { id: true } });
  if (existing) throw conflict("Attendance has already been submitted for this player and session");

  const record = await prisma.attendanceRecord.create({
    data: {
      sessionId: session.id,
      playerId: player.id,
      status: "PENDING",
      reportedPresent: input.presence === "Present",
      specialNote: input.specialNote || null,
      googleFormResponseId: input.responseId,
      scannedAt: input.submittedAt,
    },
    select: { id: true, status: true },
  });
  return { duplicate: false, record };
}
