import { GoogleGenAI, Type } from "@google/genai";
import config from "../config/db";
import { ApiError } from "../utils/ApiError";
import { IDocumentAnalysis } from "../models/document.model";
import { IDocumentChunk } from "../models/documentChunk.model";
import logger from "../utils/logger";

let aiClient: GoogleGenAI | null = null;

export function getAiClient(): GoogleGenAI {
  if (!config.GEMINI_API_KEY) {
    throw new ApiError(503, "GEMINI_API_KEY is not configured in environment variables");
  }
  if (!aiClient) {
    aiClient = new GoogleGenAI({ apiKey: config.GEMINI_API_KEY });
  }
  return aiClient;
}

const EMBEDDING_DIM = 768;

export function buildThinkingConfig(model: string) {
  // Gemini 3.5 Flash supports thinkingBudget: 0 for low-latency RAG; flash-lite rejects thinkingBudget
  if (model.includes("flash-lite")) {
    return undefined;
  }
  return { thinkingBudget: 0 };
}

export function getChatModelsToTry(): string[] {
  return Array.from(
    new Set([
      config.GEMINI_CHAT_MODEL || "gemini-3.5-flash-lite",
      "gemini-3.5-flash-lite",
      "gemini-3.5-flash",
    ])
  );
}

/**
 * Generates embeddings for a batch of texts in minimal API round-trips.
 * Tries configured embedding model first, falling back to text-embedding-004 if needed.
 */
export async function embedTexts(texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];
  const ai = getAiClient();

  const modelsToTry = Array.from(
    new Set([config.GEMINI_EMBEDDING_MODEL || "gemini-embedding-001", "text-embedding-004"])
  );

  let lastError: any;
  for (const model of modelsToTry) {
    try {
      const response = await ai.models.embedContent({
        model,
        contents: texts,
        config: {
          outputDimensionality: EMBEDDING_DIM,
        },
      });

      const vectors = response.embeddings?.map((item) => item.values || []) || [];
      if (vectors.length === texts.length && vectors.every((v) => v.length > 0)) {
        return vectors;
      }
      throw new Error("Incomplete embedding response returned from Gemini");
    } catch (err: any) {
      lastError = err;
      logger.warn(`Embedding attempt with model "${model}" failed: ${err?.message || err}`);
    }
  }

  throw new ApiError(
    502,
    `Failed to generate document embeddings: ${lastError?.message || "Unknown Gemini error"}`
  );
}

export async function embedQuery(query: string): Promise<number[]> {
  const [vector] = await embedTexts([query]);
  return vector;
}

/**
 * Multimodal OCR fallback for scanned PDFs where pdf-parse yields near-empty text.
 */
export async function extractTextWithGeminiOcr(
  buffer: Buffer,
  mimeType: string
): Promise<string> {
  const ai = getAiClient();
  // Cap inline base64 OCR payload to 12 MB for serverless memory safety
  if (buffer.byteLength > 12 * 1024 * 1024) {
    throw new ApiError(
      422,
      "This scanned PDF has no selectable text and exceeds the 12 MB OCR limit."
    );
  }

  let response: any;
  let lastError: any;
  for (const model of getChatModelsToTry()) {
    try {
      response = await ai.models.generateContent({
        model,
        contents: [
          {
            role: "user",
            parts: [
              {
                inlineData: {
                  mimeType,
                  data: buffer.toString("base64"),
                },
              },
              {
                text: "Extract all readable text from this document accurately, preserving headings, tables as plain text, and page breaks as `--- PAGE X ---`. Return only the extracted text.",
              },
            ],
          },
        ],
      });
      break;
    } catch (err: any) {
      lastError = err;
      logger.warn(`OCR attempt with "${model}" failed: ${err?.message || err}`);
    }
  }
  if (!response) {
    throw new ApiError(502, `OCR extraction failed: ${lastError?.message || "Unknown Gemini error"}`);
  }

  return (response.text || "").trim();
}

/**
 * Generates structured executive insights in one JSON-mode Gemini call.
 */
export async function generateDocumentAnalysis(
  textSample: string,
  fileName: string
): Promise<IDocumentAnalysis> {
  const ai = getAiClient();
  // Keep prompt compact for low latency & cost (< ~28k chars)
  const truncated =
    textSample.length > 28000
      ? `${textSample.slice(0, 20000)}\n\n...[middle omitted]...\n\n${textSample.slice(-8000)}`
      : textSample;

  let response: any;
  let lastError: any;
  for (const model of getChatModelsToTry()) {
    try {
      response = await ai.models.generateContent({
        model,
        contents: [
          {
            role: "user",
            parts: [
              {
                text: `Analyze the following document ("${fileName}") and return accurate structured insights strictly grounded in its content.\n\nDOCUMENT CONTENT:\n${truncated}`,
              },
            ],
          },
        ],
        config: {
          temperature: 0.2,
          ...(buildThinkingConfig(model)
            ? { thinkingConfig: buildThinkingConfig(model) }
            : {}),
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              summary: {
                type: Type.STRING,
                description: "Concise 3-5 sentence executive summary of the document.",
              },
              keyPoints: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description: "5-7 crisp bullet points covering the most important takeaways.",
              },
              topics: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description: "3-6 concise topic tags.",
              },
              entities: {
                type: Type.OBJECT,
                properties: {
                  people: { type: Type.ARRAY, items: { type: Type.STRING } },
                  organizations: { type: Type.ARRAY, items: { type: Type.STRING } },
                  dates: { type: Type.ARRAY, items: { type: Type.STRING } },
                  metrics: { type: Type.ARRAY, items: { type: Type.STRING } },
                },
              },
              suggestedQuestions: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description: "4 insightful questions a user can ask about this document.",
              },
              language: {
                type: Type.STRING,
                description: "Primary language of the document (e.g., English, Hindi).",
              },
            },
            required: [
              "summary",
              "keyPoints",
              "topics",
              "entities",
              "suggestedQuestions",
              "language",
            ],
          },
        },
      });
      break;
    } catch (err: any) {
      lastError = err;
      logger.warn(`Document analysis attempt with "${model}" failed: ${err?.message || err}`);
    }
  }
  if (!response) {
    throw new ApiError(
      502,
      `Failed to generate document analysis: ${lastError?.message || "Unknown Gemini error"}`
    );
  }

  const rawText = response.text || "{}";
  const parsed = JSON.parse(rawText);

  return {
    summary: parsed.summary || "Summary unavailable.",
    keyPoints: Array.isArray(parsed.keyPoints) ? parsed.keyPoints.slice(0, 8) : [],
    topics: Array.isArray(parsed.topics) ? parsed.topics.slice(0, 8) : [],
    entities: {
      people: parsed.entities?.people?.slice(0, 8) || [],
      organizations: parsed.entities?.organizations?.slice(0, 8) || [],
      dates: parsed.entities?.dates?.slice(0, 8) || [],
      metrics: parsed.entities?.metrics?.slice(0, 8) || [],
    },
    suggestedQuestions: Array.isArray(parsed.suggestedQuestions)
      ? parsed.suggestedQuestions.slice(0, 5)
      : [],
    language: parsed.language || "English",
    generatedAt: new Date(),
  };
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (!a.length || !b.length || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

function keywordOverlapBoost(query: string, content: string): number {
  const words = query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3);
  if (!words.length) return 0;
  const lower = content.toLowerCase();
  let matches = 0;
  for (const w of words) {
    if (lower.includes(w)) matches += 1;
  }
  return (matches / words.length) * 0.12;
}

export interface ScoredChunk {
  chunk: IDocumentChunk;
  score: number;
}

export function rankChunksHybrid(
  query: string,
  queryVector: number[],
  chunks: IDocumentChunk[],
  topK = 6
): ScoredChunk[] {
  return chunks
    .map((chunk) => {
      const vecScore = cosineSimilarity(queryVector, chunk.embedding || []);
      const kwScore = keywordOverlapBoost(query, chunk.content);
      return {
        chunk,
        score: Number((vecScore + kwScore).toFixed(4)),
      };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);
}

/**
 * Streams a strictly grounded answer from Gemini using retrieved chunks & recent history.
 */
export async function streamGroundedAnswer(params: {
  fileName: string;
  question: string;
  rankedChunks: ScoredChunk[];
  history: Array<{ role: "user" | "assistant"; content: string }>;
  onToken: (text: string) => void;
}): Promise<string> {
  const ai = getAiClient();

  const contextBlock = params.rankedChunks
    .map((item, idx) => {
      const pageLabel = item.chunk.pageNumber ? `Page ${item.chunk.pageNumber}` : `Section ${item.chunk.chunkIndex + 1}`;
      return `[Source ${idx + 1} | ${pageLabel}]\n${item.chunk.content}`;
    })
    .join("\n\n---\n\n");

  const systemInstruction = `You are JanshoAI Document Analyzer, a precise, helpful research assistant.
Answer the user's question about the document "${params.fileName}" using ONLY the provided context excerpts below.
Rules:
1. Cite supporting sources inline like [Page 3] or [Section 2] whenever you state facts from the document.
2. If the answer is not present in the provided context, clearly state: "I couldn't find that information in this document." Do not fabricate details.
3. Use clean markdown (bullet points, bold key terms, tables when comparing data) for readability.`;

  const contents = [
    ...params.history.slice(-6).map((msg) => ({
      role: msg.role === "assistant" ? ("model" as const) : ("user" as const),
      parts: [{ text: msg.content }],
    })),
    {
      role: "user" as const,
      parts: [
        {
          text: `CONTEXT EXCERPTS:\n${contextBlock}\n\nUSER QUESTION:\n${params.question}`,
        },
      ],
    },
  ];

  let fullAnswer = "";
  let lastError: any;

  for (const model of getChatModelsToTry()) {
    try {
      const stream = await ai.models.generateContentStream({
        model,
        contents,
        config: {
          systemInstruction,
          temperature: 0.2,
          ...(buildThinkingConfig(model)
            ? { thinkingConfig: buildThinkingConfig(model) }
            : {}),
        },
      });

      for await (const chunk of stream) {
        const text = chunk.text || "";
        if (text) {
          fullAnswer += text;
          params.onToken(text);
        }
      }
      return fullAnswer.trim();
    } catch (err: any) {
      lastError = err;
      logger.warn(`Chat stream attempt with "${model}" failed: ${err?.message || err}`);
      if (fullAnswer.length > 0) {
        // Partial tokens already streamed; avoid corrupting the response with a second stream
        break;
      }
    }
  }

  if (fullAnswer.length > 0) {
    return fullAnswer.trim();
  }

  throw new ApiError(
    502,
    `Failed to generate answer: ${lastError?.message || "Unknown Gemini error"}`
  );
}
