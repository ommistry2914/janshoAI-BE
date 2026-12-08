import mongoose, { Schema, Document as MongooseDocument } from "mongoose";

export interface IChatCitation {
  chunkId: string;
  chunkIndex: number;
  pageNumber?: number | null;
  snippet: string;
  score: number;
}

export interface IDocChatMessage extends MongooseDocument {
  documentId: mongoose.Types.ObjectId;
  userId: mongoose.Types.ObjectId;
  role: "user" | "assistant";
  content: string;
  citations: IChatCitation[];
  createdAt: Date;
}

const chatCitationSchema = new Schema<IChatCitation>(
  {
    chunkId: { type: String, required: true },
    chunkIndex: { type: Number, required: true },
    pageNumber: { type: Number, default: null },
    snippet: { type: String, required: true },
    score: { type: Number, required: true },
  },
  { _id: false }
);

const docChatMessageSchema = new Schema<IDocChatMessage>(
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
    role: {
      type: String,
      enum: ["user", "assistant"],
      required: true,
    },
    content: { type: String, required: true },
    citations: { type: [chatCitationSchema], default: [] },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

docChatMessageSchema.index({ documentId: 1, userId: 1, createdAt: 1 });

export const DocChatMessageModel = mongoose.model<IDocChatMessage>(
  "DocChatMessage",
  docChatMessageSchema
);
