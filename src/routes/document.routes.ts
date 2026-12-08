import express, { Router } from "express";
import { authenticate } from "../middlewares/auth.middleware";
import { aiRateLimiter } from "../middlewares/rateLimiter";
import { validate } from "../validation/validate";
import {
  docChatSchema,
  docIdParamSchema,
  listDocsQuerySchema,
  requestUploadUrlSchema,
  uploadChunkQuerySchema,
} from "../validation/document.validate";
import {
  chatWithDocument,
  clearChatHistory,
  deleteDocument,
  getDocumentDetail,
  getPreviewUrl,
  listDocuments,
  processDocument,
  requestUploadUrl,
  streamDocumentFile,
  uploadChunk,
} from "../controllers/document.controller";

const router = Router();

// All Doc Analyzer routes require authentication
router.use(authenticate);

router.post("/upload-url", validate(requestUploadUrlSchema), requestUploadUrl);
router.put(
  "/:id/chunk",
  validate(docIdParamSchema, "params"),
  validate(uploadChunkQuerySchema, "query"),
  express.raw({ type: "application/octet-stream", limit: "4mb" }),
  uploadChunk
);
router.get("/", validate(listDocsQuerySchema, "query"), listDocuments);
router.get("/:id", validate(docIdParamSchema, "params"), getDocumentDetail);
router.get("/:id/preview-url", validate(docIdParamSchema, "params"), getPreviewUrl);
router.get("/:id/file", validate(docIdParamSchema, "params"), streamDocumentFile);

router.post(
  "/:id/process",
  aiRateLimiter,
  validate(docIdParamSchema, "params"),
  processDocument
);

router.post(
  "/:id/chat",
  aiRateLimiter,
  validate(docIdParamSchema, "params"),
  validate(docChatSchema),
  chatWithDocument
);

router.delete(
  "/:id/chat",
  validate(docIdParamSchema, "params"),
  clearChatHistory
);

router.delete("/:id", validate(docIdParamSchema, "params"), deleteDocument);

export default router;
