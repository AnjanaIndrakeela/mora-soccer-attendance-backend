import { Router } from "express";
import * as tournaments from "../controllers/tournament.controller.js";
import { requireAdmin, requireAuth } from "../middleware/auth.middleware.js";
import { validateBody } from "../middleware/validate.middleware.js";
import { matchCreateSchema, matchReportSchema, matchUpdateSchema, rejectRequestSchema } from "../schemas/index.js";
import * as recommendations from "../controllers/recommendation.controller.js";
import { availabilityBatchSchema, performanceBatchSchema, setPieceSchema, squadPlanSchema } from "../schemas/index.js";
import { requireRole } from "../middleware/auth.middleware.js";

/** Matches outside a tournament (friendlies) and edits to any match. */
const router = Router();

router.use(requireAuth, requireRole("ADMIN", "MANAGER"));

router.get("/", tournaments.listMatches);
router.get("/:id", tournaments.getMatch);
router.get("/:id/recommendation", recommendations.recommendation);
router.put("/:id/performances", requireRole("ADMIN", "MANAGER"), validateBody(performanceBatchSchema), recommendations.performances);
router.put("/:id/availability", requireRole("ADMIN", "MANAGER"), validateBody(availabilityBatchSchema), recommendations.availability);
router.post("/:id/set-pieces", requireRole("ADMIN", "MANAGER"), validateBody(setPieceSchema), recommendations.setPiece);
router.put("/:id/squad", requireRole("ADMIN", "MANAGER"), validateBody(squadPlanSchema), recommendations.savePlan);
// Managers request matches and may edit or withdraw their own until approved; the service checks.
router.post("/", validateBody(matchCreateSchema), tournaments.createMatch);
router.put("/:id/report", requireAdmin, validateBody(matchReportSchema), tournaments.setMatchReport);
router.patch("/:id", validateBody(matchUpdateSchema), tournaments.updateMatch);
router.delete("/:id", tournaments.removeMatch);
router.post("/:id/approve", requireAdmin, tournaments.approveMatch);
router.post("/:id/reject", requireAdmin, validateBody(rejectRequestSchema), tournaments.rejectMatch);

export default router;
