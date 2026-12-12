import { z } from "zod";

export const assistantChatSchema = z.object({
  message: z
    .string()
    .trim()
    .min(1, "Message cannot be empty")
    .max(4000, "Message is too long (max 4000 characters)"),
  stream: z.boolean().optional().default(true),
});

export const contactSubmitSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Name must be at least 2 characters")
    .max(120, "Name is too long"),
  email: z.string().trim().email("Please provide a valid email address"),
  subject: z
    .string()
    .trim()
    .max(160, "Subject is too long")
    .optional()
    .default("General Inquiry"),
  message: z
    .string()
    .trim()
    .min(5, "Message must be at least 5 characters")
    .max(3000, "Message is too long (max 3000 characters)"),
});
