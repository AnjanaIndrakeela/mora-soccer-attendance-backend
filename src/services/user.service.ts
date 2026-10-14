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
      player: { select: { id: true, name: true, indexNo: true, jerseyNumber: true, profilePicUrl: true } },
    },
  });
}

export async function confirmClaim(userId: string) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { playerId: true } });
  if (!user) throw notFound("User");
  if (!user.playerId) throw badRequest("This user has not claimed a roster entry");
  await prisma.user.update({ where: { id: userId }, data: { playerConfirmedAt: new Date() } });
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

/** Rejecting a claim deletes the account so the roster entry can be claimed again. */
export async function rejectClaim(userId: string) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { role: true, playerConfirmedAt: true } });
  if (!user) throw notFound("User");
  if (user.role === "ADMIN" || user.playerConfirmedAt) throw badRequest("Only pending sign-ups can be rejected");
  await prisma.user.delete({ where: { id: userId } });
}
