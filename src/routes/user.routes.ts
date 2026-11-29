import { Router } from "express";
import * as users from "../controllers/user.controller.js";
import { requireAdmin, requireAuth, requireRole } from "../middleware/auth.middleware.js";
import { validateBody } from "../middleware/validate.middleware.js";
import { userRoleSchema } from "../schemas/index.js";

const router = Router();

router.use(requireAuth, requireRole("ADMIN", "MANAGER"));

// Managers approve sign-ups from their own batch; the service enforces the scope.
router.get("/pending", users.listPending);
router.post("/:id/confirm", users.confirm);
router.delete("/:id", users.reject);
router.patch("/:id/role", requireAdmin, validateBody(userRoleSchema), users.setRole);

export default router;
