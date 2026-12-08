import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getStorage } from "firebase-admin/storage";
import config from "../config/db";
import { ApiError } from "../utils/ApiError";
import logger from "../utils/logger";

type BucketInstance = ReturnType<ReturnType<typeof getStorage>["bucket"]>;
let storageInstance: BucketInstance | null = null;
let bucketVerified = false;

function ensureFirebaseConfig(): void {
  const missing: string[] = [];
  if (!config.FIREBASE_PROJECT_ID) missing.push("FIREBASE_PROJECT_ID");
  if (!config.FIREBASE_CLIENT_EMAIL) missing.push("FIREBASE_CLIENT_EMAIL");
  if (!config.FIREBASE_PRIVATE_KEY) missing.push("FIREBASE_PRIVATE_KEY");
  if (!config.FIREBASE_STORAGE_BUCKET) missing.push("FIREBASE_STORAGE_BUCKET");

  if (missing.length > 0) {
    throw new ApiError(
      503,
      `Firebase Storage is not configured. Missing env vars: ${missing.join(", ")}`
    );
  }
}

export function getFirebaseBucket(): BucketInstance {
  if (storageInstance) return storageInstance;

  ensureFirebaseConfig();

  if (!getApps().length) {
    initializeApp({
      credential: cert({
        projectId: config.FIREBASE_PROJECT_ID,
        clientEmail: config.FIREBASE_CLIENT_EMAIL,
        privateKey: config.FIREBASE_PRIVATE_KEY,
      }),
      storageBucket: config.FIREBASE_STORAGE_BUCKET,
    });
    logger.info("✅ Firebase Admin SDK initialized");
  }

  storageInstance = getStorage().bucket(config.FIREBASE_STORAGE_BUCKET);
  return storageInstance;
}

async function getVerifiedBucket(): Promise<BucketInstance> {
  const bucket = getFirebaseBucket();
  if (!bucketVerified) {
    const [exists] = await bucket.exists();
    if (!exists) {
      throw new ApiError(
        503,
        `Firebase Storage bucket "${config.FIREBASE_STORAGE_BUCKET}" does not exist yet. Open Firebase Console -> Build -> Storage -> Get started to initialize it.`
      );
    }
    bucketVerified = true;
  }
  return bucket;
}

export const FirebaseStorageService = {
  /**
   * Generates a V4 signed PUT URL so the browser uploads directly to Firebase Storage,
   * bypassing Vercel's 4.5 MB serverless body limit.
   */
  async createSignedUploadUrl(params: {
    storagePath: string;
    mimeType: string;
    expiresInMinutes?: number;
  }): Promise<string> {
    const bucket = await getVerifiedBucket();
    const file = bucket.file(params.storagePath);
    const expires = Date.now() + (params.expiresInMinutes ?? 15) * 60 * 1000;

    const [url] = await file.getSignedUrl({
      version: "v4",
      action: "write",
      expires,
      contentType: params.mimeType,
    });

    return url;
  },

  /**
   * Generates a short-lived V4 signed GET URL for secure private document preview/download.
   */
  async createSignedReadUrl(params: {
    storagePath: string;
    fileName?: string;
    download?: boolean;
    expiresInMinutes?: number;
  }): Promise<string> {
    const bucket = getFirebaseBucket();
    const file = bucket.file(params.storagePath);
    const expires = Date.now() + (params.expiresInMinutes ?? 15) * 60 * 1000;

    const safeName = (params.fileName || "document").replace(/["\r\n]/g, "");
    const disposition = params.download
      ? `attachment; filename="${safeName}"`
      : `inline; filename="${safeName}"`;

    const [url] = await file.getSignedUrl({
      version: "v4",
      action: "read",
      expires,
      responseDisposition: disposition,
    });

    return url;
  },

  /**
   * Verifies that the uploaded object exists in Firebase Storage and returns its size & metadata.
   */
  async getFileMetadata(storagePath: string): Promise<{
    exists: boolean;
    size: number;
    contentType?: string;
  }> {
    const bucket = getFirebaseBucket();
    const file = bucket.file(storagePath);
    const [exists] = await file.exists();
    if (!exists) {
      return { exists: false, size: 0 };
    }
    const [metadata] = await file.getMetadata();
    return {
      exists: true,
      size: Number(metadata.size || 0),
      contentType: metadata.contentType,
    };
  },

  /**
   * Downloads the object from Firebase Storage into a Buffer for text extraction.
   */
  async downloadFileBuffer(storagePath: string): Promise<Buffer> {
    const bucket = getFirebaseBucket();
    const file = bucket.file(storagePath);
    const [exists] = await file.exists();
    if (!exists) {
      throw new ApiError(404, "Uploaded file not found in Firebase Storage");
    }
    const [buffer] = await file.download();
    return buffer;
  },

  /**
   * Deletes an object from Firebase Storage (ignores if already deleted).
   */
  async deleteStorageFile(storagePath: string): Promise<void> {
    try {
      const bucket = getFirebaseBucket();
      await bucket.file(storagePath).delete({ ignoreNotFound: true });
    } catch (error: any) {
      logger.warn(`Failed to delete Firebase file ${storagePath}: ${error?.message || error}`);
    }
  },
};
