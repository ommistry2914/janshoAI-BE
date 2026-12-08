import { z } from "zod";

export const ALLOWED_DOC_MIME_TYPES = [
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "text/plain",
  "text/markdown",
  "text/csv",
  "application/json",
] as const;

export const ALLOWED_DOC_EXTENSIONS = [
  ".pdf",
  ".docx",
  ".txt",
  ".md",
  ".csv",
  ".json",
] as const;

export const requestUploadUrlSchema = z.object({
  fileName: z
    .string()
    .trim()
    .min(1, "File name is required")
    .max(255, "File name is too long"),
  mimeType: z
    .string()
    .trim()
    .min(1, "MIME type is required"),
  fileSize: z
    .number()
    .int()
    .positive("File size must be greater than 0"),
});

export const docIdParamSchema = z.object({
  id: z
    .string()
    .trim()
    .regex(/^[a-fA-F0-9]{24}$/, "Invalid document ID"),
});

export const docChatSchema = z.object({
  question: z
    .string()
    .trim()
    .min(1, "Question cannot be empty")
    .max(4000, "Question is too long (max 4000 characters)"),
  stream: z.boolean().optional().default(true),
});

export const listDocsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  search: z.string().trim().max(100).optional(),
});

export const uploadChunkQuerySchema = z.object({
  index: z.coerce.number().int().min(0),
  total: z.coerce.number().int().min(1).max(20),
});
