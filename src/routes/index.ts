import { Router } from "express";
import userRoutes from "./user.routes";
import adminRoutes from "./admin.routes";
import authRoutes from "./auth.routes";
import voiceGenerationRoutes from "./voiceGeneration.routes";
import documentRoutes from "./document.routes";
import assistantRoutes from "./assistant.routes";
import contactRoutes from "./contact.routes";

const router = Router();

router.use("/auth", authRoutes);
router.use("/users", userRoutes);
router.use("/admins", adminRoutes);
router.use("/voiceGeneration", voiceGenerationRoutes);
router.use("/docs", documentRoutes);
router.use("/assistant", assistantRoutes);
router.use("/contact", contactRoutes);

export default router;
