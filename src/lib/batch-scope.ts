import type { Prisma, Role } from "../generated/prisma/client.js";
import { forbidden } from "./http-error.js";
import { prisma } from "./prisma.js";

/** The signed-in staff member acting on a request (req.user). */
export interface Actor {
  id: string;
  role: Role;
  playerId: string | null;
  playerConfirmedAt: Date | null;
}

/** Batches are free text, so they are compared trimmed and case-insensitively. */
export const batchKey = (batch: string) => batch.trim().toLowerCase();
export const sameBatch = (a: string | null | undefined, b: string) => a != null && batchKey(a) === batchKey(b);

/** Prisma filter for players in a batch, matching sameBatch(). */
export const inBatch = (batch: string): Prisma.PlayerWhereInput => ({ batch: { equals: batch.trim(), mode: "insensitive" } });

/** At most this many managers per batch. */
export const MAX_MANAGERS_PER_BATCH = 3;

export type ManagerScope = { batch: string; playerId: string };

/**
 * What a staff member may act on: admins everything (null), a confirmed, active manager only their own batch.
 * Anyone else is refused.
 */
export async function managerScope(actor: Actor): Promise<ManagerScope | null> {
  if (actor.role === "ADMIN") return null;
  if (actor.role !== "MANAGER") throw forbidden();
  if (!actor.playerId || !actor.playerConfirmedAt) throw forbidden("Your manager account is waiting for admin approval");

  const player = await prisma.player.findUnique({ where: { id: actor.playerId }, select: { batch: true, isActive: true } });
  if (!player?.isActive) throw forbidden("Your player profile is inactive");
  if (!player.batch?.trim()) throw forbidden("Your roster entry has no batch. Ask an admin to set it.");
  return { batch: player.batch.trim(), playerId: actor.playerId };
}
