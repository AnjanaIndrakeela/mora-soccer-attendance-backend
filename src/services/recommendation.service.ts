import { prisma } from "../lib/prisma.js";
import { badRequest, notFound } from "../lib/http-error.js";
import { getAttendanceSummaries } from "./player.service.js";
import { RECOMMENDATION_WEIGHTS } from "../config/recommendation.js";
import type { z } from "zod";
import type { MatchAppearance, Player, PlayerPosition } from "../generated/prisma/client.js";
import type { availabilityBatchSchema, performanceBatchSchema, setPieceSchema, squadPlanSchema } from "../schemas/index.js";

type PerformanceInput = z.infer<typeof performanceBatchSchema>["performances"][number];
type AvailabilityInput = z.infer<typeof availabilityBatchSchema>["players"][number];
type SetPieceInput = z.infer<typeof setPieceSchema>;
type SquadPlanInput = z.infer<typeof squadPlanSchema>;

type ScoredAppearance = Pick<MatchAppearance, "minutes" | "goals" | "shots" | "shotsOnTarget" | "yellowCards" | "redCards" | "coachRating"> & {
  match: { date: Date };
};
/** The player fields the scoring rules read. */
type ScoredPlayer = Pick<Player, "position"> & {
  positions: Pick<PlayerPosition, "position" | "isPrimary">[];
  matchAppearances: ScoredAppearance[];
};
type CountField = "goals" | "shots" | "shotsOnTarget";

const FORMATIONS: Record<string, string[]> = {
  "4-3-3": ["GK", "LB", "CB", "CB", "RB", "CM", "DM", "CM", "LW", "ST", "RW"],
  "4-4-2": ["GK", "LB", "CB", "CB", "RB", "LW", "CM", "CM", "RW", "ST", "ST"],
  "4-2-3-1": ["GK", "LB", "CB", "CB", "RB", "DM", "DM", "LW", "AM", "RW", "ST"],
};
const positions = ["GK", "CB", "LB", "RB", "DM", "CM", "AM", "LW", "RW", "ST"] as const;
const normalizePosition = (value: string | null) => {
  const p = value?.trim().toUpperCase() ?? "";
  const aliases: Record<string, string> = { GOALKEEPER: "GK", DEFENDER: "CB", "CENTER BACK": "CB", "CENTRE BACK": "CB", FULLBACK: "LB", "LEFT BACK": "LB", "RIGHT BACK": "RB", LWB: "LB", RWB: "RB", MIDFIELDER: "CM", "CENTRAL MIDFIELDER": "CM", FORWARD: "ST", STRIKER: "ST", WINGER: "LW" };
  if (aliases[p]) return aliases[p];
  return (positions as readonly string[]).includes(p) ? p : "";
};
const clamp = (value: number) => Math.max(0, Math.min(100, value));

function positionFit(eligible: string[], slot: string) {
  if (eligible.includes(slot)) return 1;
  const groups: Record<string, string[]> = { CB: ["LB", "RB"], LB: ["RB", "LW"], RB: ["LB", "RW"], DM: ["CM", "CB"], CM: ["DM", "AM"], AM: ["CM", "LW", "RW"], LW: ["RW", "AM", "ST"], RW: ["LW", "AM", "ST"], ST: ["AM", "LW", "RW"] };
  return (groups[slot] ?? []).some((p) => eligible.includes(p)) ? 0.72 : 0.35;
}

function weightedScore(player: ScoredPlayer, attendance: number | null) {
  const apps = player.matchAppearances;
  const totalMinutes = apps.reduce((n, a) => n + a.minutes, 0);
  const minutes = Math.max(totalMinutes, apps.length * 45, 90);
  const rate = (field: CountField, cap: number) => clamp((apps.reduce((n, a) => n + a[field], 0) / minutes) * 90 / cap * 100);
  const ratings = apps.flatMap((a) => (a.coachRating == null ? [] : [a.coachRating]));
  const avgRating = ratings.length ? ratings.reduce((n, r) => n + r, 0) / ratings.length : 0;
  const coach = ratings.length ? clamp(avgRating * 10) : 50;
  const goals = rate("goals", 1.2), shots = rate("shots", 5), onTarget = rate("shotsOnTarget", 3);
  const cards = clamp(100 - apps.reduce((n, a) => n + a.yellowCards * 10 + a.redCards * 30, 0) / Math.max(apps.length, 1));
  const recency = [...apps].sort((a, b) => b.match.date.getTime() - a.match.date.getTime());
  const windowScore = (rows: ScoredAppearance[]) => rows.length ? clamp(rows.reduce((n, a) => n + (a.coachRating == null ? 50 : a.coachRating * 10) * 0.65 + clamp(a.goals * 35 + a.shotsOnTarget * 15 + a.shots * 4) * 0.35, 0) / rows.length) : 50;
  const recent5 = windowScore(recency.slice(0, 5));
  const recent10 = windowScore(recency.slice(0, 10));
  const season = windowScore(recency);
  const form = recent5 * 0.5 + recent10 * 0.3 + season * 0.2;
  const isFullback = player.positions.some((p) => ["LB", "RB"].includes(normalizePosition(p.position))) || ["LB", "RB"].includes(normalizePosition(player.position));
  const primary = player.positions.find((p) => p.isPrimary)?.position ?? player.position;
  const pos = normalizePosition(primary);
  const weights = pos === "GK" ? RECOMMENDATION_WEIGHTS.goalkeeper
    : pos === "CB" ? RECOMMENDATION_WEIGHTS.centreBack
      : isFullback ? RECOMMENDATION_WEIGHTS.overlappingFullback
        : ["DM", "CM"].includes(pos) ? RECOMMENDATION_WEIGHTS.centralMidfielder
          : ["AM", "LW", "RW"].includes(pos) ? RECOMMENDATION_WEIGHTS.attackingMidfielder
            : RECOMMENDATION_WEIGHTS.striker;
  const score = coach * weights.coach + goals * weights.goals + onTarget * weights.shotsOnTarget + shots * weights.shots + form * weights.recentForm + cards * weights.discipline + (attendance ?? 50) * weights.attendance;
  const strengths = [coach >= 75 ? "Strong coach rating" : "", form >= 70 ? "Good recent form" : "", (attendance ?? 0) >= 80 ? "Consistent training attendance" : "", goals >= 50 ? "Goal threat" : ""].filter(Boolean);
  const concerns = [!ratings.length ? "No coach ratings recorded" : "", attendance !== null && attendance < 60 ? "Low training attendance" : "", cards < 70 ? "Discipline needs attention" : ""].filter(Boolean);
  return { score: Math.round(clamp(score) * 10) / 10, coach: Math.round(coach), form: Math.round(form), formLast3: Math.round(windowScore(recency.slice(0, 3))), formLast5: Math.round(recent5), formLast10: Math.round(recent10), season: Math.round(season), attendance, discipline: Math.round(cards), goals: apps.reduce((n, a) => n + a.goals, 0), appearances: apps.length, strengths, concerns, eligible: [...new Set([...player.positions.map((p) => normalizePosition(p.position)), normalizePosition(player.position)].filter(Boolean))] };
}

export async function savePerformances(matchId: string, performances: PerformanceInput[]) {
  const match = await prisma.match.findUnique({ where: { id: matchId }, select: { id: true } });
  if (!match) throw notFound("Match");
  const ids = performances.map((p) => p.playerId);
  const count = await prisma.player.count({ where: { id: { in: ids }, isActive: true } });
  if (count !== ids.length) throw badRequest("One or more selected players are unavailable");
  await prisma.$transaction(performances.map((p) => prisma.matchAppearance.upsert({
    where: { matchId_playerId: { matchId, playerId: p.playerId } },
    create: { matchId, ...p }, update: p,
  })));
  return { saved: performances.length };
}

export async function savePositions(playerId: string, positions: string[]) {
  const player = await prisma.player.findUnique({ where: { id: playerId }, select: { id: true } });
  if (!player) throw notFound("Player");
  await prisma.$transaction([
    prisma.playerPosition.deleteMany({ where: { playerId } }),
    prisma.playerPosition.createMany({ data: positions.map((position, index) => ({ playerId, position, isPrimary: index === 0 })) }),
    prisma.player.update({ where: { id: playerId }, data: { position: positions[0] } }),
  ]);
  return { playerId, positions };
}

export async function saveAvailability(matchId: string, players: AvailabilityInput[]) {
  if (!(await prisma.match.findUnique({ where: { id: matchId }, select: { id: true } }))) throw notFound("Match");
  const ids = players.map((p) => p.playerId);
  if (await prisma.player.count({ where: { id: { in: ids }, isActive: true } }) !== ids.length) throw badRequest("One or more selected players are unavailable");
  await prisma.$transaction(players.map((p) => prisma.playerAvailability.upsert({
    where: { matchId_playerId: { matchId, playerId: p.playerId } },
    create: { matchId, ...p }, update: { status: p.status, reason: p.reason },
  })));
  return { saved: players.length };
}

export async function addSetPiece(matchId: string, event: SetPieceInput) {
  if (!(await prisma.match.findUnique({ where: { id: matchId }, select: { id: true } }))) throw notFound("Match");
  const player = await prisma.player.findFirst({ where: { id: event.ourPlayerId, isActive: true }, select: { id: true } });
  if (!player) throw badRequest("Select an active player from your team");
  if (event.type === "PENALTY" && event.teamContext === "OPPONENT" && !event.shotZone) throw badRequest("Choose a penalty zone");
  const created = await prisma.setPieceEvent.create({ data: { matchId, ...event } });
  return created;
}

export async function getRecommendation(matchId: string, formation: string) {
  const match = await prisma.match.findUnique({ where: { id: matchId }, include: { availabilities: true, squadPlan: true } });
  if (!match) throw notFound("Match");
  const attendance = await getAttendanceSummaries(await prisma.player.findMany({ where: { isActive: true }, select: { id: true } }).then((x) => x.map((p) => p.id)));
  const players = await prisma.player.findMany({
    where: { isActive: true },
    include: { positions: true, matchAppearances: { include: { match: { select: { date: true } } } } },
  });
  const statusById = new Map(match.availabilities.map((a) => [a.playerId, a]));
  const candidates = players.filter((p) => !statusById.has(p.id) || statusById.get(p.id)?.status === "AVAILABLE").map((p) => {
    const summary = weightedScore(p, attendance.get(p.id)?.percent ?? null);
    const availability = statusById.get(p.id);
    const score = summary.score * (availability?.status === "DOUBTFUL" ? 0.8 : 1);
    return { id: p.id, name: p.name, jerseyNumber: p.jerseyNumber, primaryPosition: normalizePosition(p.positions.find((x) => x.isPrimary)?.position ?? p.position), ...summary, score: Math.round(score * 10) / 10, availability: availability?.status ?? "AVAILABLE", availabilityReason: availability?.reason ?? null };
  });
  // Doubtful players can be considered, but are visibly marked and score lower. Hard-unavailable states never enter the candidate list.
  for (const a of match.availabilities.filter((x) => x.status === "DOUBTFUL")) {
    const player = players.find((p) => p.id === a.playerId);
    if (!player) continue;
    const summary = weightedScore(player, attendance.get(player.id)?.percent ?? null);
    candidates.push({ id: player.id, name: player.name, jerseyNumber: player.jerseyNumber, primaryPosition: normalizePosition(player.positions.find((x) => x.isPrimary)?.position ?? player.position), ...summary, score: Math.round(summary.score * 0.8 * 10) / 10, availability: "DOUBTFUL", availabilityReason: a.reason });
  }
  const slots = FORMATIONS[formation];
  if (!slots) throw badRequest("Unsupported formation");
  const remaining = [...candidates];
  const starters = slots.map((position) => {
    const ranked = remaining.map((p) => ({ p, fit: positionFit(p.eligible, position) })).sort((a, b) => b.p.score * b.fit - a.p.score * a.fit);
    const best = ranked[0];
    if (!best || best.fit < 0.5) return { position, player: null, alternatives: ranked.slice(0, 3).map(({ p }) => p) };
    remaining.splice(remaining.findIndex((p) => p.id === best.p.id), 1);
    return { position, player: best.p, alternatives: ranked.slice(1, 4).map(({ p }) => p), explanation: `${best.p.primaryPosition === position ? "Primary position match" : `Fits ${position} from ${best.p.primaryPosition || "other positions"}`} · ${best.p.score}/100 performance score · ${best.p.form}/100 recent form` };
  });
  const selectedIds = starters.flatMap((s) => s.player ? [s.player.id] : []);
  const bench: typeof remaining = [];
  const reservePositions = [...new Set(slots)];
  for (const position of reservePositions) {
    if (bench.length >= 14) break;
    const ranked = remaining.map((p) => ({ p, fit: positionFit(p.eligible, position) })).filter((x) => x.fit >= 0.5).sort((a, b) => b.p.score * b.fit - a.p.score * a.fit);
    const best = ranked[0];
    if (best) {
      bench.push(best.p);
      remaining.splice(remaining.findIndex((p) => p.id === best.p.id), 1);
    }
  }
  bench.push(...remaining.sort((a, b) => b.score - a.score).slice(0, 14 - bench.length));
  const availableIds = new Set(candidates.map((p) => p.id));
  const savedIds = match.squadPlan ? [
    ...(match.squadPlan.starters as { playerId: string }[]).map((p) => p.playerId),
    ...(match.squadPlan.substitutes as string[]),
  ] : [];
  const savedPlan = match.squadPlan && savedIds.every((id) => availableIds.has(id)) ? match.squadPlan : null;
  return {
    match: { id: match.id, opponent: match.opponent, date: match.date }, formation,
    starters, substitutes: bench, confidence: Math.round((starters.filter((s) => s.player).length / 11) * 100),
    availability: match.availabilities.map((a) => ({ playerId: a.playerId, status: a.status, reason: a.reason })),
    eligibleCount: candidates.length, eligiblePlayers: candidates,
    excluded: match.availabilities.filter((a) => !["AVAILABLE", "DOUBTFUL"].includes(a.status)).map((a) => ({ playerId: a.playerId, status: a.status, reason: a.reason })),
    savedPlan, complete: selectedIds.length === 11,
  };
}

export async function saveSquadPlan(matchId: string, input: SquadPlanInput) {
  const rec = await getRecommendation(matchId, input.formation);
  const ids = [...input.starters.map((p) => p.playerId), ...input.substitutes];
  if (input.substitutes.length > 14) throw badRequest("A match squad can include up to 14 substitutes");
  const blocked = new Set(rec.excluded.map((p) => p.playerId));
  if (ids.some((id) => blocked.has(id)) || ids.some((id) => !rec.eligiblePlayers.some((p) => p.id === id))) throw badRequest("Squad contains unavailable or inactive players");
  const recommended = rec.starters.map((s) => s.player?.id ?? null);
  const recommendedSubs = rec.substitutes.map((p) => p.id);
  const changed = input.starters.some((p, i) => p.playerId !== recommended[i]) || JSON.stringify(input.substitutes) !== JSON.stringify(recommendedSubs);
  if (changed && !input.overrideReason?.trim()) throw badRequest("Add a reason when changing the recommended starting XI");
  return prisma.$transaction(async (tx) => {
    const plan = await tx.squadPlan.upsert({ where: { matchId }, create: { matchId, ...input }, update: input });
    await tx.match.update({ where: { id: matchId }, data: { formation: input.formation } });
    return plan;
  });
}

export async function getPlayerPerformance(playerId: string) {
  const player = await prisma.player.findUnique({
    where: { id: playerId },
    include: {
      positions: true,
      matchAppearances: {
        include: { match: { select: { id: true, opponent: true, date: true, scoreFor: true, scoreAgainst: true } } },
        orderBy: { match: { date: "desc" } },
      },
    },
  });
  if (!player) throw notFound("Player");
  const attendance = (await getAttendanceSummaries([playerId])).get(playerId) ?? null;
  const summary = weightedScore(player, attendance?.percent ?? null);
  const total = player.matchAppearances.reduce((acc, a) => ({ appearances: acc.appearances + 1, minutes: acc.minutes + a.minutes, goals: acc.goals + a.goals, shots: acc.shots + a.shots, shotsOnTarget: acc.shotsOnTarget + a.shotsOnTarget, yellowCards: acc.yellowCards + a.yellowCards, redCards: acc.redCards + a.redCards }), { appearances: 0, minutes: 0, goals: 0, shots: 0, shotsOnTarget: 0, yellowCards: 0, redCards: 0 });
  const events = await prisma.setPieceEvent.findMany({ where: { ourPlayerId: playerId }, include: { match: { select: { opponent: true, date: true } } }, orderBy: { createdAt: "desc" } });
  const ratings = player.matchAppearances.filter((a) => a.coachRating != null).slice(0, 10).reverse().map((a) => ({ date: a.match.date, rating: a.coachRating }));
  return { player: { id: player.id, name: player.name, position: player.position, positions: player.positions }, totals: total, score: summary, recentForm: { last3: summary.formLast3, last5: summary.formLast5, last10: summary.formLast10, season: summary.season }, attendance, ratingTrend: ratings, setPieces: events };
}

export async function getSetPieceAnalytics() {
  const events = await prisma.setPieceEvent.findMany({
    include: { ourPlayer: { select: { id: true, name: true, position: true } }, match: { select: { id: true, opponent: true, date: true } } },
    orderBy: { createdAt: "desc" },
  });
  const summarize = (rows: typeof events) => {
    const groups = new Map<string, { player: (typeof rows)[number]["ourPlayer"]; attempts: number; goals: number; saved: number; missed: number; blocked: number; cleared: number }>();
    for (const event of rows) {
      const row = groups.get(event.ourPlayerId) ?? { player: event.ourPlayer, attempts: 0, goals: 0, saved: 0, missed: 0, blocked: 0, cleared: 0 };
      row.attempts++;
      const key = event.outcome === "GOAL" ? "goals" : event.outcome.toLowerCase() as "saved" | "missed" | "blocked" | "cleared";
      row[key]++;
      groups.set(event.ourPlayerId, row);
    }
    return [...groups.values()].map((row) => ({ ...row, conversion: row.attempts ? Math.round((row.goals / row.attempts) * 100) : 0 }));
  };
  const goalkeeper = events.filter((event) => event.teamContext === "OPPONENT");
  const specialists = events.filter((event) => event.teamContext === "OUR_TEAM");
  return {
    goalkeeper: summarize(goalkeeper), specialists: summarize(specialists),
    locations: events.filter((event) => event.type === "FREE_KICK" && event.xCoordinate != null && event.yCoordinate != null).map((event) => ({ id: event.id, x: event.xCoordinate, y: event.yCoordinate, context: event.teamContext, outcome: event.outcome, player: event.ourPlayer.name, opponent: event.match.opponent })),
    penaltyZones: events.filter((event) => event.type === "PENALTY" && event.shotZone).map((event) => ({ zone: event.shotZone, context: event.teamContext, outcome: event.outcome })),
    recentEvents: events.slice(0, 50),
  };
}
