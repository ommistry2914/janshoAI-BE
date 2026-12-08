import mongoose, { Schema, Document as MongooseDocument } from "mongoose";

export interface IUploadTempChunk extends MongooseDocument {
  documentId: mongoose.Types.ObjectId;
  userId: mongoose.Types.ObjectId;
  chunkIndex: number;
  totalChunks: number;
  data: Buffer;
  createdAt: Date;
}

const uploadTempChunkSchema = new Schema<IUploadTempChunk>({
  documentId: {
    type: Schema.Types.ObjectId,
    ref: "Document",
    required: true,
    index: true,
  },
  userId: {
    type: Schema.Types.ObjectId,
    ref: "User",
    required: true,
  },
  chunkIndex: { type: Number, required: true },
  totalChunks: { type: Number, required: true },
  data: { type: Buffer, required: true },
  createdAt: { type: Date, default: Date.now, expires: 3600 }, // Auto-expire abandoned chunks after 1h
});

uploadTempChunkSchema.index({ documentId: 1, chunkIndex: 1 }, { unique: true });

export const UploadTempChunkModel = mongoose.model<IUploadTempChunk>(
  "UploadTempChunk",
  uploadTempChunkSchema
);
