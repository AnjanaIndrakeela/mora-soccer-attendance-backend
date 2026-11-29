import type { NotificationKind, Prisma, Session } from "../generated/prisma/client.js";
import { notFound } from "../lib/http-error.js";
import { prisma } from "../lib/prisma.js";

type Db = Prisma.TransactionClient | typeof prisma;

/**
 * Tells every confirmed, active player (managers included) about a change to an upcoming session.
 * Sessions that have already started are skipped, so admins back-filling or fixing past sessions
 * don't fill players' notifications.
 */
export async function notifySessionChange(
  db: Db,
  kind: NotificationKind,
  session: Pick<Session, "id" | "type" | "startTime" | "endTime">,
  now = new Date(),
) {
  if (session.startTime <= now) return;
  const recipients = await db.user.findMany({
    where: { role: { in: ["PLAYER", "MANAGER"] }, playerConfirmedAt: { not: null }, player: { isActive: true } },
    select: { id: true },
  });
  if (!recipients.length) return;
  await db.notification.createMany({
    data: recipients.map((r) => ({
      userId: r.id,
      kind,
      sessionId: session.id,
      sessionType: session.type,
      startTime: session.startTime,
      endTime: session.endTime,
    })),
  });
}

export async function listNotifications(userId: string, limit: number) {
  const [items, unread] = await Promise.all([
    prisma.notification.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: limit, omit: { userId: true } }),
    prisma.notification.count({ where: { userId, readAt: null } }),
  ]);
  return { items, unread };
}

export async function markRead(userId: string, id: string) {
  const notification = await prisma.notification.findFirst({ where: { id, userId }, select: { readAt: true } });
  if (!notification) throw notFound("Notification");
  if (!notification.readAt) await prisma.notification.update({ where: { id }, data: { readAt: new Date() } });
}

export async function markAllRead(userId: string) {
  await prisma.notification.updateMany({ where: { userId, readAt: null }, data: { readAt: new Date() } });
}
