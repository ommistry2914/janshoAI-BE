import mongoose, { Schema, Document as MongooseDocument } from "mongoose";

export interface IDocumentChunk extends MongooseDocument {
  documentId: mongoose.Types.ObjectId;
  userId: mongoose.Types.ObjectId;
  chunkIndex: number;
  pageNumber: number | null;
  content: string;
  tokenEstimate: number;
  embedding: number[];
  createdAt: Date;
}

const documentChunkSchema = new Schema<IDocumentChunk>(
  {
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
      index: true,
    },
    chunkIndex: { type: Number, required: true },
    pageNumber: { type: Number, default: null },
    content: { type: String, required: true },
    tokenEstimate: { type: Number, default: 0 },
    embedding: { type: [Number], default: [] },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

documentChunkSchema.index({ documentId: 1, chunkIndex: 1 });
documentChunkSchema.index({ userId: 1, documentId: 1 });

export const DocumentChunkModel = mongoose.model<IDocumentChunk>(
  "DocumentChunk",
  documentChunkSchema
);
