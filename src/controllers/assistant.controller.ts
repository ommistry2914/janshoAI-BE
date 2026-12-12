import { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import config from "../config/db";
import { ApiError } from "../utils/ApiError";
import { catchAsync } from "../utils/catchAsync";
import { controllerHandler } from "../utils/controllerHandler";
import { AssistantService } from "../services/assistant.service";

function getUserId(req: Request): string {
  const userId = (req as any).user?.id;
  if (!userId) {
    throw new ApiError(401, "Unauthorized user");
  }
  return String(userId);
}

export const getAssistantHistory = controllerHandler(
  async (req) => {
    const userId = getUserId(req);
    return AssistantService.getHistory(userId);
  },
  {
    statusCode: 200,
    message: "Assistant history fetched successfully",
  }
);

export const clearAssistantHistory = controllerHandler(
  async (req) => {
    const userId = getUserId(req);
    return AssistantService.clearHistory(userId);
  },
  {
    statusCode: 200,
    message: "Assistant history cleared successfully",
  }
);

export const chatWithAssistant = catchAsync(
  async (req: Request, res: Response, next: NextFunction) => {
    const userId = getUserId(req);
    const { message, stream } = req.body;

    if (stream === false) {
      try {
        const result = await AssistantService.chat({ userId, message });
        return res.status(200).json({
          success: true,
          message: "Response generated successfully",
          data: result,
        });
      } catch (error: any) {
        if (error instanceof ApiError) {
          return res
            .status(error.statusCode)
            .json({ success: false, message: error.message });
        }
        return next(error);
      }
    }

    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();

    const writeEvent = (payload: Record<string, any>) => {
      if (!res.writableEnded) {
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
      }
    };

    try {
      const result = await AssistantService.chat({
        userId,
        message,
        onToken: (token) => writeEvent({ type: "token", token }),
      });

      writeEvent({
        type: "done",
        userMessage: result.userMessage,
        assistantMessage: result.assistantMessage,
      });
      res.end();
    } catch (error: any) {
      writeEvent({
        type: "error",
        message: error?.message || "Failed to generate assistant response",
      });
      res.end();
    }
  }
);

export const submitContactMessage = controllerHandler(
  async (req) => {
    let userId: string | undefined;
    const authHeader = req.headers.authorization;
    if (authHeader?.startsWith("Bearer ")) {
      try {
        const decoded = jwt.verify(
          authHeader.split(" ")[1],
          config.ACCESS_SECRET!
        ) as { id?: string };
        if (decoded?.id) userId = String(decoded.id);
      } catch {
        // Public contact form submissions remain allowed if token is missing/expired
      }
    }

    return AssistantService.submitContact({
      userId,
      ...req.body,
    });
  },
  {
    statusCode: 201,
    message: "Your message has been received. We will reply within 24 hours.",
  }
);
