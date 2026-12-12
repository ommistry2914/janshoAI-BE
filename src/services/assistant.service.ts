import { AssistantMessageModel } from "../models/assistantMessage.model";
import { ContactMessageModel } from "../models/contactMessage.model";
import { ApiError } from "../utils/ApiError";
import logger from "../utils/logger";
import {
  buildThinkingConfig,
  getAiClient,
  getChatModelsToTry,
} from "./docAi.service";

export const AssistantService = {
  async getHistory(userId: string) {
    const messages = await AssistantMessageModel.find({ userId })
      .sort({ createdAt: 1 })
      .limit(60)
      .lean();
    return { messages };
  },

  async clearHistory(userId: string) {
    await AssistantMessageModel.deleteMany({ userId });
    return { cleared: true };
  },

  async chat(params: {
    userId: string;
    message: string;
    onToken?: (token: string) => void;
  }) {
    const ai = getAiClient();
    const recent = await AssistantMessageModel.find({ userId: params.userId })
      .sort({ createdAt: -1 })
      .limit(10)
      .select("role content")
      .lean();

    const userMessage = await AssistantMessageModel.create({
      userId: params.userId,
      role: "user",
      content: params.message,
    });

    const historyContents = recent.reverse().map((m) => ({
      role: m.role === "assistant" ? ("model" as const) : ("user" as const),
      parts: [{ text: m.content }],
    }));

    const contents = [
      ...historyContents,
      { role: "user" as const, parts: [{ text: params.message }] },
    ];

    const systemInstruction = `You are JanshoAI Assistant, a crisp, helpful AI productivity companion for writing, summarizing, coding, learning, and brainstorming.
Use clean Markdown (headings, bullet points, code blocks) when helpful. Be concise, accurate, and direct.`;

    let fullAnswer = "";
    let lastError: any;

    for (const model of getChatModelsToTry()) {
      try {
        const thinkingCfg = buildThinkingConfig(model);
        const stream = await ai.models.generateContentStream({
          model,
          contents,
          config: {
            systemInstruction,
            temperature: 0.4,
            ...(thinkingCfg ? { thinkingConfig: thinkingCfg } : {}),
          },
        });

        for await (const chunk of stream) {
          const text = chunk.text || "";
          if (text) {
            fullAnswer += text;
            params.onToken?.(text);
          }
        }
        break;
      } catch (err: any) {
        lastError = err;
        logger.warn(
          `Assistant stream attempt with "${model}" failed: ${err?.message || err}`
        );
        if (fullAnswer.length > 0) break;
      }
    }

    if (!fullAnswer.trim()) {
      throw new ApiError(
        502,
        `Failed to generate assistant response: ${lastError?.message || "Unknown Gemini error"}`
      );
    }

    const assistantMessage = await AssistantMessageModel.create({
      userId: params.userId,
      role: "assistant",
      content: fullAnswer.trim(),
    });

    return { userMessage, assistantMessage };
  },

  async submitContact(payload: {
    userId?: string;
    name: string;
    email: string;
    subject: string;
    message: string;
  }) {
    const entry = await ContactMessageModel.create({
      userId: payload.userId,
      name: payload.name,
      email: payload.email,
      subject: payload.subject || "General Inquiry",
      message: payload.message,
    });

    return {
      id: String(entry._id),
      submittedAt: entry.createdAt,
    };
  },
};
