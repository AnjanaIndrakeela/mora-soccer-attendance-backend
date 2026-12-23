import type { Request, Response } from "express";
import { currentUser } from "../middleware/auth.middleware.js";
import * as userService from "../services/user.service.js";

export async function listPending(req: Request, res: Response) {
  res.json(await userService.listPendingClaims(currentUser(req)));
}

export async function confirm(req: Request<{ id: string }>, res: Response) {
  await userService.confirmClaim(req.params.id, currentUser(req));
  res.status(204).end();
}

export async function setRole(req: Request<{ id: string }>, res: Response) {
  await userService.setRole(req.params.id, req.body.role);
  res.status(204).end();
}

export async function reject(req: Request<{ id: string }>, res: Response) {
  await userService.rejectClaim(req.params.id, currentUser(req));
  res.status(204).end();
}

export async function deleteAccount(req: Request<{ id: string }>, res: Response) {
  await userService.deleteAccount(req.params.id);
  res.status(204).end();
}
