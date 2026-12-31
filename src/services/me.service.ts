import { badRequest, conflict, forbidden, notFound } from "../lib/http-error.js";
import { prisma } from "../lib/prisma.js";
import type { Role } from "../generated/prisma/client.js";
import { getAttendanceSummaries, type PlayerInput, updatePlayer } from "./player.service.js";
import { getMyLatestProfileChange, submitProfileChange } from "./profile-change.service.js";
import { effectiveStatus } from "./session.service.js";

interface Me {
  id: string;
  playerId: string | null;
  playerConfirmedAt: Date | null;
}

/** The signed-in player's own roster entry, including private fields. Available while awaiting confirmation. */
export async function getMyProfile(user: Me) {
  if (!user.playerId) throw forbidden("This account has no player profile");
  const player = await prisma.player.findUniqueOrThrow({
    where: { id: user.playerId },
    select: {
      id: true,
      name: true,
      indexNo: true,
      jerseyNumber: true,
      position: true,
      heightCm: true,
      weightKg: true,
      birthday: true,
      batch: true,
      department: true,
      faculty: true,
      contactNo: true,
      profilePicUrl: true,
      isActive: true,
      selfRegistered: true,
      joinedAt: true,
      positions: { select: { position: true, isPrimary: true }, orderBy: { isPrimary: "desc" } },
    },
  });
  const { selfRegistered, ...profile } = player;
  const confirmed = user.playerConfirmedAt !== null;
  const latestProfileChange = await getMyLatestProfileChange(player.id);
  return { ...profile, confirmed, canEdit: confirmed || selfRegistered, latestProfileChange };
}

/** What people may change about themselves. Index number and batch decide identity and approval rights, so those stay with admins. */
export type MyProfileInput = Partial<Omit<PlayerInput, "indexNo" | "batch" | "isActive" | "joinedAt">> & { removeProfilePic?: boolean };

/** Players and managers submit proposals; admins retain immediate self-edit access. */
export async function updateMyProfile(user: Me & { role: Role }, input: MyProfileInput, photo?: Express.Multer.File) {
  const { id, canEdit } = await getMyProfile(user);
  // Until an admin confirms the claim, an entry the admin created may belong to someone else.
  if (!canEdit) throw forbidden("You can edit your profile once an admin confirms your account");
  if (user.role === "ADMIN") await updatePlayer(id, input, photo, user);
  else await submitProfileChange(id, input, photo);
  return getMyProfile(user);
}

/** Active roster entries nobody has an account for yet. */
export function listUnclaimedPlayers() {
  return prisma.player.findMany({
    where: { isActive: true, user: null },
    orderBy: { name: "asc" },
    select: { id: true, name: true, indexNo: true, jerseyNumber: true, batch: true },
  });
}

/** Links an admin's account to the roster entry they play as (null unlinks). Admins need no confirmation. */
export async function setMyPlayer(userId: string, playerId: string | null) {
  if (playerId) {
    const player = await prisma.player.findUnique({ where: { id: playerId }, select: { isActive: true, user: { select: { id: true } } } });
    if (!player) throw notFound("Player");
    if (player.user && player.user.id !== userId) throw conflict("Another account already uses this roster entry");
    if (!player.isActive) throw badRequest("This roster entry is inactive. Reactivate it first.");
  }
  await prisma.user.update({ where: { id: userId }, data: { playerId, playerConfirmedAt: playerId ? new Date() : null } });
}

const UPCOMING_LIMIT = 8;
const RECENT_LIMIT = 6;
/** Matches stay listed for a few hours after kick-off so a match in progress doesn't disappear. */
const MATCH_GRACE_MS = 3 * 60 * 60 * 1000;
/** A tournament without an end date lasts one day, so it stays listed for the rest of the day it starts. */
const ONE_DAY_TOURNAMENT_MS = 12 * 60 * 60 * 1000;

/** Everything on a confirmed player's home page: their attendance, upcoming sessions, tournaments and matches. */
export async function getMyHome(user: Me & { playerId: string }) {
  const now = new Date();
  const { playerId } = user;
  const { joinedAt } = await prisma.player.findUniqueOrThrow({ where: { id: playerId }, select: { joinedAt: true } });
  const [attendance, upcoming, recent, matches, tournaments, unread] = await Promise.all([
    getAttendanceSummaries([playerId]).then((m) => m.get(playerId) ?? null),
    prisma.session.findMany({
      where: { endTime: { gte: now }, status: { in: ["SCHEDULED", "ACTIVE"] }, approvalStatus: "APPROVED" },
      orderBy: { startTime: "asc" },
      take: UPCOMING_LIMIT,
      select: {
        id: true,
        type: true,
        date: true,
        startTime: true,
        endTime: true,
        status: true,
        attendanceRecords: { where: { playerId }, select: { status: true } },
      },
    }),
    prisma.session.findMany({
      // Same rule as the attendance percentage: only sessions held since the player joined count.
      where: { status: "FINALIZED", endTime: { gte: joinedAt } },
      orderBy: { startTime: "desc" },
      take: RECENT_LIMIT,
      select: { id: true, type: true, startTime: true, endTime: true, attendanceRecords: { where: { playerId }, select: { status: true } } },
    }),
    prisma.match.findMany({
      where: { date: { gte: new Date(now.getTime() - MATCH_GRACE_MS) }, approvalStatus: "APPROVED" },
      orderBy: { date: "asc" },
      take: UPCOMING_LIMIT,
      select: { id: true, opponent: true, date: true, tournament: { select: { id: true, name: true, venue: true } } },
    }),
    prisma.tournament.findMany({
      where: { OR: [{ endDate: { gte: now } }, { endDate: null, startDate: { gte: new Date(now.getTime() - ONE_DAY_TOURNAMENT_MS) } }] },
      orderBy: { startDate: "asc" },
      take: UPCOMING_LIMIT,
      select: { id: true, name: true, venue: true, startDate: true, endDate: true },
    }),
    prisma.notification.count({ where: { userId: user.id, readAt: null } }),
  ]);

  return {
    attendance,
    upcomingSessions: upcoming.map(({ attendanceRecords, ...s }) => ({
      ...s,
      status: effectiveStatus(s, now),
      myStatus: attendanceRecords[0]?.status ?? null,
    })),
    // Finalizing gives every eligible player a record; a missing one means the player wasn't marked present.
    recentSessions: recent.map(({ attendanceRecords, ...s }) => ({ ...s, myStatus: attendanceRecords[0]?.status ?? "ABSENT" })),
    upcomingMatches: matches,
    upcomingTournaments: tournaments,
    unreadNotifications: unread,
  };
}
