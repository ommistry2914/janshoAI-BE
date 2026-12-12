import mongoose, { Schema, Document as MongooseDocument } from "mongoose";

export interface IAssistantMessage extends MongooseDocument {
  userId: mongoose.Types.ObjectId;
  role: "user" | "assistant";
  content: string;
  createdAt: Date;
}

const assistantMessageSchema = new Schema<IAssistantMessage>(
  {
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
    content: {
      type: String,
      required: true,
    },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

assistantMessageSchema.index({ userId: 1, createdAt: 1 });

export const AssistantMessageModel = mongoose.model<IAssistantMessage>(
  "AssistantMessage",
  assistantMessageSchema
);
