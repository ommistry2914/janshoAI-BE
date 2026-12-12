import { Router } from "express";
import { authenticate } from "../middlewares/auth.middleware";
import { aiRateLimiter } from "../middlewares/rateLimiter";
import { validate } from "../validation/validate";
import { assistantChatSchema } from "../validation/assistant.validate";
import {
  chatWithAssistant,
  clearAssistantHistory,
  getAssistantHistory,
} from "../controllers/assistant.controller";

const router = Router();

router.use(authenticate);

router.get("/history", getAssistantHistory);
router.delete("/history", clearAssistantHistory);
router.post(
  "/chat",
  aiRateLimiter,
  validate(assistantChatSchema),
  chatWithAssistant
);

export default router;
