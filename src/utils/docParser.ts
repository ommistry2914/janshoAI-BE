import path from "path";
import mammoth from "mammoth";
import { ApiError } from "../utils/ApiError";

// Import internal module directly to avoid pdf-parse's index.js test-file bug in serverless bundles
// eslint-disable-next-line @typescript-eslint/no-var-requires
const pdfParse = require("pdf-parse/lib/pdf-parse.js");

export interface ParsedPage {
  pageNumber: number | null;
  text: string;
}

export interface ParsedDocumentResult {
  pages: ParsedPage[];
  fullText: string;
  pageCount: number;
  wordCount: number;
  isLikelyScannedPdf: boolean;
}

export interface TextChunk {
  chunkIndex: number;
  pageNumber: number | null;
  content: string;
  tokenEstimate: number;
}

const MIME_BY_EXT: Record<string, string> = {
  ".pdf": "application/pdf",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".csv": "text/csv",
  ".json": "application/json",
};

export function sanitizeFileName(name: string): string {
  const base = path.basename(name).replace(/[^a-zA-Z0-9._-]/g, "_");
  return base.slice(0, 120) || "document";
}

export function resolveSupportedMimeType(fileName: string, mimeType: string): string {
  const ext = path.extname(fileName).toLowerCase();
  const normalizedMime = mimeType.toLowerCase().split(";")[0].trim();

  if (ext && MIME_BY_EXT[ext]) {
    return MIME_BY_EXT[ext];
  }
  if (Object.values(MIME_BY_EXT).includes(normalizedMime)) {
    return normalizedMime;
  }
  throw new ApiError(
    400,
    "Unsupported file type. Allowed formats: PDF, DOCX, TXT, MD, CSV, JSON."
  );
}

function cleanText(raw: string): string {
  return raw
    .replace(/\r\n/g, "\n")
    .replace(/\u0000/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

/**
 * Extracts text from PDF, DOCX, or UTF-8 text files while preserving page boundaries for PDFs.
 */
export async function parseDocumentBuffer(
  buffer: Buffer,
  mimeType: string
): Promise<ParsedDocumentResult> {
  if (mimeType === "application/pdf") {
    const pages: ParsedPage[] = [];
    let currentPage = 0;

    const options = {
      pagerender: async (pageData: any) => {
        currentPage += 1;
        const pageNum = currentPage;
        const textContent = await pageData.getTextContent({
          normalizeWhitespace: false,
          disableCombineTextItems: false,
        });

        let lastY: number | undefined;
        let text = "";
        for (const item of textContent.items) {
          if (lastY === undefined || lastY === item.transform[5]) {
            text += item.str;
          } else {
            text += "\n" + item.str;
          }
          lastY = item.transform[5];
        }

        const cleaned = cleanText(text);
        if (cleaned) {
          pages.push({ pageNumber: pageNum, text: cleaned });
        }
        return cleaned;
      },
    };

    const data = await pdfParse(buffer, options);
    const pageCount = data?.numpages || pages.length || 1;
    const fullText = cleanText(
      pages.length > 0 ? pages.map((p) => p.text).join("\n\n") : data?.text || ""
    );

    if (pages.length === 0 && fullText) {
      pages.push({ pageNumber: 1, text: fullText });
    }

    const isLikelyScannedPdf =
      fullText.length < 40 || fullText.length / Math.max(pageCount, 1) < 25;

    return {
      pages,
      fullText,
      pageCount,
      wordCount: countWords(fullText),
      isLikelyScannedPdf,
    };
  }

  if (
    mimeType ===
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  ) {
    const result = await mammoth.extractRawText({ buffer });
    const fullText = cleanText(result.value || "");
    const pages: ParsedPage[] = fullText ? [{ pageNumber: null, text: fullText }] : [];
    return {
      pages,
      fullText,
      pageCount: Math.max(1, Math.ceil(countWords(fullText) / 350)),
      wordCount: countWords(fullText),
      isLikelyScannedPdf: false,
    };
  }

  // Plain text formats: TXT, MD, CSV, JSON
  const fullText = cleanText(buffer.toString("utf-8"));
  const pages: ParsedPage[] = fullText ? [{ pageNumber: null, text: fullText }] : [];
  return {
    pages,
    fullText,
    pageCount: Math.max(1, Math.ceil(countWords(fullText) / 400)),
    wordCount: countWords(fullText),
    isLikelyScannedPdf: false,
  };
}

/**
 * Sentence-aware overlapping chunker that preserves pageNumber metadata
 * and caps chunk size for fast, accurate RAG retrieval.
 */
export function chunkParsedPages(
  pages: ParsedPage[],
  options?: { chunkSize?: number; overlap?: number; maxChunks?: number }
): TextChunk[] {
  const chunkSize = options?.chunkSize ?? 1100;
  const overlap = options?.overlap ?? 180;
  const maxChunks = options?.maxChunks ?? 250;

  const chunks: TextChunk[] = [];
  let chunkIndex = 0;

  for (const page of pages) {
    const text = page.text.trim();
    if (!text) continue;

    let start = 0;
    while (start < text.length && chunks.length < maxChunks) {
      let end = Math.min(start + chunkSize, text.length);

      // Try to snap to a sentence or paragraph boundary if not at end of text
      if (end < text.length) {
        const windowText = text.slice(start, end);
        const lastBreak = Math.max(
          windowText.lastIndexOf("\n\n"),
          windowText.lastIndexOf(". "),
          windowText.lastIndexOf("? "),
          windowText.lastIndexOf("! "),
          windowText.lastIndexOf("\n")
        );
        if (lastBreak > chunkSize * 0.55) {
          end = start + lastBreak + 1;
        }
      }

      const content = text.slice(start, end).trim();
      if (content.length >= 20 || chunks.length === 0) {
        chunks.push({
          chunkIndex,
          pageNumber: page.pageNumber,
          content,
          tokenEstimate: Math.ceil(content.length / 4),
        });
        chunkIndex += 1;
      }

      if (end >= text.length) break;
      const nextStart = end - overlap;
      start = nextStart > start ? nextStart : end;
    }

    if (chunks.length >= maxChunks) break;
  }

  return chunks;
}
