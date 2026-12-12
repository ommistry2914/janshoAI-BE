import { Router } from "express";
import { validate } from "../validation/validate";
import { contactSubmitSchema } from "../validation/assistant.validate";
import { submitContactMessage } from "../controllers/assistant.controller";

const router = Router();

router.post("/", validate(contactSubmitSchema), submitContactMessage);

export default router;
