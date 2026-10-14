import { Router } from "express";
import * as users from "../controllers/user.controller.js";
import { requireAdmin, requireAuth } from "../middleware/auth.middleware.js";
import { validateBody } from "../middleware/validate.middleware.js";
import { userRoleSchema } from "../schemas/index.js";

const router = Router();

router.use(requireAuth, requireAdmin);

router.get("/pending", users.listPending);
router.post("/:id/confirm", users.confirm);
router.patch("/:id/role", validateBody(userRoleSchema), users.setRole);
router.delete("/:id", users.reject);

export default router;
