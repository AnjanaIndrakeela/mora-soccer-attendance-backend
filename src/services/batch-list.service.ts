import type { AttendanceStatus } from "../generated/prisma/client.js";
import { type Actor, batchKey, managerScope } from "../lib/batch-scope.js";
import { badRequest, conflict, notFound } from "../lib/http-error.js";
import { prisma } from "../lib/prisma.js";
import { effectiveStatus, finalizeSession } from "./session.service.js";

/**
 * Batch attendance lists: a manager reviews their batch's check-ins, then sends the list to the admin.
 * Approving it marks the batch's no-shows absent; once every batch is approved the session finalizes.
 */

type Counts = Record<AttendanceStatus, number> & { noRecord: number; players: number };
const emptyCounts = (): Counts => ({ PENDING: 0, APPROVED: 0, REJECTED: 0, ABSENT: 0, noRecord: 0, players: 0 });

async function approvedSessionOrThrow(sessionId: string) {
  const session = await prisma.session.findUnique({ where: { id: sessionId } });
  if (!session) throw notFound("Session");
  if (session.approvalStatus !== "APPROVED") throw conflict("This session is waiting for admin approval");
  return session;
}

/**
 * Every batch with players who count for this session (active and joined before it ended, or with a record),
 * with how their attendance stands and their list's status. Players without a batch are grouped under null.
 */
async function batchOverview(sessionId: string, endTime: Date) {
  const [players, lists] = await Promise.all([
    prisma.player.findMany({
      where: { OR: [{ isActive: true, joinedAt: { lte: endTime } }, { attendanceRecords: { some: { sessionId } } }] },
      select: { batch: true, attendanceRecords: { where: { sessionId }, select: { status: true } } },
    }),
    prisma.batchAttendanceList.findMany({
      where: { sessionId },
      include: { submittedBy: { select: { id: true, email: true } }, reviewedBy: { select: { id: true, email: true } } },
    }),
  ]);

  const batches = new Map<string | null, { batch: string | null; counts: Counts }>();
  for (const p of players) {
    const key = p.batch?.trim() ? batchKey(p.batch) : null;
    const entry = batches.get(key) ?? { batch: p.batch?.trim() || null, counts: emptyCounts() };
    entry.counts.players++;
    const status = p.attendanceRecords[0]?.status;
    if (status) entry.counts[status]++;
    else entry.counts.noRecord++;
    batches.set(key, entry);
  }
  const listByKey = new Map(lists.map((l) => [l.batchKey, l]));
  return [...batches.entries()]
    .map(([key, { batch, counts }]) => ({ batch, batchKey: key, counts, list: key ? (listByKey.get(key) ?? null) : null }))
    .sort((a, b) => (a.batch ?? "￿").localeCompare(b.batch ?? "￿"));
}

/** The admin sees every batch; a manager only their own. */
export async function listBatchLists(sessionId: string, actor: Actor) {
  const scope = await managerScope(actor);
  const session = await approvedSessionOrThrow(sessionId);
  const batches = await batchOverview(sessionId, session.endTime);
  return {
    sessionStatus: effectiveStatus(session),
    batches: scope ? batches.filter((b) => b.batchKey === batchKey(scope.batch)) : batches,
  };
}

/** Manager sends their batch's reviewed attendance to the admin. */
export async function submitBatchList(sessionId: string, actor: Actor) {
  const scope = await managerScope(actor);
  if (!scope) throw badRequest("Admins approve batch lists directly");
  const session = await approvedSessionOrThrow(sessionId);
  const status = effectiveStatus(session);
  if (status === "FINALIZED") throw conflict("This session is already finalized");
  if (status !== "ENDED") throw conflict("Send the list once the session has ended");

  const key = batchKey(scope.batch);
  const pending = await prisma.attendanceRecord.count({
    where: { sessionId, status: "PENDING", player: { batch: { equals: scope.batch, mode: "insensitive" } } },
  });
  if (pending) throw conflict(`Review the ${pending} pending check-in${pending === 1 ? "" : "s"} first`);

  const existing = await prisma.batchAttendanceList.findUnique({ where: { sessionId_batchKey: { sessionId, batchKey: key } } });
  if (existing?.status === "APPROVED") throw conflict("The admin has already approved this batch");
  if (existing?.status === "SUBMITTED") throw conflict("This list is already waiting for the admin");

  const submitted = { status: "SUBMITTED" as const, note: null, submittedById: actor.id, submittedAt: new Date(), reviewedById: null, reviewedAt: null };
  return prisma.batchAttendanceList.upsert({
    where: { sessionId_batchKey: { sessionId, batchKey: key } },
    create: { sessionId, batch: scope.batch, batchKey: key, ...submitted },
    update: submitted,
  });
}

/**
 * Admin approves a batch's attendance. The admin can approve a batch whose list was never sent (e.g. a batch
 * without a manager). The batch's no-shows are marked absent; when every batch is approved and nothing is
 * pending, the session finalizes and its attendance counts.
 */
export async function approveBatchList(sessionId: string, batch: string, admin: Actor) {
  const session = await approvedSessionOrThrow(sessionId);
  const status = effectiveStatus(session);
  if (status === "FINALIZED") throw conflict("This session is already finalized");
  if (status !== "ENDED") throw conflict("Approve attendance once the session has ended");

  const key = batchKey(batch);
  const inThisBatch = { batch: { equals: batch.trim(), mode: "insensitive" as const } };
  const pending = await prisma.attendanceRecord.count({ where: { sessionId, status: "PENDING", player: inThisBatch } });
  if (pending) throw conflict(`Batch ${batch.trim()} still has ${pending} pending check-in${pending === 1 ? "" : "s"}`);

  const absentees = await prisma.player.findMany({
    where: { ...inThisBatch, isActive: true, joinedAt: { lte: session.endTime }, attendanceRecords: { none: { sessionId } } },
    select: { id: true },
  });
  if (!absentees.length && !(await prisma.player.count({ where: inThisBatch }))) throw notFound("Batch");

  const reviewed = { status: "APPROVED" as const, reviewedById: admin.id, reviewedAt: new Date() };
  await prisma.$transaction([
    prisma.attendanceRecord.createMany({
      data: absentees.map((p) => ({ sessionId, playerId: p.id, status: "ABSENT" as const, reviewedById: admin.id, reviewedAt: new Date() })),
      skipDuplicates: true,
    }),
    prisma.batchAttendanceList.upsert({
      where: { sessionId_batchKey: { sessionId, batchKey: key } },
      create: { sessionId, batch: batch.trim(), batchKey: key, ...reviewed },
      update: reviewed,
    }),
  ]);

  const finalized = await finalizeIfComplete(sessionId, session.endTime);
  return { batch: batch.trim(), absentMarked: absentees.length, sessionFinalized: finalized };
}

/** Finalizes once every batch's list is approved and no check-in is pending, batchless players included. */
async function finalizeIfComplete(sessionId: string, endTime: Date) {
  const batches = await batchOverview(sessionId, endTime);
  const allApproved = batches.every((b) => b.batchKey === null || b.list?.status === "APPROVED");
  const batchlessPending = batches.some((b) => b.batchKey === null && b.counts.PENDING > 0);
  if (!allApproved || batchlessPending) return false;
  await finalizeSession(sessionId);
  return true;
}

/** Admin sends a list back to the manager with a note; the manager can fix it and send it again. */
export async function rejectBatchList(sessionId: string, batch: string, note: string, admin: Actor) {
  await approvedSessionOrThrow(sessionId);
  const list = await prisma.batchAttendanceList.findUnique({ where: { sessionId_batchKey: { sessionId, batchKey: batchKey(batch) } } });
  if (!list) throw notFound("Batch list");
  if (list.status !== "SUBMITTED") throw conflict("Only a list waiting for approval can be sent back");
  return prisma.batchAttendanceList.update({
    where: { id: list.id },
    data: { status: "REJECTED", note, reviewedById: admin.id, reviewedAt: new Date() },
  });
}
