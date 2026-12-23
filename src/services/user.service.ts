import { type Actor, inBatch, managerScope, MAX_MANAGERS_PER_BATCH, sameBatch } from "../lib/batch-scope.js";
import { badRequest, forbidden, notFound } from "../lib/http-error.js";
import { prisma } from "../lib/prisma.js";

/** Sign-ups waiting for confirmation: all of them for an admin, a manager's own batch for a manager. */
export async function listPendingClaims(actor: Actor) {
  const scope = await managerScope(actor);
  return prisma.user.findMany({
    where: { playerId: { not: null }, playerConfirmedAt: null, ...(scope ? { player: inBatch(scope.batch) } : {}) },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      email: true,
      createdAt: true,
      player: {
        select: {
          id: true, name: true, indexNo: true, jerseyNumber: true, profilePicUrl: true,
          position: true, birthday: true, batch: true, selfRegistered: true,
        },
      },
    },
  });
}

/** A manager may only act on sign-ups whose batch matches theirs. */
async function assertCanResolve(actor: Actor, batch: string | null | undefined) {
  const scope = await managerScope(actor);
  if (scope && !sameBatch(batch, scope.batch)) throw forbidden(`You can only approve sign-ups from batch ${scope.batch}`);
}

export async function confirmClaim(userId: string, actor: Actor) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { playerId: true, playerConfirmedAt: true, player: { select: { selfRegistered: true, batch: true } } },
  });
  if (!user) throw notFound("User");
  await assertCanResolve(actor, user.player?.batch);
  if (!user.playerId) throw badRequest("This user has not claimed a roster entry");
  if (user.playerConfirmedAt) return;
  const now = new Date();
  await prisma.$transaction([
    prisma.user.update({ where: { id: userId }, data: { playerConfirmedAt: now } }),
    // A self-registered entry joins the roster now, so sessions held while it waited don't count against it.
    ...(user.player?.selfRegistered
      ? [prisma.player.update({ where: { id: user.playerId }, data: { isActive: true, joinedAt: now, selfRegistered: false } })]
      : []),
  ]);
}

/** Promotes a confirmed player to batch manager, or back to a plain player. */
export async function setRole(userId: string, role: "PLAYER" | "MANAGER") {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { role: true, playerConfirmedAt: true, player: { select: { isActive: true, batch: true } } },
  });
  if (!user) throw notFound("User");
  if (user.role === "ADMIN") throw badRequest("Admin accounts can't be changed here");
  if (role === "MANAGER") {
    if (!user.player || !user.playerConfirmedAt) throw badRequest("Confirm this player's sign-up before making them a manager");
    if (!user.player.isActive) throw badRequest("Inactive players can't be managers");
    if (!user.player.batch) throw badRequest("Set this player's batch before making them a manager");
    if (user.role !== "MANAGER") {
      const managers = await prisma.user.count({ where: { role: "MANAGER", player: inBatch(user.player.batch) } });
      if (managers >= MAX_MANAGERS_PER_BATCH) {
        throw badRequest(`Batch ${user.player.batch} already has ${MAX_MANAGERS_PER_BATCH} managers. Remove one first.`);
      }
    }
  }
  await prisma.user.update({ where: { id: userId }, data: { role } });
}

/** Rejecting a claim deletes the account so the roster entry can be claimed again (or, if the sign-up created it, deletes the entry too). */
export async function rejectClaim(userId: string, actor: Actor) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { role: true, playerConfirmedAt: true, playerId: true, player: { select: { selfRegistered: true, batch: true } } },
  });
  if (!user) throw notFound("User");
  await assertCanResolve(actor, user.player?.batch);
  if (user.role === "ADMIN" || user.playerConfirmedAt) throw badRequest("Only pending sign-ups can be rejected");
  await prisma.$transaction([
    prisma.user.delete({ where: { id: userId } }),
    // An entry the sign-up created goes with it; an admin-created entry stays on the roster.
    ...(user.playerId && user.player?.selfRegistered ? [prisma.player.delete({ where: { id: user.playerId } })] : []),
  ]);
}

/**
 * Permanently deletes a confirmed player's or manager's login and retires their roster entry. The entry stays,
 * inactive, so past team records remain correct, but it gives up its index number: signing up again with the
 * same email and index number creates a new entry with none of the old details, attendance or points.
 */
export async function deleteAccount(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { role: true, playerId: true, playerConfirmedAt: true, player: { select: { indexNo: true } } },
  });
  if (!user) throw notFound("User");
  if (user.role === "ADMIN") throw badRequest("Admin accounts can't be deleted here");
  // Rejecting also removes a roster entry the sign-up created.
  if (user.playerId && !user.playerConfirmedAt) throw badRequest("This sign-up is still pending. Reject it instead.");
  await prisma.$transaction([
    prisma.user.delete({ where: { id: userId } }),
    ...(user.playerId && user.player
      ? [
          prisma.player.update({
            where: { id: user.playerId },
            // The entry's own id keeps the retired number unique, however often the same person is deleted.
            data: { isActive: false, indexNo: `${user.player.indexNo}-DELETED-${user.playerId.slice(-6).toUpperCase()}` },
          }),
        ]
      : []),
  ]);
}
