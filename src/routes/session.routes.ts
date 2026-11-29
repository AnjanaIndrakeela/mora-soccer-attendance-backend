import { Router } from "express";
import * as sessions from "../controllers/session.controller.js";
import { requireAdmin, requireAuth, requireRole } from "../middleware/auth.middleware.js";
import { validateBody } from "../middleware/validate.middleware.js";
import {
  batchApproveSchema,
  batchRejectSchema,
  manualAttendanceSchema,
  rejectRequestSchema,
  sessionCreateSchema,
  sessionUpdateSchema,
} from "../schemas/index.js";

const router = Router();

router.use(requireAuth, requireRole("ADMIN", "MANAGER"));

router.get("/", sessions.list);
router.get("/:id", sessions.get);
// Managers create session requests and may edit or withdraw their own until approved; the service checks.
router.post("/", validateBody(sessionCreateSchema), sessions.create);
router.patch("/:id", validateBody(sessionUpdateSchema), sessions.update);
router.delete("/:id", sessions.remove);
router.post("/:id/approve", requireAdmin, sessions.approve);
router.post("/:id/reject", requireAdmin, validateBody(rejectRequestSchema), sessions.reject);
router.get("/:id/qr", requireAdmin, sessions.qr);
router.post("/:id/end", requireAdmin, sessions.end);
// Managers see and review their own batch only; the service enforces the scope.
router.get("/:id/attendance", requireRole("ADMIN", "MANAGER"), sessions.attendance);
router.post("/:id/attendance", requireAdmin, validateBody(manualAttendanceSchema), sessions.setAttendance);
router.post("/:id/approve-all", requireAdmin, sessions.approveAll);
router.post("/:id/finalize", requireAdmin, sessions.finalize);
// Batch attendance lists: managers send their batch's reviewed list; the admin approves or sends it back.
router.get("/:id/batch-lists", sessions.batchLists);
router.post("/:id/batch-lists/submit", sessions.submitBatchList);
router.post("/:id/batch-lists/approve", requireAdmin, validateBody(batchApproveSchema), sessions.approveBatchList);
router.post("/:id/batch-lists/reject", requireAdmin, validateBody(batchRejectSchema), sessions.rejectBatchList);

export default router;
