import { Router } from "express";
import * as approvals from "../controllers/approval.controller.js";
import { requireAuth, requireRole } from "../middleware/auth.middleware.js";

/** The approvals inbox: everything waiting for an admin, or a manager's own requests and batch. */
const router = Router();

router.use(requireAuth, requireRole("ADMIN", "MANAGER"));

router.get("/", approvals.list);
router.get("/count", approvals.count);

export default router;
