import mongoose from "mongoose";
import { Readable } from "stream";
import config from "../config/db";
import { ApiError } from "../utils/ApiError";
import { FirebaseStorageService } from "./firebaseStorage.service";
import logger from "../utils/logger";

export type StorageProvider = "mongodb" | "supabase" | "firebase";

const GRIDFS_BUCKET_NAME = "doc_files";

function getGridFsBucket() {
  const db = mongoose.connection.db;
  if (!db) {
    throw new ApiError(503, "Database connection not ready for GridFS storage");
  }
  return new mongoose.mongo.GridFSBucket(db, { bucketName: GRIDFS_BUCKET_NAME });
}

function ensureSupabaseConfig() {
  if (!config.SUPABASE_URL || !config.SUPABASE_SERVICE_ROLE_KEY || !config.SUPABASE_STORAGE_BUCKET) {
    throw new ApiError(
      503,
      "Supabase Storage is not configured. Set SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, and SUPABASE_STORAGE_BUCKET."
    );
  }
}

function encodeStoragePath(storagePath: string): string {
  return storagePath
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

export const StorageService = {
  getActiveProvider(): StorageProvider {
    return config.STORAGE_PROVIDER || "mongodb";
  },

  /**
   * Saves a Buffer directly into MongoDB GridFS and returns the GridFS file ObjectId string.
   */
  async saveBufferToGridFs(params: {
    buffer: Buffer;
    fileName: string;
    mimeType: string;
    metadata?: Record<string, any>;
  }): Promise<string> {
    const bucket = getGridFsBucket();
    const uploadStream = bucket.openUploadStream(params.fileName, {
      metadata: {
        mimeType: params.mimeType,
        ...(params.metadata || {}),
      },
    });

    await new Promise<void>((resolve, reject) => {
      Readable.from(params.buffer)
        .pipe(uploadStream)
        .on("error", reject)
        .on("finish", () => resolve());
    });

    return uploadStream.id.toString();
  },

  /**
   * Opens a GridFS read stream for streaming private previews/downloads.
   */
  openGridFsReadStream(gridFsFileId: string) {
    const bucket = getGridFsBucket();
    return bucket.openDownloadStream(new mongoose.Types.ObjectId(gridFsFileId));
  },

  /**
   * Issues a signed upload URL when using cloud object storage (Supabase / Firebase).
   */
  async createSignedUploadUrl(params: {
    provider: StorageProvider;
    storagePath: string;
    mimeType: string;
  }): Promise<{ uploadUrl: string; requiredHeaders: Record<string, string> }> {
    if (params.provider === "firebase") {
      const uploadUrl = await FirebaseStorageService.createSignedUploadUrl({
        storagePath: params.storagePath,
        mimeType: params.mimeType,
        expiresInMinutes: 15,
      });
      return {
        uploadUrl,
        requiredHeaders: { "Content-Type": params.mimeType },
      };
    }

    if (params.provider === "supabase") {
      ensureSupabaseConfig();
      const encoded = encodeStoragePath(params.storagePath);
      const res = await fetch(
        `${config.SUPABASE_URL}/storage/v1/object/upload/sign/${config.SUPABASE_STORAGE_BUCKET}/${encoded}`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${config.SUPABASE_SERVICE_ROLE_KEY}`,
            apikey: config.SUPABASE_SERVICE_ROLE_KEY,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({}),
        }
      );
      const data: any = await res.json().catch(() => ({}));
      if (!res.ok || !data?.url) {
        throw new ApiError(
          502,
          `Supabase signed upload URL failed: ${data?.message || data?.error || res.statusText}`
        );
      }
      const uploadUrl = data.url.startsWith("http")
        ? data.url
        : `${config.SUPABASE_URL}/storage/v1${data.url}`;
      return {
        uploadUrl,
        requiredHeaders: { "Content-Type": params.mimeType },
      };
    }

    throw new ApiError(400, "Signed URL not applicable for MongoDB GridFS provider");
  },

  /**
   * Downloads the stored document bytes as a Buffer for text extraction.
   */
  async downloadFileBuffer(params: {
    provider: StorageProvider;
    storagePath: string;
    gridFsFileId?: string;
  }): Promise<Buffer> {
    if (params.provider === "mongodb") {
      if (!params.gridFsFileId) {
        throw new ApiError(404, "Uploaded file not found in database storage");
      }
      const stream = this.openGridFsReadStream(params.gridFsFileId);
      const chunks: Buffer[] = [];
      for await (const chunk of stream) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      return Buffer.concat(chunks);
    }

    if (params.provider === "firebase") {
      return FirebaseStorageService.downloadFileBuffer(params.storagePath);
    }

    if (params.provider === "supabase") {
      ensureSupabaseConfig();
      const encoded = encodeStoragePath(params.storagePath);
      const res = await fetch(
        `${config.SUPABASE_URL}/storage/v1/object/${config.SUPABASE_STORAGE_BUCKET}/${encoded}`,
        {
          headers: {
            Authorization: `Bearer ${config.SUPABASE_SERVICE_ROLE_KEY}`,
            apikey: config.SUPABASE_SERVICE_ROLE_KEY,
          },
        }
      );
      if (!res.ok) {
        throw new ApiError(404, "Uploaded file not found in Supabase Storage");
      }
      const arrayBuf = await res.arrayBuffer();
      return Buffer.from(arrayBuf);
    }

    throw new ApiError(400, `Unsupported storage provider: ${params.provider}`);
  },

  /**
   * Checks file existence and actual size in external storage.
   */
  async verifyExternalUpload(params: {
    provider: StorageProvider;
    storagePath: string;
  }): Promise<{ exists: boolean; size: number }> {
    if (params.provider === "firebase") {
      const meta = await FirebaseStorageService.getFileMetadata(params.storagePath);
      return { exists: meta.exists, size: meta.size };
    }

    if (params.provider === "supabase") {
      ensureSupabaseConfig();
      const encoded = encodeStoragePath(params.storagePath);
      const res = await fetch(
        `${config.SUPABASE_URL}/storage/v1/object/info/${config.SUPABASE_STORAGE_BUCKET}/${encoded}`,
        {
          headers: {
            Authorization: `Bearer ${config.SUPABASE_SERVICE_ROLE_KEY}`,
            apikey: config.SUPABASE_SERVICE_ROLE_KEY,
          },
        }
      );
      if (!res.ok) return { exists: false, size: 0 };
      const data: any = await res.json().catch(() => ({}));
      return {
        exists: true,
        size: Number(data?.metadata?.size || data?.size || 0),
      };
    }

    return { exists: true, size: 0 };
  },

  /**
   * Returns a signed URL for Supabase/Firebase, or signals proxy streaming for MongoDB GridFS.
   */
  async getPreviewInfo(params: {
    provider: StorageProvider;
    storagePath: string;
    fileName: string;
    download?: boolean;
  }): Promise<{ previewMode: "url" | "proxy"; url?: string }> {
    if (params.provider === "mongodb") {
      return { previewMode: "proxy" };
    }

    if (params.provider === "firebase") {
      const url = await FirebaseStorageService.createSignedReadUrl({
        storagePath: params.storagePath,
        fileName: params.fileName,
        download: params.download,
        expiresInMinutes: 15,
      });
      return { previewMode: "url", url };
    }

    if (params.provider === "supabase") {
      ensureSupabaseConfig();
      const encoded = encodeStoragePath(params.storagePath);
      const res = await fetch(
        `${config.SUPABASE_URL}/storage/v1/object/sign/${config.SUPABASE_STORAGE_BUCKET}/${encoded}`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${config.SUPABASE_SERVICE_ROLE_KEY}`,
            apikey: config.SUPABASE_SERVICE_ROLE_KEY,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            expiresIn: 900,
            ...(params.download ? { download: params.fileName } : {}),
          }),
        }
      );
      const data: any = await res.json().catch(() => ({}));
      if (!res.ok || !data?.signedURL) {
        throw new ApiError(502, "Failed to generate Supabase preview URL");
      }
      const url = data.signedURL.startsWith("http")
        ? data.signedURL
        : `${config.SUPABASE_URL}/storage/v1${data.signedURL}`;
      return { previewMode: "url", url };
    }

    return { previewMode: "proxy" };
  },

  /**
   * Deletes the stored object cleanly from whichever provider owns the document.
   */
  async deleteStoredFile(params: {
    provider: StorageProvider;
    storagePath: string;
    gridFsFileId?: string;
  }): Promise<void> {
    try {
      if (params.provider === "mongodb") {
        if (params.gridFsFileId) {
          const bucket = getGridFsBucket();
          await bucket
            .delete(new mongoose.Types.ObjectId(params.gridFsFileId))
            .catch(() => undefined);
        }
        return;
      }

      if (params.provider === "firebase") {
        await FirebaseStorageService.deleteStorageFile(params.storagePath);
        return;
      }

      if (params.provider === "supabase") {
        ensureSupabaseConfig();
        const encoded = encodeStoragePath(params.storagePath);
        await fetch(
          `${config.SUPABASE_URL}/storage/v1/object/${config.SUPABASE_STORAGE_BUCKET}/${encoded}`,
          {
            method: "DELETE",
            headers: {
              Authorization: `Bearer ${config.SUPABASE_SERVICE_ROLE_KEY}`,
              apikey: config.SUPABASE_SERVICE_ROLE_KEY,
            },
          }
        );
      }
    } catch (error: any) {
      logger.warn(
        `Failed to delete stored file (${params.provider}): ${error?.message || error}`
      );
    }
  },
};
