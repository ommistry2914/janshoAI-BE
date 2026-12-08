import { Request, Response, NextFunction } from "express";
import { controllerHandler } from "../utils/controllerHandler";
import { DocumentService } from "../services/document.service";
import { ApiError } from "../utils/ApiError";
import { catchAsync } from "../utils/catchAsync";

function getUserId(req: Request): string {
  const userId = (req as any).user?.id;
  if (!userId) {
    throw new ApiError(401, "Unauthorized user");
  }
  return String(userId);
}

export const requestUploadUrl = controllerHandler(
  async (req) => {
    const userId = getUserId(req);
    return DocumentService.requestUploadUrl(userId, req.body);
  },
  {
    statusCode: 201,
    message: "Upload session initialized successfully",
  }
);

export const uploadChunk = controllerHandler(
  async (req) => {
    const userId = getUserId(req);
    const query = (req as any).validated?.query || req.query;
    return DocumentService.uploadChunk({
      userId,
      docId: String(req.params.id),
      chunkIndex: Number(query.index),
      totalChunks: Number(query.total),
      data: req.body as Buffer,
    });
  },
  {
    statusCode: 200,
    message: "Chunk uploaded successfully",
  }
);

export const processDocument = catchAsync(
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = getUserId(req);
      const result = await DocumentService.processDocument(userId, String(req.params.id));
      const statusCode = result.completed ? 200 : 202;
      res.status(statusCode).json({
        success: true,
        message: result.completed
          ? "Document processed successfully"
          : "Indexing in progress, continue batch",
        data: result,
      });
    } catch (error: any) {
      if (error instanceof ApiError) {
        return res.status(error.statusCode).json({
          success: false,
          message: error.message,
        });
      }
      next(error);
    }
  }
);

export const listDocuments = controllerHandler(
  async (req) => {
    const userId = getUserId(req);
    const query = (req as any).validated?.query || req.query;
    return DocumentService.listDocuments(userId, query);
  },
  {
    statusCode: 200,
    message: "Documents fetched successfully",
  }
);

export const getDocumentDetail = controllerHandler(
  async (req) => {
    const userId = getUserId(req);
    return DocumentService.getDocumentDetail(userId, String(req.params.id));
  },
  {
    statusCode: 200,
    message: "Document details fetched successfully",
  }
);

export const getPreviewUrl = controllerHandler(
  async (req) => {
    const userId = getUserId(req);
    const download = req.query.download === "true";
    return DocumentService.getPreviewUrl(userId, String(req.params.id), download);
  },
  {
    statusCode: 200,
    message: "Preview URL generated successfully",
  }
);

export const streamDocumentFile = catchAsync(
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = getUserId(req);
      const download = req.query.download === "true";
      const result = await DocumentService.getDocumentFileStream(
        userId,
        String(req.params.id)
      );

      const safeName = result.doc.originalName.replace(/["\r\n]/g, "");
      res.setHeader("Content-Type", result.doc.mimeType);
      res.setHeader(
        "Content-Disposition",
        `${download ? "attachment" : "inline"}; filename="${safeName}"`
      );

      if ("stream" in result && result.stream) {
        result.stream.on("error", (err) => next(err));
        result.stream.pipe(res);
        return;
      }

      if ("buffer" in result && result.buffer) {
        res.send(result.buffer);
      }
    } catch (error: any) {
      if (error instanceof ApiError) {
        return res.status(error.statusCode).json({
          success: false,
          message: error.message,
        });
      }
      next(error);
    }
  }
);

export const clearChatHistory = controllerHandler(
  async (req) => {
    const userId = getUserId(req);
    return DocumentService.clearChatHistory(userId, String(req.params.id));
  },
  {
    statusCode: 200,
    message: "Chat history cleared successfully",
  }
);

export const deleteDocument = controllerHandler(
  async (req) => {
    const userId = getUserId(req);
    return DocumentService.deleteDocument(userId, String(req.params.id));
  },
  {
    statusCode: 200,
    message: "Document deleted successfully",
  }
);

/**
 * Streams RAG responses via SSE for instant Time-To-First-Token on Vercel,
 * or returns JSON when `stream: false` is passed.
 */
export const chatWithDocument = catchAsync(
  async (req: Request, res: Response, next: NextFunction) => {
    const userId = getUserId(req);
    const docId = String(req.params.id);
    const { question, stream } = req.body;

    if (stream === false) {
      try {
        const result = await DocumentService.chatWithDocument({
          userId,
          docId,
          question,
        });
        return res.status(200).json({
          success: true,
          message: "Response generated successfully",
          data: result,
        });
      } catch (error: any) {
        if (error instanceof ApiError) {
          return res.status(error.statusCode).json({
            success: false,
            message: error.message,
          });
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
      const result = await DocumentService.chatWithDocument({
        userId,
        docId,
        question,
        onCitations: (citations) => {
          writeEvent({ type: "citations", citations });
        },
        onToken: (token) => {
          writeEvent({ type: "token", token });
        },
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
        message: error?.message || "Failed to generate answer",
      });
      res.end();
    }
  }
);
