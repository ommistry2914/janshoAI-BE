# JanshoAI Backend — AI Engineering Context & Coding Standards

> **Purpose:** Reference guide for AI coding assistants and engineers working in `Text-To-Speech-BE`. Every feature, bug fix, and refactor in this repository must follow these project conventions, security rules, and Vercel serverless production standards.

---

## 1. Tech Stack & Runtime Environment
- **Runtime & Language:** Node.js + TypeScript (`strict: true`, `module: commonjs` in `tsconfig.json`).
- **Framework:** Express `^5.1.0` (note Express 5 getter differences below).
- **Database & ODM:** MongoDB Atlas + Mongoose `^8`.
- **Validation:** Zod `^4`.
- **AI SDK:** `@google/genai` (Gemini generation, streaming, JSON schema mode, embeddings, TTS).
- **Logging & Security:** `winston`, `morgan`, `helmet`, `cors`, `cookie-parser`, `express-rate-limit`, `jsonwebtoken`, `bcryptjs`.
- **Hosting Target:** **Vercel Serverless Functions (Free/Hobby Plan)** via `api/index.ts` and `vercel.json`.
  - **Hard Platform Limits:** **4.5 MB** max request body payload; **10s** max execution timeout per HTTP invocation; ephemeral stateless filesystem (no persistent local disk or background cron workers inside Express).

---

## 2. Project Architecture & Layer Responsibilities

Follow strict separation of concerns across `src/`:

```text
src/
├── app.ts                 # Express app wiring (CORS, helmet, cookies, /health, /v1 DB guard, errorHandler)
├── server.ts              # Local HTTP server entry + Vercel export
├── config/db/
│   ├── index.ts           # Centralized typed environment configuration
│   └── connect.ts         # Serverless-cached MongoDB connection manager (connectDB)
├── routes/                # Route registration, auth, rate limiters, Zod validation middleware
├── validation/            # Zod schemas + Express 5-safe validate() middleware
├── controllers/           # Thin HTTP adapters (controllerHandler / catchAsync + sendResponse)
├── services/              # All business logic, DB operations, AI calls, storage adapters
├── models/                # Mongoose schemas, TS interfaces, indexes, TTLs
├── middlewares/           # authenticate (JWT), rateLimiter / aiRateLimiter, errorHandler
├── utils/                 # ApiError, catchAsync, controllerHandler, sendResponse, logger, parsers
└── scripts/               # One-off maintenance scripts (e.g., setupFirebaseCors.ts)
```

### Layer Rules
1. **Routes (`src/routes/*.routes.ts`):**
   - Register all feature routers inside `src/routes/index.ts` under `/v1`.
   - Protected routes MUST apply `authenticate` (`router.use(authenticate)` or per-route).
   - AI/compute-heavy endpoints (document indexing, RAG chat, TTS) should apply `aiRateLimiter`.
   - Validate `body`, `query`, and `params` with `validate(schema, source)`.
2. **Controllers (`src/controllers/*.controller.ts`):**
   - Keep controllers thin—no Mongoose queries or business rules inside controllers.
   - Use `controllerHandler(async (req) => ..., { statusCode, message })` for standard JSON endpoints so responses follow `{ success: true, message, data }`.
   - Use `catchAsync` directly for binary responses (WAV audio, GridFS streams) or SSE (`text/event-stream`).
   - Extract authenticated user ID via `(req as any).user?.id`; throw `new ApiError(401, ...)` if missing.
3. **Services (`src/services/*.service.ts`):**
   - Own all business logic, ownership checks, external API calls, and error throwing (`throw new ApiError(statusCode, message)`).
   - Never expose raw Mongoose internals or stack traces in operational errors.
4. **Models (`src/models/*.model.ts`):**
   - Export both the TypeScript interface (`I...`) and Mongoose model (`...Model`).
   - Add indexes on foreign keys and query sort patterns (e.g., `{ userId: 1, createdAt: -1 }`).
   - Use MongoDB TTL indexes (`expires`) for temporary records such as `UploadTempChunkModel`.

---

## 3. Critical Project & Express 5 Gotchas

1. **Express 5 Read-Only `req.query` & `req.params`:**
   - In Express 5, `req.query` and `req.params` are getter-only properties. Never do `req.query = parsedData`.
   - Always use `src/validation/validate.ts`, which writes `req.body` directly and stores parsed `query`/`params` on `(req as any).validated`. Read via `(req as any).validated?.query || req.query`.
2. **CommonJS Compatibility:**
   - `tsconfig.json` compiles to `commonjs`. Avoid packages or deep imports that break under CJS/Vercel bundling (e.g., use `require("pdf-parse/lib/pdf-parse.js")` instead of `pdf-parse` root to bypass its test-file check).
3. **Mongoose `_id` Typing:**
   - Cast `String(doc._id)` when converting Mongoose document IDs to strings under TypeScript `strict: true`.

---

## 4. Vercel Serverless & Scalability Standards

1. **Never Exceed the 4.5 MB Payload Limit:**
   - Use `StorageService` (`src/services/storage.service.ts`) for file storage:
     - `STORAGE_PROVIDER=mongodb` (default, 100% free, no card): splits uploads into **2.5 MB chunks** (`PUT /v1/docs/:id/chunk`) assembled into MongoDB GridFS, and streams previews via `GET /v1/docs/:id/file`.
     - `STORAGE_PROVIDER=supabase` / `firebase`: issues short-lived **signed upload/read URLs** for direct browser-to-cloud transfer.
2. **Respect the 10-Second Serverless Execution Limit:**
   - Use **time-budgeted resumable processing** (`TIME_BUDGET_MS` ~`6200ms`) returning HTTP `202` (`completed: false`) when long tasks need continuation.
   - Use **Server-Sent Events (`text/event-stream`)** with `res.flushHeaders()` and `X-Accel-Buffering: no` for LLM chat responses so the client receives tokens immediately.
   - Never rely on `setTimeout` background jobs after `res.send()`/`res.end()`—Vercel freezes execution immediately once the response finishes.
3. **Connection & Client Reuse:**
   - Reuse module-scoped singletons (`connectDB()`, `GoogleGenAI` client, Firebase Admin app) across warm invocations. Never initialize heavy SDKs inside request handlers on every call.
4. **Atomic Cleanup & Idempotency:**
   - Deleting a parent resource (e.g., `Document`) must atomically clean up all child records (`DocumentChunk`, `DocChatMessage`, `UploadTempChunk`) and its stored file (`StorageService.deleteStoredFile`).

---

## 5. Security & Data Protection Standards (OWASP)

- **Strict Ownership Enforcement:** Every query, update, stream, and delete on user resources MUST filter by both `{ _id: docId, userId }`. Never trust a resource ID alone.
- **Input & File Validation:**
  - Validate MIME types, extensions, and byte limits (`MAX_DOC_SIZE_MB`) before processing.
  - Sanitize filenames (`sanitizeFileName`) and escape user-supplied search strings before building MongoDB `$regex` queries (`escapeRegex`).
  - Strip `\r`, `\n`, and `"` from filenames placed in `Content-Disposition` headers.
- **Auth & Cookies:**
  - Access tokens are short-lived (`15m`) Bearer JWTs; refresh tokens live in `HttpOnly`, `Secure` (prod), `SameSite=none` (cross-subdomain prod) cookies.
  - Never log `JWT` secrets, API keys, `FIREBASE_PRIVATE_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, or user passwords.

---

## 6. Gemini AI Integration Standards (`@google/genai`)

- **Model Resilience:** Prefer `config.GEMINI_CHAT_MODEL` (`gemini-3.5-flash-lite`) with automatic fallback (`getChatModelsToTry()`) so transient `503` spikes or deprecated model IDs never break production.
- **Batched Embeddings:** Always pass string arrays to `ai.models.embedContent` (`outputDimensionality: 768`) in batches (e.g., 25 chunks) to minimize latency and API quota usage.
- **Structured Output:** Use `responseMimeType: "application/json"` with `responseSchema` (`Type.OBJECT`) for deterministic insights/extractions.
- **Grounded RAG:** Retrieve top-K chunks with hybrid vector + keyword scoring, instruct the model to cite `[Page X]` / `[Section Y]`, and explicitly tell it to state when an answer is not found in the document.

---

## 7. Production Code Quality, Performance & Observability

1. **Clean, Modular TypeScript:**
   - Keep functions single-purpose with shallow nesting and early returns; extract shared helpers instead of duplicating logic across services.
   - Use typed lookup tables/mappings instead of sprawling `if/else` chains.
   - Preserve consistent API envelopes `{ success: boolean, message: string, data: T }` via `sendResponse` / `controllerHandler` / `errorHandler`.
2. **Database Query Optimization:**
   - Always paginate list endpoints (`page`, `limit` capped at `<= 50`), use `.select(...)` to omit large text/vector blobs from list responses, and use `.lean()` on read-only queries.
   - Define compound indexes matching actual filter + sort patterns on every new collection.
3. **Observability & Error Hygiene:**
   - Use `logger` (`src/utils/logger.ts`) instead of raw `console.log` in new backend code; never log PII, JWTs, API keys, or raw document contents.
   - Map external failures (Gemini, MongoDB, Storage) to clear operational HTTP status codes (`400`, `401`, `403`, `404`, `422`, `429`, `502`, `503`) via `ApiError`.

---

## 8. Pre-Completion Verification Checklist

Before concluding any backend task:
1. Run `npm run build` (`tsc`) inside `Text-To-Speech-BE` and verify **exit code `0`**.
2. Verify all new routes have Zod validation, `authenticate` (if private), and proper error handling via `ApiError`.
3. Update `.env.example` whenever new environment variables are introduced (never commit real secrets).
4. Verify no temporary test artifacts or test DB records are left behind.
