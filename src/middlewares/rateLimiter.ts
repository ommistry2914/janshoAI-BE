import rateLimit from "express-rate-limit";
import { Request, Response } from "express";

// Apply rate limiting to prevent abuse / DDoS
export const rateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100, //Limit each IP to 100 requests per windowMs
  standardHeaders: true, // Return rate limit info in the RateLimit-* headers
  legacyHeaders: false, // Disable the X-RateLimit-* headers
  handler: (req: Request, res: Response) => {
    res.status(429).json({
      status: "error",
      message: "Too many requests, please try again later",
    });
  },
});

// Dedicated limiter for AI-intensive endpoints (document indexing & RAG chat)
export const aiRateLimiter = rateLimit({
  windowMs: 5 * 60 * 1000, // 5 minutes
  max: 45,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req: Request, res: Response) => {
    res.status(429).json({
      status: "error",
      message: "AI rate limit reached. Please wait a moment and try again.",
    });
  },
});
