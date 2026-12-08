import mongoose from "mongoose";
import config from "../config/db";
import { ApiError } from "../utils/ApiError";
import { DocumentModel, IDocument } from "../models/document.model";
import { DocumentChunkModel } from "../models/documentChunk.model";
import { DocChatMessageModel, IChatCitation } from "../models/docChatMessage.model";
import { UploadTempChunkModel } from "../models/uploadTempChunk.model";
import { StorageService } from "./storage.service";
import {
  chunkParsedPages,
  countWords,
  ParsedPage,
  parseDocumentBuffer,
  resolveSupportedMimeType,
  sanitizeFileName,
} from "../utils/docParser";
import {
  embedQuery,
  embedTexts,
  extractTextWithGeminiOcr,
  generateDocumentAnalysis,
  rankChunksHybrid,
  streamGroundedAnswer,
} from "./docAi.service";
import logger from "../utils/logger";

const TIME_BUDGET_MS = 6200; // Safe margin under Vercel Hobby 10s serverless timeout
const EMBED_BATCH_SIZE = 25;
const CHUNK_UPLOAD_SIZE_BYTES = 2.5 * 1024 * 1024; // 2.5 MB (< 4.5 MB Vercel payload limit)

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function splitOcrTextIntoPages(text: string): ParsedPage[] {
  const markerRegex = /---\s*PAGE\s+(\d+)\s*---/gi;
  const parts = text.split(markerRegex);
  if (parts.length <= 1) {
    return [{ pageNumber: 1, text: text.trim() }];
  }

  const pages: ParsedPage[] = [];
  for (let i = 1; i < parts.length; i += 2) {
    const pageNum = Number(parts[i]) || pages.length + 1;
    const pageText = (parts[i + 1] || "").trim();
    if (pageText) {
      pages.push({ pageNumber: pageNum, text: pageText });
    }
  }
  return pages.length > 0 ? pages : [{ pageNumber: 1, text: text.trim() }];
}

async function findOwnedDocument(userId: string, docId: string): Promise<IDocument> {
  const doc = await DocumentModel.findOne({ _id: docId, userId });
  if (!doc) {
    throw new ApiError(404, "Document not found");
  }
  return doc;
}

export const DocumentService = {
  /**
   * Step 1: Validates metadata, creates Document record, and returns either:
   * - `uploadMode: "chunked"` (MongoDB GridFS — 100% free, zero-card, 2.5 MB slices for Vercel 4.5MB limit)
   * - `uploadMode: "signed-url"` (Supabase / Firebase direct upload)
   */
  async requestUploadUrl(
    userId: string,
    payload: { fileName: string; mimeType: string; fileSize: number }
  ) {
    const maxBytes = config.MAX_DOC_SIZE_MB * 1024 * 1024;
    if (payload.fileSize > maxBytes) {
      throw new ApiError(
        400,
        `File size exceeds the ${config.MAX_DOC_SIZE_MB} MB limit`
      );
    }

    const resolvedMimeType = resolveSupportedMimeType(
      payload.fileName,
      payload.mimeType
    );
    const sanitized = sanitizeFileName(payload.fileName);
    const docId = new mongoose.Types.ObjectId();
    const provider = StorageService.getActiveProvider();
    const storagePath = `users/${userId}/docs/${docId.toString()}/${sanitized}`;

    if (provider === "mongodb") {
      const document = await DocumentModel.create({
        _id: docId,
        userId,
        fileName: sanitized,
        originalName: payload.fileName,
        mimeType: resolvedMimeType,
        fileSize: payload.fileSize,
        storageProvider: "mongodb",
        storagePath,
        status: "uploading",
      });

      return {
        uploadMode: "chunked" as const,
        chunkSizeBytes: CHUNK_UPLOAD_SIZE_BYTES,
        document,
      };
    }

    const { uploadUrl, requiredHeaders } =
      await StorageService.createSignedUploadUrl({
        provider,
        storagePath,
        mimeType: resolvedMimeType,
      });

    const document = await DocumentModel.create({
      _id: docId,
      userId,
      fileName: sanitized,
      originalName: payload.fileName,
      mimeType: resolvedMimeType,
      fileSize: payload.fileSize,
      storageProvider: provider,
      storagePath,
      status: "uploading",
    });

    return {
      uploadMode: "signed-url" as const,
      document,
      uploadUrl,
      requiredHeaders,
    };
  },

  /**
   * Receives a <= 2.5 MB binary chunk for MongoDB GridFS storage and assembles into GridFS on final chunk.
   */
  async uploadChunk(params: {
    userId: string;
    docId: string;
    chunkIndex: number;
    totalChunks: number;
    data: Buffer;
  }) {
    const doc = await findOwnedDocument(params.userId, params.docId);
    if (doc.storageProvider !== "mongodb") {
      throw new ApiError(400, "Chunked upload is only used for MongoDB storage");
    }
    if (!Buffer.isBuffer(params.data) || params.data.byteLength === 0) {
      throw new ApiError(400, "Chunk body is empty");
    }

    const maxBytes = config.MAX_DOC_SIZE_MB * 1024 * 1024;
    if (params.data.byteLength > 4 * 1024 * 1024) {
      throw new ApiError(400, "Chunk exceeds 4 MB safety limit");
    }

    await UploadTempChunkModel.findOneAndUpdate(
      { documentId: doc._id, chunkIndex: params.chunkIndex },
      {
        $set: {
          userId: doc.userId,
          totalChunks: params.totalChunks,
          data: params.data,
          createdAt: new Date(),
        },
      },
      { upsert: true, new: true }
    );

    const chunks = await UploadTempChunkModel.find({ documentId: doc._id })
      .sort({ chunkIndex: 1 })
      .select("chunkIndex data");

    if (chunks.length < params.totalChunks) {
      return {
        completed: false,
        receivedChunks: chunks.length,
        totalChunks: params.totalChunks,
      };
    }

    const combined = Buffer.concat(chunks.map((c) => c.data));
    if (combined.byteLength > maxBytes) {
      await UploadTempChunkModel.deleteMany({ documentId: doc._id });
      throw new ApiError(
        400,
        `Uploaded file exceeds the ${config.MAX_DOC_SIZE_MB} MB limit`
      );
    }

    // Remove previous GridFS file if re-uploading
    if (doc.gridFsFileId) {
      await StorageService.deleteStoredFile({
        provider: "mongodb",
        storagePath: doc.storagePath,
        gridFsFileId: doc.gridFsFileId,
      });
    }

    const gridFsFileId = await StorageService.saveBufferToGridFs({
      buffer: combined,
      fileName: doc.fileName,
      mimeType: doc.mimeType,
      metadata: { userId: params.userId, documentId: String(doc._id) },
    });

    doc.gridFsFileId = gridFsFileId;
    doc.fileSize = combined.byteLength;
    await doc.save();

    await UploadTempChunkModel.deleteMany({ documentId: doc._id });

    return {
      completed: true,
      receivedChunks: params.totalChunks,
      totalChunks: params.totalChunks,
    };
  },

  /**
   * Step 2: Time-budgeted, resumable ingestion pipeline (parse -> chunk -> batch embed -> AI summary).
   */
  async processDocument(userId: string, docId: string) {
    const startedAt = Date.now();
    const doc = await findOwnedDocument(userId, docId);

    if (doc.status === "ready") {
      return { document: doc, completed: true };
    }

    try {
      // Phase 1: Download from active storage provider, extract text & create chunks
      if (doc.chunkCount === 0) {
        if (doc.storageProvider === "mongodb") {
          if (!doc.gridFsFileId) {
            throw new ApiError(
              400,
              "File upload is incomplete. Please upload the file first."
            );
          }
        } else {
          const meta = await StorageService.verifyExternalUpload({
            provider: doc.storageProvider,
            storagePath: doc.storagePath,
          });
          if (!meta.exists) {
            throw new ApiError(
              400,
              "File has not been uploaded to storage yet. Please upload the file first."
            );
          }
          const maxBytes = config.MAX_DOC_SIZE_MB * 1024 * 1024;
          if (meta.size > maxBytes) {
            await StorageService.deleteStoredFile({
              provider: doc.storageProvider,
              storagePath: doc.storagePath,
            });
            throw new ApiError(
              400,
              `Uploaded file exceeds the ${config.MAX_DOC_SIZE_MB} MB limit`
            );
          }
          if (meta.size > 0) doc.fileSize = meta.size;
        }

        doc.status = "processing";
        doc.errorMessage = undefined;
        await doc.save();

        const buffer = await StorageService.downloadFileBuffer({
          provider: doc.storageProvider,
          storagePath: doc.storagePath,
          gridFsFileId: doc.gridFsFileId,
        });

        let parsed = await parseDocumentBuffer(buffer, doc.mimeType);

        if (parsed.isLikelyScannedPdf && doc.mimeType === "application/pdf") {
          logger.info(`Running Gemini OCR fallback for scanned PDF: ${doc._id}`);
          const ocrText = await extractTextWithGeminiOcr(buffer, doc.mimeType);
          const ocrPages = splitOcrTextIntoPages(ocrText);
          parsed = {
            pages: ocrPages,
            fullText: ocrText,
            pageCount: Math.max(parsed.pageCount, ocrPages.length),
            wordCount: countWords(ocrText),
            isLikelyScannedPdf: false,
          };
        }

        if (!parsed.fullText || parsed.fullText.trim().length < 10) {
          throw new ApiError(
            422,
            "Could not extract readable text from this document."
          );
        }

        const chunks = chunkParsedPages(parsed.pages);
        if (chunks.length === 0) {
          throw new ApiError(422, "Document produced no indexable text chunks.");
        }

        await DocumentChunkModel.deleteMany({ documentId: doc._id });
        await DocumentChunkModel.insertMany(
          chunks.map((c) => ({
            documentId: doc._id,
            userId: doc.userId,
            chunkIndex: c.chunkIndex,
            pageNumber: c.pageNumber,
            content: c.content,
            tokenEstimate: c.tokenEstimate,
            embedding: [],
          }))
        );

        doc.pageCount = parsed.pageCount;
        doc.wordCount = parsed.wordCount;
        doc.chunkCount = chunks.length;
        doc.indexedChunks = 0;
        doc.extractedTextPreview = parsed.fullText.slice(0, 15000);
        doc.status = "indexing";
        await doc.save();
      }

      // Phase 2: Batch-embed remaining unindexed chunks within the serverless time budget
      const unindexed = await DocumentChunkModel.find({
        documentId: doc._id,
        "embedding.0": { $exists: false },
      })
        .sort({ chunkIndex: 1 })
        .select("_id content");

      if (unindexed.length > 0) {
        doc.status = "indexing";
        for (let i = 0; i < unindexed.length; i += EMBED_BATCH_SIZE) {
          if (Date.now() - startedAt > TIME_BUDGET_MS) {
            await doc.save();
            return { document: doc, completed: false };
          }

          const batch = unindexed.slice(i, i + EMBED_BATCH_SIZE);
          const vectors = await embedTexts(batch.map((c) => c.content));

          await DocumentChunkModel.bulkWrite(
            batch.map((chunk, idx) => ({
              updateOne: {
                filter: { _id: chunk._id },
                update: { $set: { embedding: vectors[idx] } },
              },
            }))
          );

          doc.indexedChunks = Math.min(
            doc.chunkCount,
            doc.indexedChunks + batch.length
          );
        }
        await doc.save();
      }

      // Phase 3: Generate structured AI insights once (cached in MongoDB)
      // Give AI insights its own fresh serverless window if parsing/embedding already used >2s
      if (!doc.analysis) {
        if (Date.now() - startedAt > 2000) {
          await doc.save();
          return { document: doc, completed: false };
        }

        const analysisSource =
          doc.extractedTextPreview ||
          (
            await DocumentChunkModel.find({ documentId: doc._id })
              .sort({ chunkIndex: 1 })
              .limit(20)
              .select("content")
          )
            .map((c) => c.content)
            .join("\n\n");

        doc.analysis = await generateDocumentAnalysis(
          analysisSource,
          doc.originalName
        );
      }

      doc.status = "ready";
      doc.indexedChunks = doc.chunkCount;
      doc.errorMessage = undefined;
      await doc.save();

      return { document: doc, completed: true };
    } catch (error: any) {
      doc.status = "failed";
      doc.errorMessage = error?.message || "Document processing failed";
      await doc.save().catch(() => undefined);
      throw error;
    }
  },

  async listDocuments(
    userId: string,
    query: { page: number; limit: number; search?: string }
  ) {
    const filter: Record<string, any> = { userId };
    if (query.search) {
      filter.originalName = { $regex: escapeRegex(query.search), $options: "i" };
    }

    const skip = (query.page - 1) * query.limit;

    const [documents, total, stats] = await Promise.all([
      DocumentModel.find(filter)
        .select("-extractedTextPreview")
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(query.limit)
        .lean(),
      DocumentModel.countDocuments(filter),
      DocumentModel.aggregate([
        { $match: { userId: new mongoose.Types.ObjectId(userId) } },
        {
          $group: {
            _id: null,
            totalBytes: { $sum: "$fileSize" },
            readyCount: {
              $sum: { $cond: [{ $eq: ["$status", "ready"] }, 1, 0] },
            },
          },
        },
      ]),
    ]);

    return {
      documents,
      pagination: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: Math.ceil(total / query.limit) || 1,
      },
      stats: {
        totalBytes: stats[0]?.totalBytes || 0,
        readyCount: stats[0]?.readyCount || 0,
      },
    };
  },

  async getDocumentDetail(userId: string, docId: string) {
    const doc = await findOwnedDocument(userId, docId);
    const messages = await DocChatMessageModel.find({
      documentId: doc._id,
      userId,
    })
      .sort({ createdAt: 1 })
      .lean();

    return {
      document: doc,
      messages,
    };
  },

  async getPreviewUrl(userId: string, docId: string, download = false) {
    const doc = await findOwnedDocument(userId, docId);
    const info = await StorageService.getPreviewInfo({
      provider: doc.storageProvider || "mongodb",
      storagePath: doc.storagePath,
      fileName: doc.originalName,
      download,
    });

    return {
      previewMode: info.previewMode,
      url: info.url || `/docs/${docId}/file`,
      mimeType: doc.mimeType,
      fileName: doc.originalName,
    };
  },

  async getDocumentFileStream(userId: string, docId: string) {
    const doc = await findOwnedDocument(userId, docId);
    if ((doc.storageProvider || "mongodb") === "mongodb") {
      if (!doc.gridFsFileId) {
        throw new ApiError(404, "File not found in database storage");
      }
      return {
        doc,
        stream: StorageService.openGridFsReadStream(doc.gridFsFileId),
      };
    }

    const buffer = await StorageService.downloadFileBuffer({
      provider: doc.storageProvider,
      storagePath: doc.storagePath,
      gridFsFileId: doc.gridFsFileId,
    });
    return { doc, buffer };
  },

  async chatWithDocument(params: {
    userId: string;
    docId: string;
    question: string;
    onCitations?: (citations: IChatCitation[]) => void;
    onToken?: (token: string) => void;
  }) {
    const doc = await findOwnedDocument(params.userId, params.docId);
    if (doc.status !== "ready") {
      throw new ApiError(
        400,
        "Document is not ready for chat yet. Please finish processing first."
      );
    }

    const [queryVector, chunks, recentHistory] = await Promise.all([
      embedQuery(params.question),
      DocumentChunkModel.find({
        documentId: doc._id,
        userId: params.userId,
      }).select("_id chunkIndex pageNumber content embedding"),
      DocChatMessageModel.find({
        documentId: doc._id,
        userId: params.userId,
      })
        .sort({ createdAt: -1 })
        .limit(6)
        .select("role content")
        .lean(),
    ]);

    if (chunks.length === 0) {
      throw new ApiError(422, "No indexed chunks found for this document.");
    }

    const ranked = rankChunksHybrid(params.question, queryVector, chunks, 6);
    const citations: IChatCitation[] = ranked.map((r) => ({
      chunkId: String(r.chunk._id),
      chunkIndex: r.chunk.chunkIndex,
      pageNumber: r.chunk.pageNumber,
      snippet:
        r.chunk.content.length > 260
          ? `${r.chunk.content.slice(0, 260).trim()}...`
          : r.chunk.content,
      score: r.score,
    }));

    params.onCitations?.(citations);

    const userMessage = await DocChatMessageModel.create({
      documentId: doc._id,
      userId: params.userId,
      role: "user",
      content: params.question,
      citations: [],
    });

    const orderedHistory = recentHistory
      .reverse()
      .map((m) => ({ role: m.role, content: m.content }));

    const answer = await streamGroundedAnswer({
      fileName: doc.originalName,
      question: params.question,
      rankedChunks: ranked,
      history: orderedHistory,
      onToken: (token) => params.onToken?.(token),
    });

    const assistantMessage = await DocChatMessageModel.create({
      documentId: doc._id,
      userId: params.userId,
      role: "assistant",
      content: answer || "I couldn't find that information in this document.",
      citations,
    });

    return {
      userMessage,
      assistantMessage,
      citations,
    };
  },

  async clearChatHistory(userId: string, docId: string) {
    const doc = await findOwnedDocument(userId, docId);
    await DocChatMessageModel.deleteMany({
      documentId: doc._id,
      userId,
    });
    return { cleared: true };
  },

  async deleteDocument(userId: string, docId: string) {
    const doc = await findOwnedDocument(userId, docId);

    await Promise.all([
      StorageService.deleteStoredFile({
        provider: doc.storageProvider || "mongodb",
        storagePath: doc.storagePath,
        gridFsFileId: doc.gridFsFileId,
      }),
      UploadTempChunkModel.deleteMany({ documentId: doc._id }),
      DocumentChunkModel.deleteMany({ documentId: doc._id }),
      DocChatMessageModel.deleteMany({ documentId: doc._id }),
      DocumentModel.deleteOne({ _id: doc._id }),
    ]);

    return { deletedId: docId };
  },
};
