// src/config/index.ts
import dotenv from "dotenv";

dotenv.config();

const getEnv = (key: string, fallback = ""): string => {
  return process.env[key] || fallback;
};

const isProd = process.env.NODE_ENV === "production" || Boolean(process.env.VERCEL);

export default {
  port: process.env.PORT || 5000,
  database_url: getEnv("DATABASE_URL"),
  node_env: isProd ? "production" : "development",
  ACCESS_SECRET: getEnv("ACCESS_SECRET", "jansho_access_secret_key_default_2026"),
  REFRESH_TOKEN_SECRET: getEnv("REFRESH_TOKEN_SECRET", "jansho_refresh_secret_key_default_2026"),
  GEMINI_API_KEY: process.env.GEMINI_API_KEY || "",
  GEMINI_CHAT_MODEL: getEnv("GEMINI_CHAT_MODEL", "gemini-3.5-flash-lite"),
  GEMINI_EMBEDDING_MODEL: getEnv("GEMINI_EMBEDDING_MODEL", "gemini-embedding-001"),
  STORAGE_PROVIDER: getEnv("STORAGE_PROVIDER", "mongodb") as "mongodb" | "supabase" | "firebase",
  SUPABASE_URL: getEnv("SUPABASE_URL").replace(/\/$/, ""),
  SUPABASE_SERVICE_ROLE_KEY: getEnv("SUPABASE_SERVICE_ROLE_KEY"),
  SUPABASE_STORAGE_BUCKET: getEnv("SUPABASE_STORAGE_BUCKET", "documents"),
  FIREBASE_PROJECT_ID: getEnv("FIREBASE_PROJECT_ID"),
  FIREBASE_CLIENT_EMAIL: getEnv("FIREBASE_CLIENT_EMAIL"),
  FIREBASE_PRIVATE_KEY: getEnv("FIREBASE_PRIVATE_KEY").replace(/\\n/g, "\n"),
  FIREBASE_STORAGE_BUCKET: getEnv("FIREBASE_STORAGE_BUCKET").replace(/^gs:\/\//, ""),
  MAX_DOC_SIZE_MB: Number(getEnv("MAX_DOC_SIZE_MB", "2")),
  CLIENT_URL: getEnv("CLIENT_URL", "https://janshoai.vercel.app"),
  // Super admin seed credentials — loaded from env
  SUPER_ADMIN_EMAIL: getEnv("SUPER_ADMIN_EMAIL", "omkmistry2914@gmail.com"),
  SUPER_ADMIN_PASSWORD: getEnv("SUPER_ADMIN_PASSWORD", "Omkmistry@2914"),
  SUPER_ADMIN_FIRST_NAME: process.env.SUPER_ADMIN_FIRST_NAME || "Super",
  SUPER_ADMIN_LAST_NAME: process.env.SUPER_ADMIN_LAST_NAME || "Admin",
};
