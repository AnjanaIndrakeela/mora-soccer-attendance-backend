import type { Request, Response } from "express";
import * as service from "../services/recommendation.service.js";
import { squadRecommendationQuery } from "../schemas/index.js";

type MatchParams = Request<{ id: string }>;
export async function recommendation(req: MatchParams, res: Response) {
  const query = squadRecommendationQuery.parse(req.query);
  res.json(await service.getRecommendation(req.params.id, query.formation));
}
export async function performances(req: MatchParams, res: Response) {
  res.json(await service.savePerformances(req.params.id, req.body.performances));
}
export async function availability(req: MatchParams, res: Response) {
  res.json(await service.saveAvailability(req.params.id, req.body.players));
}
export async function setPiece(req: MatchParams, res: Response) {
  res.status(201).json(await service.addSetPiece(req.params.id, req.body));
}
export async function savePlan(req: MatchParams, res: Response) {
  res.json(await service.saveSquadPlan(req.params.id, req.body));
}
export async function playerPerformance(req: Request<{ id: string }>, res: Response) {
  res.json(await service.getPlayerPerformance(req.params.id));
}
export async function positions(req: Request<{ id: string }>, res: Response) {
  res.json(await service.savePositions(req.params.id, req.body.positions));
}
export async function setPieceAnalytics(_req: Request, res: Response) {
  res.json(await service.getSetPieceAnalytics());
}
