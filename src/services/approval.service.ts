import type { Prisma } from "../generated/prisma/client.js";
import { type Actor, batchKey, inBatch, managerScope } from "../lib/batch-scope.js";
import { prisma } from "../lib/prisma.js";
import { listPendingProfileChanges } from "./profile-change.service.js";

const requestSelect = {
  id: true,
  approvalStatus: true,
  rejectionReason: true,
  approvalReviewedAt: true,
  createdAt: true,
  createdBy: { select: { id: true, email: true, player: { select: { name: true, batch: true } } } },
} as const;

/** How far back a manager's approved requests stay listed, so they can see the outcome. */
const RECENT_DECISIONS_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * The approvals inbox. An admin sees everything waiting: session and match requests, batch attendance lists
 * and sign-ups. A manager sees their own requests (pending, rejected and recently approved), their batch's
 * lists and their batch's sign-ups.
 */
export async function getApprovals(actor: Actor) {
  const scope = await managerScope(actor);
  const recent = new Date(Date.now() - RECENT_DECISIONS_MS);
  const requestWhere = scope
    ? { createdById: actor.id, OR: [{ approvalStatus: { not: "APPROVED" as const } }, { approvalReviewedAt: { gte: recent } }] }
    : { approvalStatus: "PENDING" as const };
  const batchListWhere: Prisma.BatchAttendanceListWhereInput = scope
    ? { batchKey: batchKey(scope.batch), OR: [{ status: { not: "APPROVED" } }, { reviewedAt: { gte: recent } }] }
    : { status: "SUBMITTED" };

  const [sessions, matches, batchLists, signUps, profileChanges] = await Promise.all([
    prisma.session.findMany({
      where: requestWhere,
      orderBy: { startTime: "asc" },
      select: { ...requestSelect, type: true, date: true, startTime: true, endTime: true },
    }),
    prisma.match.findMany({
      where: requestWhere,
      orderBy: { date: "asc" },
      select: { ...requestSelect, opponent: true, date: true, tournament: { select: { id: true, name: true } } },
    }),
    prisma.batchAttendanceList.findMany({
      where: batchListWhere,
      orderBy: { submittedAt: "asc" },
      include: {
        session: { select: { id: true, type: true, startTime: true, endTime: true, status: true } },
        submittedBy: { select: { id: true, email: true, player: { select: { name: true } } } },
      },
    }),
    prisma.user.count({ where: { playerId: { not: null }, playerConfirmedAt: null, ...(scope ? { player: inBatch(scope.batch) } : {}) } }),
    scope ? Promise.resolve([]) : listPendingProfileChanges(),
  ]);

  return { batch: scope?.batch ?? null, sessions, matches, batchLists, pendingSignUps: signUps, profileChanges };
}

/** Badge count for the navigation: what is waiting for this person to act on. */
export async function countWaiting(actor: Actor) {
  const scope = await managerScope(actor);
  const signUps = prisma.user.count({ where: { playerId: { not: null }, playerConfirmedAt: null, ...(scope ? { player: inBatch(scope.batch) } : {}) } });
  if (scope) return { total: await signUps };
  const [s, sessions, matches, lists, profileChanges] = await Promise.all([
    signUps,
    prisma.session.count({ where: { approvalStatus: "PENDING" } }),
    prisma.match.count({ where: { approvalStatus: "PENDING" } }),
    prisma.batchAttendanceList.count({ where: { status: "SUBMITTED" } }),
    prisma.profileChangeRequest.count({ where: { approvalStatus: "PENDING" } }),
  ]);
  return { total: s + sessions + matches + lists + profileChanges };
}
