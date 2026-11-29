import { Router } from "express";
import * as tournaments from "../controllers/tournament.controller.js";
import { requireAdmin, requireAuth, requireRole } from "../middleware/auth.middleware.js";
import { validateBody } from "../middleware/validate.middleware.js";
import { matchCreateSchema, tournamentCreateSchema, tournamentUpdateSchema } from "../schemas/index.js";

const router = Router();

router.use(requireAuth, requireRole("ADMIN", "MANAGER"));

router.get("/", tournaments.list);
router.get("/:id", tournaments.get);
router.post("/", requireAdmin, validateBody(tournamentCreateSchema), tournaments.create);
router.patch("/:id", requireAdmin, validateBody(tournamentUpdateSchema), tournaments.update);
router.delete("/:id", requireAdmin, tournaments.remove);
// Managers can request matches; they wait for admin approval.
router.post("/:id/matches", validateBody(matchCreateSchema.omit({ tournamentId: true })), tournaments.addMatch);

export default router;
