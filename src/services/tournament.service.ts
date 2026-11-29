import type { MatchResult, Prisma } from "../generated/prisma/client.js";
import { type Actor, managerScope } from "../lib/batch-scope.js";
import { badRequest, conflict, notFound } from "../lib/http-error.js";
import { prisma } from "../lib/prisma.js";
import { notifyMatchCreated } from "./notification.service.js";
import { assertCanChangeRequest } from "./session.service.js";

export interface TournamentInput {
  name: string;
  venue?: string | null;
  startDate: Date;
  endDate?: Date | null;
  description?: string | null;
}

export interface MatchInput {
  tournamentId?: string | null;
  opponent: string;
  date: Date;
  result?: MatchResult | null;
  scoreFor?: number | null;
  scoreAgainst?: number | null;
}

const matchOrder = { date: "asc" } as const;
/** Manager requests stay out of every listing until an admin approves them. */
const approvedOnly = { approvalStatus: "APPROVED" } as const;

/** What every match in a listing carries: the man of the match and how many players are in its report. */
const matchInclude = {
  manOfTheMatch: { select: { id: true, name: true, profilePicUrl: true } },
  _count: { select: { appearances: true } },
} as const;

/** A tournament is upcoming until it has finished (endDate, or startDate when there is no end date). */
function upcomingWhere(now: Date): Prisma.TournamentWhereInput {
  return { OR: [{ endDate: { gte: now } }, { endDate: null, startDate: { gte: now } }] };
}

export async function listTournaments(opts: { upcoming?: boolean }) {
  const now = new Date();
  const where = opts.upcoming === undefined ? undefined : opts.upcoming ? upcomingWhere(now) : { NOT: upcomingWhere(now) };
  return prisma.tournament.findMany({
    where,
    orderBy: { startDate: opts.upcoming === false ? "desc" : "asc" },
    include: { matches: { where: approvedOnly, orderBy: matchOrder, include: matchInclude } },
  });
}

export async function getTournament(id: string) {
  const tournament = await prisma.tournament.findUnique({
    where: { id },
    include: { matches: { where: approvedOnly, orderBy: matchOrder, include: matchInclude } },
  });
  if (!tournament) throw notFound("Tournament");
  return tournament;
}

export const createTournament = (input: TournamentInput) => prisma.tournament.create({ data: input });

export async function updateTournament(id: string, input: Partial<TournamentInput>) {
  const current = await prisma.tournament.findUnique({ where: { id } });
  if (!current) throw notFound("Tournament");

  // A partial update can move either end, so check the dates the tournament will end up with.
  const startDate = input.startDate ?? current.startDate;
  const endDate = input.endDate === undefined ? current.endDate : input.endDate;
  if (endDate && endDate < startDate) throw badRequest("End date can't be before the start date");

  return prisma.tournament.update({ where: { id }, data: input });
}

export async function deleteTournament(id: string) {
  // Matches are kept as friendlies (tournamentId is set to null).
  await prisma.tournament.delete({ where: { id } });
}

/** Derives W/D/L from the score when the result isn't given explicitly. */
function withResult<T extends Partial<MatchInput>>(input: T): T {
  if (input.result !== undefined) return input;
  if (input.scoreFor == null || input.scoreAgainst == null) return input;
  const result: MatchResult = input.scoreFor > input.scoreAgainst ? "WIN" : input.scoreFor < input.scoreAgainst ? "LOSS" : "DRAW";
  return { ...input, result };
}

export function listMatches(opts: { tournamentId?: string; friendliesOnly?: boolean }) {
  return prisma.match.findMany({
    where: { ...approvedOnly, ...(opts.friendliesOnly ? { tournamentId: null } : opts.tournamentId ? { tournamentId: opts.tournamentId } : {}) },
    orderBy: { date: "desc" },
    include: { tournament: { select: { id: true, name: true } }, ...matchInclude },
  });
}

/**
 * Admins add live matches and players are notified. A manager's match is a request that stays PENDING,
 * out of every listing, until an admin approves it.
 */
export async function createMatch(input: MatchInput, actor: Actor) {
  if (input.tournamentId) await getTournament(input.tournamentId);
  const approved = actor.role === "ADMIN";
  if (!approved) await managerScope(actor);
  return prisma.$transaction(async (tx) => {
    const match = await tx.match.create({
      data: { ...withResult(input), createdById: actor.id, approvalStatus: approved ? "APPROVED" : "PENDING" },
    });
    if (approved) await notifyMatchCreated(tx, match);
    return match;
  });
}

async function getMatchOrThrow(id: string) {
  const match = await prisma.match.findUnique({ where: { id } });
  if (!match) throw notFound("Match");
  return match;
}

/** A manager may edit their own request while it isn't approved; editing a rejected one resubmits it. */
export async function updateMatch(id: string, input: Partial<MatchInput>, actor: Actor) {
  const current = await getMatchOrThrow(id);
  assertCanChangeRequest(current, actor, "match");
  if (input.tournamentId) await getTournament(input.tournamentId);
  const resubmit = actor.role !== "ADMIN" && current.approvalStatus === "REJECTED";
  return prisma.match.update({
    where: { id },
    data: {
      ...withResult(input),
      ...(resubmit ? { approvalStatus: "PENDING" as const, rejectionReason: null, approvalReviewedAt: null, approvalReviewedById: null } : {}),
    },
  });
}

export async function deleteMatch(id: string, actor: Actor) {
  const match = await getMatchOrThrow(id);
  assertCanChangeRequest(match, actor, "match");
  await prisma.match.delete({ where: { id } });
}

/** Admin approves a manager's match request: it goes live and players are notified. */
export async function approveMatch(id: string, admin: Actor) {
  const match = await getMatchOrThrow(id);
  if (match.approvalStatus === "APPROVED") throw conflict("This match is already approved");
  return prisma.$transaction(async (tx) => {
    const approved = await tx.match.update({
      where: { id },
      data: { approvalStatus: "APPROVED", rejectionReason: null, approvalReviewedAt: new Date(), approvalReviewedById: admin.id },
    });
    await notifyMatchCreated(tx, approved);
    return approved;
  });
}

/** Admin turns down a manager's match request; it stays visible to the manager with the reason. */
export async function rejectMatch(id: string, reason: string, admin: Actor) {
  const match = await getMatchOrThrow(id);
  if (match.approvalStatus !== "PENDING") throw conflict("Only pending match requests can be rejected");
  return prisma.match.update({
    where: { id },
    data: { approvalStatus: "REJECTED", rejectionReason: reason, approvalReviewedAt: new Date(), approvalReviewedById: admin.id },
  });
}

export interface MatchReportInput {
  appearances: { playerId: string; yellowCards: number; redCards: number }[];
  manOfTheMatchId: string | null;
}

/** A match with its full report: who played, their cards, and the man of the match. */
export async function getMatch(id: string) {
  const match = await prisma.match.findUnique({
    where: { id },
    include: {
      tournament: { select: { id: true, name: true } },
      manOfTheMatch: { select: { id: true, name: true, profilePicUrl: true } },
      appearances: {
        orderBy: { player: { name: "asc" } },
        select: {
          yellowCards: true,
          redCards: true,
          player: { select: { id: true, name: true, jerseyNumber: true, profilePicUrl: true, position: true } },
        },
      },
    },
  });
  if (!match || match.approvalStatus !== "APPROVED") throw notFound("Match");
  return match;
}

/** Replaces a match's report in one go. Points are recalculated from reports, so they update immediately. */
export async function setMatchReport(id: string, input: MatchReportInput) {
  const match = await prisma.match.findUnique({ where: { id }, select: { id: true, approvalStatus: true } });
  if (!match || match.approvalStatus !== "APPROVED") throw notFound("Match");

  const playerIds = input.appearances.map((a) => a.playerId);
  const found = await prisma.player.count({ where: { id: { in: playerIds } } });
  if (found !== playerIds.length) throw badRequest("One or more players don't exist");

  await prisma.$transaction(async (tx) => {
    if (playerIds.length) await tx.matchAppearance.deleteMany({ where: { matchId: id, playerId: { notIn: playerIds } } });
    else await tx.matchAppearance.deleteMany({ where: { matchId: id } });
    for (const appearance of input.appearances) {
      await tx.matchAppearance.upsert({
        where: { matchId_playerId: { matchId: id, playerId: appearance.playerId } },
        create: { ...appearance, matchId: id },
        update: { yellowCards: appearance.yellowCards, redCards: appearance.redCards },
      });
    }
    await tx.match.update({ where: { id }, data: { manOfTheMatchId: input.manOfTheMatchId } });
  });
  return getMatch(id);
}
