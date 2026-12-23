import type { Request, Response } from "express";
import { forbidden } from "../lib/http-error.js";
import { currentUser } from "../middleware/auth.middleware.js";
import { notificationListQuery } from "../schemas/index.js";
import * as meService from "../services/me.service.js";
import * as notifications from "../services/notification.service.js";

/** The signed-in user, who must be a player an admin has confirmed. */
function confirmedPlayer(req: Request) {
  const user = currentUser(req);
  if (!user.playerId) throw forbidden("This account has no player profile");
  if (!user.playerConfirmedAt) throw forbidden("Your account is waiting for admin confirmation");
  return { ...user, playerId: user.playerId };
}

export async function profile(req: Request, res: Response) {
  res.json(await meService.getMyProfile(currentUser(req)));
}

export async function updateProfile(req: Request, res: Response) {
  res.json(await meService.updateMyProfile(currentUser(req), req.body, req.file));
}

export async function home(req: Request, res: Response) {
  res.json(await meService.getMyHome(confirmedPlayer(req)));
}

export async function playerOptions(_req: Request, res: Response) {
  res.json(await meService.listUnclaimedPlayers());
}

export async function setPlayer(req: Request, res: Response) {
  await meService.setMyPlayer(currentUser(req).id, req.body.playerId);
  res.status(204).end();
}

export async function listNotifications(req: Request, res: Response) {
  const { limit } = notificationListQuery.parse(req.query);
  res.json(await notifications.listNotifications(confirmedPlayer(req).id, limit));
}

export async function markRead(req: Request<{ id: string }>, res: Response) {
  await notifications.markRead(confirmedPlayer(req).id, req.params.id);
  res.status(204).end();
}

export async function markAllRead(req: Request, res: Response) {
  await notifications.markAllRead(confirmedPlayer(req).id);
  res.status(204).end();
}
