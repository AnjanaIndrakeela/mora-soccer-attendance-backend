import type { Request, Response } from "express";
import { currentUser } from "../middleware/auth.middleware.js";
import * as approvals from "../services/approval.service.js";
import * as profileChanges from "../services/profile-change.service.js";
import { rejectRequestSchema } from "../schemas/index.js";

export async function list(req: Request, res: Response) {
  res.json(await approvals.getApprovals(currentUser(req)));
}

export async function count(req: Request, res: Response) {
  res.json(await approvals.countWaiting(currentUser(req)));
}

export async function approveProfileChange(req: Request<{ id: string }>, res: Response) {
  res.json(await profileChanges.approveProfileChange(req.params.id, currentUser(req).id));
}

export async function rejectProfileChange(req: Request<{ id: string }>, res: Response) {
  const { reason } = rejectRequestSchema.parse(req.body);
  res.json(await profileChanges.rejectProfileChange(req.params.id, currentUser(req).id, reason));
}
