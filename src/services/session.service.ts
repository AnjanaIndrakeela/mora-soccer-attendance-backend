import QRCode from "qrcode";
import { env } from "../config/env.js";
import type { AttendanceStatus, Role, Session, SessionStatus, SessionType } from "../generated/prisma/client.js";
import { badRequest, conflict, forbidden, HttpError, notFound } from "../lib/http-error.js";
import { prisma } from "../lib/prisma.js";
import { isPastScanWindow, isWithinScanWindow, signQrToken, verifyQrToken } from "../lib/qr-token.js";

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
  const { qrToken: _qrToken, ...rest } = session;
  const total = counts.PENDING + counts.APPROVED + counts.REJECTED + counts.ABSENT;
  return {
    ...rest,
    status: effectiveStatus(session),
    counts,
    // Only meaningful once finalized (every eligible player then has a record).
    attendancePercent: session.status === "FINALIZED" && total > 0 ? Math.round((counts.APPROVED / total) * 1000) / 10 : null,
  };
}

export async function listSessions(opts: { limit: number; status?: SessionStatus }) {
  const sessions = await prisma.session.findMany({
    where: opts.status ? { status: opts.status } : undefined,
    orderBy: { startTime: "desc" },
    take: opts.limit,
  });
  const counts = await countsBySession(sessions.map((s) => s.id));
  return sessions.map((s) => toDto(s, counts.get(s.id)));
}

export async function getSession(id: string) {
  const session = await getSessionOrThrow(id);
  const counts = await countsBySession([id]);
  return toDto(session, counts.get(id));
}

export async function createSession(input: SessionInput, createdById: string) {
  if (input.endTime <= input.startTime) throw badRequest("End time must be after start time");

  const session = await prisma.$transaction(async (tx) => {
    const created = await tx.session.create({ data: { ...input, createdById } });
    return tx.session.update({ where: { id: created.id }, data: { qrToken: signQrToken(created.id, created.endTime) } });
  });
  return toDto(session);
}

export async function updateSession(id: string, input: Partial<SessionInput>) {
  const current = await getSessionOrThrow(id);
  if (current.status === "FINALIZED") throw conflict("Finalized sessions cannot be edited");

  const startTime = input.startTime ?? current.startTime;
  const endTime = input.endTime ?? current.endTime;
  if (endTime <= startTime) throw badRequest("End time must be after start time");

  // Re-sign so the QR expires with the new end time; previously shared QR codes stop working.
  const session = await prisma.session.update({
    where: { id },
    data: { ...input, qrToken: input.endTime ? signQrToken(id, endTime) : undefined },
  });
  return getSession(session.id);
}

export async function deleteSession(id: string) {
  await prisma.session.delete({ where: { id } });
}

export async function getSessionQr(id: string) {
  const session = await getSessionOrThrow(id);
  if (!session.qrToken) throw conflict("This session has no QR code");

  const url = `${env.clientUrl}/attend/${session.id}?t=${encodeURIComponent(session.qrToken)}`;
  const [pngDataUrl, svg] = await Promise.all([
    QRCode.toDataURL(url, { width: 1024, margin: 2, errorCorrectionLevel: "M" }),
    QRCode.toString(url, { type: "svg", margin: 2, errorCorrectionLevel: "M" }),
  ]);
  return { url, pngDataUrl, svg, status: effectiveStatus(session), startTime: session.startTime, endTime: session.endTime };
}

export async function endSession(id: string) {
  const session = await getSessionOrThrow(id);
  if (session.status === "FINALIZED") throw conflict("Session is already finalized");
  await prisma.session.update({ where: { id }, data: { status: "ENDED" } });
  return getSession(id);
}

type Reviewer = { id: string; role: Role; playerId: string | null; playerConfirmedAt: Date | null };

/**
 * Which records a reviewer may see and review: admins get everything (null), a confirmed manager only
 * the players in their own batch. Batches are free text, so they are compared case-insensitively.
 */
async function reviewScope(reviewer: Reviewer) {
  if (reviewer.role === "ADMIN") return null;
  if (reviewer.role !== "MANAGER") throw forbidden();
  if (!reviewer.playerId || !reviewer.playerConfirmedAt) throw forbidden("Your manager account is waiting for admin approval");

  const player = await prisma.player.findUnique({ where: { id: reviewer.playerId }, select: { batch: true, isActive: true } });
  if (!player?.isActive) throw forbidden("Your player profile is inactive");
  if (!player.batch) throw forbidden("Your roster entry has no batch. Ask an admin to set it.");
  return { batch: player.batch, playerId: reviewer.playerId };
}

const sameBatch = (a: string | null, b: string) => a?.trim().toLowerCase() === b.trim().toLowerCase();

export async function listSessionAttendance(id: string, reviewer: Reviewer) {
  const scope = await reviewScope(reviewer);
  const session = await getSession(id);
  const records = await prisma.attendanceRecord.findMany({
    where: { sessionId: id, player: scope ? { batch: { equals: scope.batch.trim(), mode: "insensitive" } } : undefined },
    orderBy: [{ scannedAt: { sort: "asc", nulls: "last" } }],
    select: {
      id: true,
      status: true,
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
  if (scope) {
    const record = await prisma.attendanceRecord.findUnique({
      where: { id: recordId },
      select: { playerId: true, player: { select: { batch: true } }, session: { select: { status: true } } },
    });
    if (!record) throw notFound("Attendance record");
    if (record.playerId === scope.playerId) throw forbidden("You can't review your own attendance");
    if (!sameBatch(record.player.batch, scope.batch)) throw forbidden(`You can only review players from batch ${scope.batch}`);
    if (record.session.status === "FINALIZED") throw forbidden("Only an admin can change attendance in a finalized session");
  }

  return prisma.attendanceRecord.update({
    where: { id: recordId },
    data: { status, reviewedAt: new Date(), reviewedById: reviewer.id },
    select: { id: true, status: true, reviewedAt: true, sessionId: true },
  });
}

export async function approveAllPending(sessionId: string, reviewerId: string) {
  await getSessionOrThrow(sessionId);
  const { count } = await prisma.attendanceRecord.updateMany({
    where: { sessionId, status: "PENDING" },
    data: { status: "APPROVED", reviewedAt: new Date(), reviewedById: reviewerId },
  });
  return { approved: count };
}

/** Marks every eligible active player without a record ABSENT and locks the session into the stats. */
export async function finalizeSession(id: string) {
  const session = await getSessionOrThrow(id);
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
  const session = await prisma.session.findUnique({ where: { id: sessionId } });
  if (!session || !session.qrToken || token !== session.qrToken || !verifyQrToken(token, sessionId)) {
    throw badRequest("This QR code is invalid or has expired");
  }

  const player = user.playerId
    ? await prisma.player.findUnique({ where: { id: user.playerId }, select: { id: true, isActive: true, name: true } })
    : null;
  const record = player
    ? await prisma.attendanceRecord.findUnique({
        where: { sessionId_playerId: { sessionId, playerId: player.id } },
        select: { id: true, status: true, scannedAt: true },
      })
    : null;

  const status = effectiveStatus(session);
  let blocked: { status: 400 | 409; message: string } | null = null;
  if (record) blocked = { status: 409, message: "You have already checked in to this session" };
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

/** Player confirms participation after scanning the QR code. The record waits for admin approval. */
export async function attend(user: CheckInUser, sessionId: string, token: string) {
  const { session, player, blocked } = await checkInState(user, sessionId, token);
  if (blocked) throw new HttpError(blocked.status, blocked.message);

  const [record] = await prisma.$transaction([
    prisma.attendanceRecord.create({
      data: { sessionId, playerId: user.playerId!, status: "PENDING", scannedAt: new Date() },
      select: { id: true, status: true, scannedAt: true },
    }),
    prisma.session.updateMany({ where: { id: sessionId, status: "SCHEDULED" }, data: { status: "ACTIVE" } }),
  ]);
  return { record, session, player: { name: player!.name } };
}
