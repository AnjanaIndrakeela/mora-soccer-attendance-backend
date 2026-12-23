import { Router } from "express";
import * as me from "../controllers/me.controller.js";
import { requireAdmin, requireAuth } from "../middleware/auth.middleware.js";
import { uploadProfilePic } from "../middleware/upload.middleware.js";
import { validateBody } from "../middleware/validate.middleware.js";
import { myPlayerSchema, myProfileSchema } from "../schemas/index.js";

/** The signed-in player's own data. Everything except the profile needs a confirmed account. */
const router = Router();

router.use(requireAuth);

router.get("/profile", me.profile);
router.patch("/profile", uploadProfilePic, validateBody(myProfileSchema), me.updateProfile);
router.get("/home", me.home);
// Admins are often players too, but their accounts aren't created through sign-up, so they link their own roster entry.
router.get("/player-options", requireAdmin, me.playerOptions);
router.put("/player", requireAdmin, validateBody(myPlayerSchema), me.setPlayer);
router.get("/notifications", me.listNotifications);
router.post("/notifications/read-all", me.markAllRead);
router.post("/notifications/:id/read", me.markRead);

export default router;
