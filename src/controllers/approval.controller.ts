import type { Request, Response } from "express";
import { currentUser } from "../middleware/auth.middleware.js";
import * as approvals from "../services/approval.service.js";

export async function list(req: Request, res: Response) {
  res.json(await approvals.getApprovals(currentUser(req)));
}

export async function count(req: Request, res: Response) {
  res.json(await approvals.countWaiting(currentUser(req)));
}
