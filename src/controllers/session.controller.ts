import type { Request, Response } from "express";
import { currentUser } from "../middleware/auth.middleware.js";
import { attendPreviewQuery, googleFormAttendanceSchema, sessionListQuery } from "../schemas/index.js";
import * as batchListService from "../services/batch-list.service.js";
import * as sessionService from "../services/session.service.js";
import { env } from "../config/env.js";
import { timingSafeEqual } from "node:crypto";
import { unauthorized } from "../lib/http-error.js";

type IdParams = Request<{ id: string }>;

export async function list(req: Request, res: Response) {
  res.json(await sessionService.listSessions(sessionListQuery.parse(req.query)));
}

export async function get(req: IdParams, res: Response) {
  res.json(await sessionService.getSession(req.params.id, currentUser(req)));
}

export async function create(req: Request, res: Response) {
  res.status(201).json(await sessionService.createSession(req.body, currentUser(req)));
}

export async function update(req: IdParams, res: Response) {
  res.json(await sessionService.updateSession(req.params.id, req.body, currentUser(req)));
}

export async function remove(req: IdParams, res: Response) {
  await sessionService.deleteSession(req.params.id, currentUser(req));
  res.status(204).end();
}

export async function approve(req: IdParams, res: Response) {
  res.json(await sessionService.approveSession(req.params.id, currentUser(req)));
}

export async function reject(req: IdParams, res: Response) {
  res.json(await sessionService.rejectSession(req.params.id, req.body.reason, currentUser(req)));
}

export async function batchLists(req: IdParams, res: Response) {
  res.json(await batchListService.listBatchLists(req.params.id, currentUser(req)));
}

export async function submitBatchList(req: IdParams, res: Response) {
  res.status(201).json(await batchListService.submitBatchList(req.params.id, currentUser(req)));
}

export async function approveBatchList(req: IdParams, res: Response) {
  res.json(await batchListService.approveBatchList(req.params.id, req.body.batch, currentUser(req)));
}

export async function rejectBatchList(req: IdParams, res: Response) {
  res.json(await batchListService.rejectBatchList(req.params.id, req.body.batch, req.body.note, currentUser(req)));
}

export async function qr(req: IdParams, res: Response) {
  res.json(await sessionService.getSessionQr(req.params.id));
}

export async function end(req: IdParams, res: Response) {
  res.json(await sessionService.endSession(req.params.id));
}

export async function attendance(req: IdParams, res: Response) {
  res.json(await sessionService.listSessionAttendance(req.params.id, currentUser(req)));
}

export async function setAttendance(req: IdParams, res: Response) {
  const { playerId, status } = req.body;
  res.json(await sessionService.setPlayerAttendance(req.params.id, playerId, status, currentUser(req).id));
}

export async function approveAll(req: IdParams, res: Response) {
  res.json(await sessionService.approveAllPending(req.params.id, currentUser(req).id));
}

export async function finalize(req: IdParams, res: Response) {
  res.json(await sessionService.finalizeSession(req.params.id));
}

export async function review(req: IdParams, res: Response) {
  res.json(await sessionService.reviewAttendance(req.params.id, req.body.status, currentUser(req)));
}

export async function attendPreview(req: Request<{ sessionId: string }>, res: Response) {
  const { t } = attendPreviewQuery.parse(req.query);
  res.json(await sessionService.getCheckInPreview(currentUser(req), req.params.sessionId, t));
}

export async function attend(req: Request, res: Response) {
  res.status(201).json(await sessionService.attend(currentUser(req), req.body.sessionId, req.body.token, req.body.present));
}

export async function googleFormWebhook(req: Request, res: Response) {
  const supplied = req.header("x-google-forms-secret") ?? "";
  const expected = env.googleFormsWebhookSecret ?? "";
  if (!expected || supplied.length !== expected.length || !timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))) throw unauthorized();
  res.status(201).json(await sessionService.importGoogleFormAttendance(googleFormAttendanceSchema.parse(req.body)));
}

export async function googleFormAccess(req: Request<{ sessionId: string }>, res: Response) {
  res.setHeader("Cache-Control", "no-store");
  res.json(await sessionService.getGoogleFormAccess(req.params.sessionId));
}
