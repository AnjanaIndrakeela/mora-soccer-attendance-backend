import { Router } from "express";
import * as stats from "../controllers/stats.controller.js";
import { requireAuth, requireRole } from "../middleware/auth.middleware.js";
import * as recommendations from "../controllers/recommendation.controller.js";

const router = Router();

router.use(requireAuth, requireRole("ADMIN", "MANAGER"));

router.get("/dashboard", stats.dashboard);
router.get("/attendance-trend", stats.attendanceTrend);
router.get("/progress", stats.progress);
router.get("/points", stats.points);
router.get("/set-pieces", recommendations.setPieceAnalytics);

export default router;
