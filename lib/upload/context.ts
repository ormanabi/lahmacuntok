import "server-only";
import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { getCurrentUser } from "@/lib/auth";
import { flagOn } from "@/lib/flags";
import { getSettings } from "@/lib/site/settings";
import { createClient } from "@/lib/supabase/server";
import { createUploadDb } from "./db";
import { readR2Config } from "./env";
import type { HandlerResult, UploadContext, UploadStorage } from "./handlers";
import { createR2Client, createR2Storage } from "./r2";

function localDataDir(): string {
  return Reflect.get(process.env, "DATA_DIR") || join(process.cwd(), "data");
}

function createLocalUploadStorage(): UploadStorage {
  const dataDir = localDataDir();
  const mpRoot = join(dataDir, "multipart");
  const vidRoot = join(dataDir, "storage", "videos");

  const diskTarget = (key: string) => join(vidRoot, key.replace(/^uploads\//, ""));

  return {
    async createMultipart(key, mime) {
      const uploadId = randomUUID();
      const dir = join(mpRoot, uploadId);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "meta.json"), JSON.stringify({ key, mime }));
      return uploadId;
    },
    async presignPart(_key, uploadId, partNumber) {
      return `/storage/v1/multipart/${uploadId}/${partNumber}`;
    },
    async completeMultipart(key, uploadId, parts) {
      const dir = join(mpRoot, uploadId);
      const dest = diskTarget(key);
      mkdirSync(dirname(dest), { recursive: true });
      const sorted = [...parts].sort((a, b) => a.partNumber - b.partNumber);
      const out = createWriteStream(dest);
      try {
        for (const p of sorted) {
          const partFile = join(dir, `part-${String(p.partNumber).padStart(5, "0")}`);
          if (!existsSync(partFile)) throw new Error("MissingPart");
          await pipeline(createReadStream(partFile), out, { end: false });
        }
        await new Promise<void>((resolve, reject) => {
          out.end((err?: Error | null) => (err ? reject(err) : resolve()));
        });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    async abortMultipart(_key, uploadId) {
      rmSync(join(mpRoot, uploadId), { recursive: true, force: true });
    },
    async objectSize(key) {
      const dest = diskTarget(key);
      if (!existsSync(dest)) return null;
      return statSync(dest).size;
    },
  };
}

/** The real R2 storage (or built-in local storage), Supabase and session for the upload routes. */
export async function uploadContext(): Promise<UploadContext> {
  const r2 = readR2Config();
  const supabase = await createClient();
  const storage = r2 ? createR2Storage(createR2Client(r2), r2.bucket) : supabase ? createLocalUploadStorage() : null;
  return {
    storage,
    db: supabase ? createUploadDb(supabase) : null,
    userId: async () => (await getCurrentUser())?.id ?? null,
    flagOn: (userId) => flagOn("upload", userId),
    limits: async () => {
      const s = await getSettings();
      return { maxBytes: s.uploadMaxMb * 1024 * 1024, maxSeconds: s.uploadMaxSeconds };
    },
  };
}

/** Reads the JSON body, runs the handler and answers. Never cached. */
export async function runUploadRoute(
  request: Request,
  handler: (body: unknown, ctx: UploadContext) => Promise<HandlerResult>,
): Promise<Response> {
  const body = await request.json().catch(() => null);
  const result = await handler(body, await uploadContext());
  return Response.json(result.body, { status: result.status, headers: { "Cache-Control": "no-store" } });
}
