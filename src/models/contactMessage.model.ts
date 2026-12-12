import mongoose, { Schema, Document as MongooseDocument } from "mongoose";

export interface IContactMessage extends MongooseDocument {
  userId?: mongoose.Types.ObjectId;
  name: string;
  email: string;
  subject: string;
  message: string;
  createdAt: Date;
}

const contactMessageSchema = new Schema<IContactMessage>(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: false,
      index: true,
    },
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, trim: true, lowercase: true },
    subject: { type: String, default: "General Inquiry", trim: true },
    message: { type: String, required: true, trim: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

contactMessageSchema.index({ createdAt: -1 });

export const ContactMessageModel = mongoose.model<IContactMessage>(
  "ContactMessage",
  contactMessageSchema
);
