import mongoose, { Schema, Document as MongooseDocument } from "mongoose";

export type DocumentStatus =
  | "uploading"
  | "processing"
  | "indexing"
  | "ready"
  | "failed";

export interface IDocumentEntities {
  people: string[];
  organizations: string[];
  dates: string[];
  metrics: string[];
}

export interface IDocumentAnalysis {
  summary: string;
  keyPoints: string[];
  topics: string[];
  entities: IDocumentEntities;
  suggestedQuestions: string[];
  language: string;
  generatedAt: Date;
}

export interface IDocument extends MongooseDocument {
  userId: mongoose.Types.ObjectId;
  fileName: string;
  originalName: string;
  mimeType: string;
  fileSize: number;
  storageProvider: "mongodb" | "supabase" | "firebase";
  storagePath: string;
  gridFsFileId?: string;
  pageCount: number;
  wordCount: number;
  chunkCount: number;
  indexedChunks: number;
  status: DocumentStatus;
  errorMessage?: string;
  extractedTextPreview?: string;
  analysis?: IDocumentAnalysis;
  createdAt: Date;
  updatedAt: Date;
}

const documentEntitiesSchema = new Schema<IDocumentEntities>(
  {
    people: { type: [String], default: [] },
    organizations: { type: [String], default: [] },
    dates: { type: [String], default: [] },
    metrics: { type: [String], default: [] },
  },
  { _id: false }
);

const documentAnalysisSchema = new Schema<IDocumentAnalysis>(
  {
    summary: { type: String, required: true },
    keyPoints: { type: [String], default: [] },
    topics: { type: [String], default: [] },
    entities: { type: documentEntitiesSchema, default: () => ({}) },
    suggestedQuestions: { type: [String], default: [] },
    language: { type: String, default: "English" },
    generatedAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const documentSchema = new Schema<IDocument>(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    fileName: { type: String, required: true },
    originalName: { type: String, required: true },
    mimeType: { type: String, required: true },
    fileSize: { type: Number, required: true },
    storageProvider: {
      type: String,
      enum: ["mongodb", "supabase", "firebase"],
      default: "mongodb",
    },
    storagePath: { type: String, required: true, unique: true },
    gridFsFileId: { type: String },
    pageCount: { type: Number, default: 0 },
    wordCount: { type: Number, default: 0 },
    chunkCount: { type: Number, default: 0 },
    indexedChunks: { type: Number, default: 0 },
    status: {
      type: String,
      enum: ["uploading", "processing", "indexing", "ready", "failed"],
      default: "uploading",
      index: true,
    },
    errorMessage: { type: String },
    extractedTextPreview: { type: String },
    analysis: { type: documentAnalysisSchema },
  },
  { timestamps: true }
);

documentSchema.index({ userId: 1, createdAt: -1 });

export const DocumentModel = mongoose.model<IDocument>("Document", documentSchema);
