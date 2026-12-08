import fs from "fs";
import path from "path";
import { getFirebaseBucket } from "../services/firebaseStorage.service";
import config from "../config/db";

async function main() {
  const corsPath = path.resolve(__dirname, "../../../firebase-cors.json");
  const fallbackCorsPath = path.resolve(process.cwd(), "firebase-cors.json");
  const targetPath = fs.existsSync(corsPath) ? corsPath : fallbackCorsPath;

  const corsConfig = JSON.parse(fs.readFileSync(targetPath, "utf-8"));
  const bucket = getFirebaseBucket();

  const [exists] = await bucket.exists();
  if (!exists) {
    console.error(
      `❌ Bucket "${config.FIREBASE_STORAGE_BUCKET}" does not exist yet.\n` +
        `Please open Firebase Console -> Build -> Storage -> Get started first.`
    );
    process.exit(1);
  }

  await bucket.setCorsConfiguration(corsConfig);
  console.log(
    `✅ CORS configuration applied to bucket "${config.FIREBASE_STORAGE_BUCKET}"`
  );
}

main().catch((err) => {
  console.error("❌ Failed to apply Firebase CORS:", err?.message || err);
  process.exit(1);
});
