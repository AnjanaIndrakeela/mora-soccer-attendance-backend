import { badRequest, notFound } from "../lib/http-error.js";
import { prisma } from "../lib/prisma.js";

/** Sign-ups whose roster claim still needs admin confirmation. */
export function listPendingClaims() {
  return prisma.user.findMany({
    where: { playerId: { not: null }, playerConfirmedAt: null },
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

export async function confirmClaim(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { playerId: true, playerConfirmedAt: true, player: { select: { selfRegistered: true } } },
  });
  if (!user) throw notFound("User");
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
  }
  await prisma.user.update({ where: { id: userId }, data: { role } });
}

/** Rejecting a claim deletes the account so the roster entry can be claimed again (or, if the sign-up created it, deletes the entry too). */
export async function rejectClaim(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { role: true, playerConfirmedAt: true, playerId: true, player: { select: { selfRegistered: true } } },
  });
  if (!user) throw notFound("User");
  if (user.role === "ADMIN" || user.playerConfirmedAt) throw badRequest("Only pending sign-ups can be rejected");
  await prisma.$transaction([
    prisma.user.delete({ where: { id: userId } }),
    // An entry the sign-up created goes with it; an admin-created entry stays on the roster.
    ...(user.playerId && user.player?.selfRegistered ? [prisma.player.delete({ where: { id: user.playerId } })] : []),
  ]);
}
