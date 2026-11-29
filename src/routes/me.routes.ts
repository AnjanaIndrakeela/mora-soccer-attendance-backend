import { Router } from "express";
import * as me from "../controllers/me.controller.js";
import { requireAuth } from "../middleware/auth.middleware.js";

/** The signed-in player's own data. Everything except the profile needs a confirmed account. */
const router = Router();

router.use(requireAuth);

router.get("/profile", me.profile);
router.get("/home", me.home);
router.get("/notifications", me.listNotifications);
router.post("/notifications/read-all", me.markAllRead);
router.post("/notifications/:id/read", me.markRead);

export default router;
