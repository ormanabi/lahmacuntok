#!/usr/bin/env node
// Self-contained all-in-one online server for LahmacunTok:
//   1. Persistent SQLite database (`node:sqlite` in `data/lahmacuntok.sqlite`)
//   2. Built-in multipart & direct media storage (`data/storage/`) with HTTP 206 Range streaming
//   3. All LahmacunTok Auth, REST, and RPC endpoints (zero external database or R2 required)
//   4. High-speed pooled reverse proxy + direct static asset serving (`0.0.0.0` for Render/Docker + local tunnel)

import { spawn, spawnSync } from "node:child_process";
import { createHash, createHmac, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import {
  cpSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { Agent as HttpAgent, createServer, request as httpRequest } from "node:http";
import { dirname, extname, join, normalize } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const dataDir = join(root, "data");
const storageRoot = join(dataDir, "storage");
const multipartRoot = join(dataDir, "multipart");
mkdirSync(storageRoot, { recursive: true });
mkdirSync(multipartRoot, { recursive: true });

const GATEWAY_PORT = Number(process.env.PORT ?? process.env.GATEWAY_PORT ?? 3500);
const NEXT_PORT = Number(process.env.NEXT_PORT ?? 3501);
const USE_TUNNEL = !process.argv.includes("--no-tunnel");

const secretPath = join(dataDir, "jwt.secret");
const JWT_SECRET = existsSync(secretPath)
  ? readFileSync(secretPath, "utf8").trim()
  : (() => {
      const s = randomBytes(32).toString("hex");
      writeFileSync(secretPath, s);
      return s;
    })();

// 1. SQLite Schema & Seed -------------------------------------------------------------

const db = new DatabaseSync(join(dataDir, "lahmacuntok.sqlite"));
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS feature_flags (
    key TEXT PRIMARY KEY,
    label TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    mode TEXT NOT NULL DEFAULT 'everyone',
    users TEXT NOT NULL DEFAULT '[]',
    updated_at TEXT NOT NULL,
    updated_by TEXT
  );

  CREATE TABLE IF NOT EXISTS site_settings (
    key TEXT PRIMARY KEY,
    label TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL,
    value TEXT NOT NULL,
    options TEXT NOT NULL DEFAULT '[]',
    min_value INTEGER,
    max_value INTEGER,
    sort INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    updated_by TEXT
  );

  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS admins (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    note TEXT NOT NULL DEFAULT '',
    added_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS admin_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_id TEXT,
    action TEXT NOT NULL,
    target_type TEXT NOT NULL DEFAULT '',
    target_id TEXT NOT NULL DEFAULT '',
    details TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS profiles (
    id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    username TEXT UNIQUE NOT NULL,
    display_name TEXT NOT NULL DEFAULT '',
    avatar_url TEXT,
    bio TEXT NOT NULL DEFAULT '',
    birthdate TEXT,
    onboarded INTEGER NOT NULL DEFAULT 0,
    verified INTEGER NOT NULL DEFAULT 0,
    invited INTEGER NOT NULL DEFAULT 0,
    follower_count INTEGER NOT NULL DEFAULT 0,
    following_count INTEGER NOT NULL DEFAULT 0,
    video_count INTEGER NOT NULL DEFAULT 0,
    like_count INTEGER NOT NULL DEFAULT 0,
    banned_at TEXT,
    banned_reason TEXT,
    banned_by TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS videos (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    caption TEXT NOT NULL DEFAULT '',
    hashtags TEXT NOT NULL DEFAULT '[]',
    visibility TEXT NOT NULL DEFAULT 'public',
    status TEXT NOT NULL DEFAULT 'uploading',
    source_key TEXT,
    source_bytes INTEGER,
    source_mime TEXT,
    cover_at REAL,
    duration_s REAL,
    width INTEGER,
    height INTEGER,
    hls_key TEXT,
    thumbnail_url TEXT,
    preview_sprite_key TEXT,
    renditions TEXT NOT NULL DEFAULT '[]',
    error TEXT,
    like_count INTEGER NOT NULL DEFAULT 0,
    comment_count INTEGER NOT NULL DEFAULT 0,
    view_count INTEGER NOT NULL DEFAULT 0,
    share_count INTEGER NOT NULL DEFAULT 0,
    save_count INTEGER NOT NULL DEFAULT 0,
    removed_at TEXT,
    removed_by TEXT,
    removed_reason TEXT,
    published_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS encode_jobs (
    id TEXT PRIMARY KEY,
    video_id TEXT UNIQUE NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'queued',
    progress INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 1,
    error TEXT,
    updated_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS likes (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, video_id)
  );

  CREATE TABLE IF NOT EXISTS saves (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, video_id)
  );

  CREATE TABLE IF NOT EXISTS follows (
    follower_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    following_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    PRIMARY KEY (follower_id, following_id)
  );

  CREATE TABLE IF NOT EXISTS comments (
    id TEXT PRIMARY KEY,
    video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    parent_id TEXT REFERENCES comments(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    like_count INTEGER NOT NULL DEFAULT 0,
    reply_count INTEGER NOT NULL DEFAULT 0,
    removed_at TEXT,
    removed_by TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS comment_likes (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    comment_id TEXT NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, comment_id)
  );

  CREATE TABLE IF NOT EXISTS views (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
    viewer_key TEXT NOT NULL,
    day TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (video_id, viewer_key, day)
  );

  CREATE TABLE IF NOT EXISTS reports (
    id TEXT PRIMARY KEY,
    reporter_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    target_type TEXT NOT NULL,
    video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
    comment_id TEXT REFERENCES comments(id) ON DELETE CASCADE,
    reason TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'open',
    resolved_by TEXT,
    resolved_at TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    actor_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    video_id TEXT REFERENCES videos(id) ON DELETE CASCADE,
    comment_id TEXT REFERENCES comments(id) ON DELETE CASCADE,
    read_at TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    receiver_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    body TEXT NOT NULL DEFAULT '',
    video_id TEXT REFERENCES videos(id) ON DELETE SET NULL,
    had_video INTEGER NOT NULL DEFAULT 0,
    read_at TEXT,
    created_at TEXT NOT NULL
  );
`);

const nowIso = () => new Date().toISOString();

const ALL_FLAGS = [
  ["accounts", "Hesaplar", "Kayıt olma, giriş yapma ve profil ayarları."],
  ["admin", "Yönetici paneli", "Yöneticiler için özellik, ayar, kullanıcı, video ve rapor yönetimi."],
  ["upload", "Video yükleme", "Video seçme, açıklama, etiket ve kapak karesiyle paylaşma."],
  ["record", "Kamerayla kayıt", "Tarayıcı kamerasından doğrudan video kaydı."],
  ["processing", "Video işleme", "Yüklenen videoların kapak ve oynatma hazırlığı."],
  ["likes", "Beğeniler", "Videolardaki kalp butonu ve beğeni sayıları."],
  ["follows", "Takip sistemi", "Üreticileri takip etme ve takipçi sayıları."],
  ["comments", "Yorumlar", "Videoların altındaki yorum çekmecesi."],
  ["feed", "Senin İçin akışı", "Ana sayfa tam ekran dikey video akışı."],
  ["profiles", "Üretici profilleri", "/@kullanici adresindeki profil sayfaları."],
  ["share", "Paylaşım", "Video bağlantısı kopyalama ve mesaja gönderme."],
  ["search", "Arama", "Video, kişi ve etiket arama."],
  ["hashtags", "Etiket sayfaları", "#etiket bazlı video sayfaları."],
  ["sounds", "Sesler", "Videolardaki ses akışı."],
  ["reports", "Bildirim ve şikayet", "Uygunsuz video veya yorumları bildirme."],
  ["gestures", "Oynatıcı hareketleri", "Çift dokunarak beğenme ve basılı tutarak 2x hızlandırma."],
  ["scrub", "İlerleme çubuğu", "Video altındaki çubuğu sürükleyerek ileri/geri sarma."],
  ["following", "Takip Edilenler akışı", "Takip ettiğin kişilerin videoları."],
  ["saves", "Kaydedilenler", "Videoları yer işaretlerine kaydetme."],
  ["discover", "Keşfet", "Popüler etiketler, üreticiler ve videolar."],
  ["follow_lists", "Takipçi listeleri", "Takipçi ve takip edilen listelerini görüntüleme."],
  ["comment_threads", "Yorum yanıtları ve beğeni", "Yorumlara yanıt verme ve yorum beğenme."],
  ["inbox", "Gelen kutusu", "Beğeni, yorum, yanıt ve takip bildirimleri."],
  ["messages", "Mesajlar", "Kullanıcılar arası özel mesajlaşma."],
];

const insFlag = db.prepare(
  "INSERT INTO feature_flags (key, label, description, mode, users, updated_at) VALUES (?, ?, ?, 'everyone', '[]', ?) ON CONFLICT(key) DO UPDATE SET label = excluded.label, description = excluded.description",
);
for (const [key, label, desc] of ALL_FLAGS) {
  insFlag.run(key, label, desc, nowIso());
}

const DEFAULT_SITE_SETTINGS = [
  ["upload_max_seconds", "En uzun video süresi (sn)", "Yüklenebilecek en uzun video süresi (saniye).", "number", "600", "[]", 3, 3600, 10],
  ["upload_max_mb", "En büyük dosya boyutu (MB)", "Tek seferde yüklenebilecek en büyük video boyutu.", "number", "2048", "[]", 1, 4096, 20],
  ["upload_daily_limit", "Günlük yükleme sınırı", "Bir hesabın 24 saatte yükleyebileceği video sayısı.", "number", "50", "[]", 1, 500, 30],
  ["upload_who", "Kimler yükleyebilir", "Hesabı olan herkes, yalnızca onaylı hesaplar veya davetliler.", "choice", '"everyone"', '["everyone","verified","invite"]', null, null, 40],
  ["comments_enabled", "Yorumlar açık", "Kapatıldığında yeni yorum yazılması duraklatılır.", "boolean", "true", "[]", null, null, 50],
  ["signups_open", "Yeni kayıtlar açık", "Kapatıldığında yeni hesap oluşturulamaz.", "boolean", "true", "[]", null, null, 60],
  ["maintenance_banner", "Üst duyuru metni", "Dolu olduğunda tüm sayfaların en üstünde gösterilir.", "text", '""', "[]", null, 200, 70],
];

const insSetting = db.prepare(
  "INSERT INTO site_settings (key, label, description, kind, value, options, min_value, max_value, sort, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET label = excluded.label, description = excluded.description",
);
for (const [k, label, desc, kind, val, opts, minV, maxV, sort] of DEFAULT_SITE_SETTINGS) {
  insSetting.run(k, label, desc, kind, val, opts, minV, maxV, sort, nowIso());
}

function findExecutable(name, candidates = []) {
  const check = spawnSync(process.platform === "win32" ? "where.exe" : "which", [name], { encoding: "utf8", windowsHide: true });
  if (check.status === 0 && check.stdout.trim()) return check.stdout.trim().split(/\r?\n/)[0];
  for (const p of candidates) if (existsSync(p)) return p;
  return null;
}

const FFMPEG_BIN = findExecutable("ffmpeg", [
  join(
    process.env.LOCALAPPDATA ?? "",
    "Microsoft\\WinGet\\Packages\\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\\ffmpeg-9.0.2-full_build\\bin\\ffmpeg.exe",
  ),
]);

const RESERVED_NAMES = new Set([
  "admin", "administrator", "api", "auth", "discover", "feed", "following", "foryou",
  "help", "inbox", "login", "logout", "me", "moderator", "null", "root", "search",
  "settings", "signup", "sounds", "staff", "support", "system", "tag", "undefined",
  "upload", "welcome", "yapin", "yaptok", "lahmacuntok",
]);

function usernameIsValid(name) {
  if (typeof name !== "string") return false;
  const clean = name.trim().toLowerCase();
  return /^[a-z0-9_]{3,24}$/.test(clean) && !RESERVED_NAMES.has(clean);
}

function isGekdake(val) {
  return typeof val === "string" && val.trim().replace(/^@/, "").toLowerCase() === "gekdake";
}

function getAppSetting(key) {
  const r = db.prepare("SELECT value FROM app_settings WHERE key = ?").get(key);
  return r?.value ?? "";
}

function setAppSetting(key, value) {
  db.prepare("INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, String(value));
}

function ownerEmail() {
  return (process.env.OWNER_EMAIL?.trim() || getAppSetting("OWNER_EMAIL")).toLowerCase();
}

function claimOwnerIfUnset(email) {
  const clean = String(email ?? "").trim().toLowerCase();
  if (!clean) return false;
  const cur = ownerEmail();
  if (cur) return cur === clean;
  setAppSetting("OWNER_EMAIL", clean);
  return true;
}

function isOwnerUserId(userId) {
  if (!userId) return false;
  const u = db.prepare("SELECT email FROM users WHERE id = ?").get(userId);
  const p = db.prepare("SELECT username FROM profiles WHERE id = ?").get(userId);
  if (isGekdake(p?.username)) return true;
  return Boolean(u?.email && ownerEmail() && u.email.toLowerCase() === ownerEmail());
}

function syncCountsAndFounder() {
  // Remove abandoned uploading rows with no file on disk
  for (const s of db.prepare("SELECT id, source_key FROM videos WHERE status = 'uploading'").all()) {
    const f = s.source_key ? join(storageRoot, "videos", s.source_key) : null;
    if (!f || !existsSync(f)) db.prepare("DELETE FROM videos WHERE id = ?").run(s.id);
  }
  db.exec(`
    UPDATE videos SET
      like_count = (SELECT COUNT(*) FROM likes l WHERE l.video_id = videos.id),
      save_count = (SELECT COUNT(*) FROM saves s WHERE s.video_id = videos.id),
      comment_count = (SELECT COUNT(*) FROM comments c WHERE c.video_id = videos.id AND c.removed_at IS NULL);
    UPDATE comments SET
      like_count = (SELECT COUNT(*) FROM comment_likes cl WHERE cl.comment_id = comments.id),
      reply_count = (SELECT COUNT(*) FROM comments r WHERE r.parent_id = comments.id AND r.removed_at IS NULL);
    UPDATE profiles SET
      follower_count = (SELECT COUNT(*) FROM follows f WHERE f.following_id = profiles.id),
      following_count = (SELECT COUNT(*) FROM follows f WHERE f.follower_id = profiles.id),
      video_count = (SELECT COUNT(*) FROM videos v WHERE v.owner_id = profiles.id AND v.status = 'ready' AND v.visibility = 'public' AND v.removed_at IS NULL),
      like_count = COALESCE((SELECT SUM(v.like_count) FROM videos v WHERE v.owner_id = profiles.id AND v.removed_at IS NULL), 0);
  `);
  // Ensure founder Gekdake always retains admin + verified + unbanned
  const gek = db.prepare("SELECT id FROM profiles WHERE lower(username) = 'gekdake'").get();
  if (gek) {
    db.prepare("UPDATE profiles SET verified = 1, invited = 1, banned_at = NULL, banned_reason = NULL WHERE id = ?").run(gek.id);
    db.prepare("INSERT INTO admins (user_id, note, added_at) VALUES (?, 'founder', ?) ON CONFLICT(user_id) DO NOTHING").run(gek.id, nowIso());
  }
}
syncCountsAndFounder();

// 2. Auth & JWT Helpers ---------------------------------------------------------------

function hashPassword(password) {
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

function verifyPassword(password, stored) {
  if (!stored || !stored.includes(":")) return false;
  const [salt, hex] = stored.split(":");
  const derived = scryptSync(password, salt, 64);
  const expected = Buffer.from(hex, "hex");
  return derived.length === expected.length && timingSafeEqual(derived, expected);
}

const b64url = (buf) => Buffer.from(buf).toString("base64url");

function signJwt(payload) {
  const header = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = b64url(JSON.stringify(payload));
  const sig = createHmac("sha256", JWT_SECRET).update(`${header}.${body}`).digest("base64url");
  return `${header}.${body}.${sig}`;
}

function verifyJwt(token) {
  if (typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const expected = createHmac("sha256", JWT_SECRET).update(`${parts[0]}.${parts[1]}`).digest("base64url");
  if (expected !== parts[2]) return null;
  try {
    const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    if (claims.exp && claims.exp * 1000 < Date.now()) return null;
    return claims;
  } catch {
    return null;
  }
}

function makeSession(userRow) {
  const now = Math.floor(Date.now() / 1000);
  const exp = now + 7 * 86400;
  const authUser = {
    id: userRow.id,
    aud: "authenticated",
    role: "authenticated",
    email: userRow.email,
    email_confirmed_at: userRow.created_at,
    app_metadata: { provider: "email", providers: ["email"] },
    user_metadata: {},
    created_at: userRow.created_at,
    updated_at: userRow.created_at,
  };
  const access_token = signJwt({
    aud: "authenticated",
    exp,
    iat: now,
    iss: `http://127.0.0.1:${GATEWAY_PORT}/auth/v1`,
    sub: userRow.id,
    email: userRow.email,
    role: "authenticated",
    app_metadata: authUser.app_metadata,
    user_metadata: {},
  });
  const refresh_token = signJwt({ sub: userRow.id, type: "refresh", exp: now + 30 * 86400 });
  return {
    user: authUser,
    session: {
      access_token,
      refresh_token,
      token_type: "bearer",
      expires_in: 7 * 86400,
      expires_at: exp,
      user: authUser,
    },
  };
}

function currentUserFromReq(req) {
  const auth = req.headers.authorization ?? "";
  const m = auth.match(/^Bearer\s+(.+)$/i);
  if (!m) return null;
  const claims = verifyJwt(m[1].trim());
  if (!claims?.sub) return null;
  return db.prepare("SELECT * FROM users WHERE id = ?").get(claims.sub) ?? null;
}

function isAdminUser(uid) {
  if (!uid) return false;
  if (isOwnerUserId(uid)) return true;
  return Boolean(db.prepare("SELECT 1 FROM admins WHERE user_id = ?").get(uid));
}

function isBannedUser(uid) {
  if (!uid) return false;
  const p = db.prepare("SELECT banned_at FROM profiles WHERE id = ?").get(uid);
  return Boolean(p?.banned_at);
}

function flagOnDb(key, uid) {
  const f = db.prepare("SELECT mode, users FROM feature_flags WHERE key = ?").get(key);
  if (!f) return false;
  if (f.mode === "everyone") return true;
  if (f.mode === "test" && uid) {
    try {
      return JSON.parse(f.users || "[]").includes(uid);
    } catch {
      return false;
    }
  }
  return false;
}

function siteSettingVal(key, fallback) {
  const r = db.prepare("SELECT value FROM site_settings WHERE key = ?").get(key);
  if (!r) return fallback;
  try {
    return JSON.parse(r.value);
  } catch {
    return fallback;
  }
}

function ageOn(birthdateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(birthdateStr ?? ""));
  if (!m) return -1;
  const now = new Date();
  let age = now.getUTCFullYear() - Number(m[1]);
  const md = (now.getUTCMonth() + 1) * 100 + now.getUTCDate();
  const bmd = Number(m[2]) * 100 + Number(m[3]);
  if (md < bmd) age--;
  return age;
}

function generateFreeUsername(seed) {
  let base = String(seed ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, "")
    .slice(0, 16);
  if (base.length < 3 || RESERVED_NAMES.has(base) || base === "gekdake") base = "kullanici";
  if (usernameIsValid(base) && !db.prepare("SELECT 1 FROM profiles WHERE lower(username) = ?").get(base)) {
    return base;
  }
  for (let i = 0; i < 30; i++) {
    const cand = `${base}_${String(Math.floor(Math.random() * 10000)).padStart(4, "0")}`;
    if (usernameIsValid(cand) && !db.prepare("SELECT 1 FROM profiles WHERE lower(username) = ?").get(cand)) {
      return cand;
    }
  }
  return `user_${randomBytes(4).toString("hex")}`;
}

function logAdminAction(actorId, action, targetType, targetId, details = {}) {
  db.prepare(
    "INSERT INTO admin_log (actor_id, action, target_type, target_id, details, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(actorId, action, targetType || "", targetId || "", JSON.stringify(details ?? {}), nowIso());
}

function addNotification(receiverId, actorId, kind, videoId = null, commentId = null) {
  if (!receiverId || !actorId || receiverId === actorId) return;
  db.prepare(
    "INSERT INTO notifications (user_id, actor_id, kind, video_id, comment_id, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(receiverId, actorId, kind, videoId, commentId, nowIso());
}

// 3. Static & HTTP 206 Range Helper ---------------------------------------------------

const MIME_TYPES = {
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".mkv": "video/x-matroska",
  ".m3u8": "application/vnd.apple.mpegurl",
  ".m4s": "video/iso.segment",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".woff2": "font/woff2",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".vtt": "text/vtt; charset=utf-8",
};

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "access-control-allow-origin": "*",
    ...extraHeaders,
  });
  res.end(body);
  return true;
}

function sendRpcError(res, code, status = 400) {
  return sendJson(res, status, { code: "P0001", message: code, details: null, hint: null });
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function serveFileWithRange(req, res, filePath, cacheControl = "public, max-age=3600") {
  if (!existsSync(filePath)) return sendJson(res, 404, { error: "not_found" });
  const st = statSync(filePath);
  if (!st.isFile()) return sendJson(res, 404, { error: "not_found" });
  const mime = MIME_TYPES[extname(filePath).toLowerCase()] ?? "application/octet-stream";
  const range = req.headers.range;

  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (m) {
      const start = m[1] ? parseInt(m[1], 10) : 0;
      const end = m[2] ? Math.min(parseInt(m[2], 10), st.size - 1) : st.size - 1;
      if (start <= end && start < st.size) {
        res.writeHead(206, {
          "content-type": mime,
          "content-length": end - start + 1,
          "content-range": `bytes ${start}-${end}/${st.size}`,
          "accept-ranges": "bytes",
          "access-control-allow-origin": "*",
          "cache-control": cacheControl,
        });
        if (req.method === "HEAD") return res.end();
        createReadStream(filePath, { start, end }).pipe(res);
        return true;
      }
    }
  }

  res.writeHead(200, {
    "content-type": mime,
    "content-length": st.size,
    "accept-ranges": "bytes",
    "access-control-allow-origin": "*",
    "cache-control": cacheControl,
  });
  if (req.method === "HEAD") return res.end();
  createReadStream(filePath).pipe(res);
  return true;
}

// 4. Card Builders (Match YapTok TypeScript readers 100%) -----------------------------

function parseJson(val, fallback) {
  if (val === null || val === undefined) return fallback;
  try {
    return JSON.parse(val);
  } catch {
    return fallback;
  }
}

function authorObj(profileRow) {
  if (!profileRow) return null;
  return {
    id: profileRow.id,
    username: profileRow.username,
    display_name: profileRow.display_name || profileRow.username,
    avatar_url: profileRow.avatar_url || null,
    verified: Boolean(profileRow.verified),
  };
}

function creatorCard(profileRow) {
  if (!profileRow) return null;
  return {
    ...authorObj(profileRow),
    follower_count: Number(profileRow.follower_count) || 0,
    video_count: Number(profileRow.video_count) || 0,
  };
}

function videoIsLiveRow(v, ownerProfile) {
  return (
    v &&
    v.status === "ready" &&
    v.visibility === "public" &&
    !v.removed_at &&
    ownerProfile &&
    !ownerProfile.banned_at
  );
}

function buildVideoCard(v, viewerId) {
  if (!v) return null;
  const owner = db.prepare("SELECT * FROM profiles WHERE id = ?").get(v.owner_id);
  if (!owner) return null;
  const mine = Boolean(viewerId && viewerId === v.owner_id);
  if (!mine && !videoIsLiveRow(v, owner)) return null;

  const liked = viewerId ? Boolean(db.prepare("SELECT 1 FROM likes WHERE user_id = ? AND video_id = ?").get(viewerId, v.id)) : false;
  const saved = viewerId ? Boolean(db.prepare("SELECT 1 FROM saves WHERE user_id = ? AND video_id = ?").get(viewerId, v.id)) : false;
  const following = viewerId
    ? Boolean(db.prepare("SELECT 1 FROM follows WHERE follower_id = ? AND following_id = ?").get(viewerId, v.owner_id))
    : false;

  return {
    id: v.id,
    caption: v.caption || "",
    hashtags: parseJson(v.hashtags, []),
    visibility: v.visibility === "private" ? "private" : "public",
    status: v.status,
    duration_s: v.duration_s,
    width: v.width,
    height: v.height,
    hls_key: v.hls_key,
    thumbnail_url: v.thumbnail_url,
    like_count: Number(v.like_count) || 0,
    comment_count: Number(v.comment_count) || 0,
    view_count: Number(v.view_count) || 0,
    share_count: Number(v.share_count) || 0,
    save_count: Number(v.save_count) || 0,
    published_at: v.published_at || v.created_at,
    created_at: v.created_at,
    removed: Boolean(v.removed_at),
    author: authorObj(owner),
    liked,
    following,
    saved,
    mine,
  };
}

function buildCommentCard(c, viewerId) {
  if (!c || c.removed_at) return null;
  const author = db.prepare("SELECT * FROM profiles WHERE id = ?").get(c.user_id);
  if (!author || author.banned_at) return null;
  const liked = viewerId
    ? Boolean(db.prepare("SELECT 1 FROM comment_likes WHERE user_id = ? AND comment_id = ?").get(viewerId, c.id))
    : false;
  return {
    id: c.id,
    parent_id: c.parent_id || null,
    body: c.body,
    created_at: c.created_at,
    like_count: Number(c.like_count) || 0,
    reply_count: Number(c.reply_count) || 0,
    liked,
    author: authorObj(author),
    mine: Boolean(viewerId && viewerId === c.user_id),
  };
}

function adminWho(uid) {
  if (!uid) return null;
  const p = db.prepare("SELECT id, username FROM profiles WHERE id = ?").get(uid);
  return p ? { id: p.id, username: p.username } : null;
}

// 5. Gateway API Handler (/auth/v1, /storage/v1, /direct, /rest/v1) ------------------

async function handleApi(req, res, url) {
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
      "access-control-allow-headers": "authorization, apikey, content-type, x-client-info, accept, range, prefer",
      "access-control-expose-headers": "ETag, Content-Range, Content-Length",
    });
    res.end();
    return true;
  }

  // Direct media files (/direct/uploads/<owner>/<video>/source.<ext> or /direct/<owner>/<video>/<file>)
  if ((req.method === "GET" || req.method === "HEAD") && url.pathname.startsWith("/direct/")) {
    const rel = normalize(decodeURIComponent(url.pathname.slice("/direct/".length))).replace(/^([/\\])+/, "");
    const cleanRel = rel.startsWith("uploads/") || rel.startsWith("uploads\\") ? rel.slice("uploads/".length) : rel;
    const isThumb = /\.(webp|jpe?g|png)$/i.test(cleanRel);
    const candidateA = join(storageRoot, isThumb ? "thumbnails" : "videos", cleanRel);
    const candidateB = join(storageRoot, "videos", rel);
    const filePath = existsSync(candidateA) ? candidateA : candidateB;
    if (filePath.startsWith(storageRoot) && existsSync(filePath)) {
      return serveFileWithRange(req, res, filePath, "public, max-age=86400");
    }
    return sendJson(res, 404, { error: "not_found" });
  }

  // Storage API (/storage/v1/...)
  if (url.pathname.startsWith("/storage/v1/")) {
    const sub = url.pathname.slice("/storage/v1".length);

    // Multipart chunk PUT: /storage/v1/multipart/<uploadId>/<partNumber>
    const mpMatch = sub.match(/^\/multipart\/([0-9a-f-]{36})\/(\d+)$/i);
    if (req.method === "PUT" && mpMatch) {
      const [, uploadId, partNum] = mpMatch;
      const dir = join(multipartRoot, uploadId);
      if (!dir.startsWith(multipartRoot) || !existsSync(dir)) {
        return sendJson(res, 404, { error: "upload_not_found" });
      }
      const partPath = join(dir, `part-${String(partNum).padStart(5, "0")}`);
      const hash = createHash("md5");
      const out = createWriteStream(partPath);
      for await (const chunk of req) {
        hash.update(chunk);
        out.write(chunk);
      }
      await new Promise((r) => out.end(r));
      const etag = `"${hash.digest("hex")}"`;
      res.writeHead(200, {
        ETag: etag,
        "access-control-allow-origin": "*",
        "access-control-expose-headers": "ETag",
        "content-length": "0",
      });
      res.end();
      return true;
    }

    // Public object GET: /storage/v1/object/public/<bucket>/<path>
    const getMatch = sub.match(/^\/object\/(?:public|sign)\/([^/]+)\/(.+)$/);
    if ((req.method === "GET" || req.method === "HEAD") && getMatch) {
      const bucket = decodeURIComponent(getMatch[1]);
      const rel = normalize(decodeURIComponent(getMatch[2])).replace(/^([/\\])+/, "");
      const target = join(storageRoot, bucket, rel);
      if (!target.startsWith(storageRoot)) return sendJson(res, 400, { error: "bad_path" });
      return serveFileWithRange(req, res, target, "public, max-age=86400");
    }

    // Direct object upload (e.g. avatars): POST/PUT /storage/v1/object/<bucket>/<path>
    const putMatch = sub.match(/^\/object\/([^/]+)\/(.+)$/);
    if ((req.method === "POST" || req.method === "PUT") && putMatch) {
      const me = currentUserFromReq(req);
      if (!me) return sendJson(res, 401, { error: "Unauthorized" });
      const bucket = decodeURIComponent(putMatch[1]);
      const rel = normalize(decodeURIComponent(putMatch[2])).replace(/^([/\\])+/, "");
      const target = join(storageRoot, bucket, rel);
      if (!target.startsWith(storageRoot)) return sendJson(res, 400, { error: "bad_path" });
      mkdirSync(dirname(target), { recursive: true });
      await pipeline(req, createWriteStream(target));
      return sendJson(res, 200, { Key: `${bucket}/${rel}` });
    }
  }

  // Auth API (/auth/v1/...)
  if (url.pathname.startsWith("/auth/v1/")) {
    const sub = url.pathname.slice("/auth/v1".length);

    if (sub === "/signup" && req.method === "POST") {
      if (siteSettingVal("signups_open", true) === false) {
        return sendJson(res, 400, { msg: "signups_closed", message: "signups_closed" });
      }
      const body = await readJsonBody(req);
      const email = String(body.email ?? "").trim().toLowerCase();
      const password = String(body.password ?? "");
      const meta = body.data && typeof body.data === "object" ? body.data : {};
      if (!email || !email.includes("@")) return sendJson(res, 400, { message: "Geçerli bir e-posta adresi girin." });
      if (password.length < 8) return sendJson(res, 400, { message: "Şifre en az 8 karakter olmalı." });
      if (db.prepare("SELECT 1 FROM users WHERE lower(email) = ?").get(email)) {
        return sendJson(res, 400, { message: "User already registered" });
      }

      const wantedRaw = meta.username ? String(meta.username).trim().toLowerCase() : "";
      const birthdate = meta.birthdate ? String(meta.birthdate) : null;
      if (birthdate && ageOn(birthdate) < 13) {
        return sendJson(res, 400, { message: "too_young" });
      }

      const wantsGekdake = isGekdake(wantedRaw) || isGekdake(email.split("@")[0]);
      const ownerClaimed = wantsGekdake ? claimOwnerIfUnset(email) : email === ownerEmail();
      if (isGekdake(wantedRaw) && !ownerClaimed) {
        return sendJson(res, 400, { message: "username_taken" });
      }
      if (wantedRaw && db.prepare("SELECT 1 FROM profiles WHERE lower(username) = ?").get(wantedRaw)) {
        return sendJson(res, 400, { message: "username_taken" });
      }

      const username = ownerClaimed
        ? "gekdake"
        : usernameIsValid(wantedRaw)
          ? wantedRaw
          : generateFreeUsername(email.split("@")[0]);
      const displayName = ownerClaimed ? "Gekdake" : String(meta.full_name || meta.name || username).slice(0, 50);
      const onboarded = Boolean((wantedRaw || ownerClaimed) && birthdate) ? 1 : 0;

      const id = randomUUID();
      const created = nowIso();
      db.prepare("INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)").run(
        id,
        email,
        hashPassword(password),
        created,
      );
      db.prepare(
        "INSERT INTO profiles (id, username, display_name, birthdate, onboarded, verified, invited, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      ).run(id, username, displayName, birthdate, onboarded, ownerClaimed ? 1 : 0, ownerClaimed ? 1 : 0, created);

      if (ownerClaimed) {
        db.prepare("INSERT INTO admins (user_id, note, added_at) VALUES (?, 'founder', ?) ON CONFLICT(user_id) DO NOTHING").run(id, created);
      }

      const uRow = db.prepare("SELECT * FROM users WHERE id = ?").get(id);
      return sendJson(res, 200, makeSession(uRow).session);
    }

    if (sub === "/token" && req.method === "POST") {
      const grant = url.searchParams.get("grant_type");
      const body = await readJsonBody(req);
      if (grant === "refresh_token") {
        const claims = verifyJwt(body.refresh_token);
        const u = claims?.sub ? db.prepare("SELECT * FROM users WHERE id = ?").get(claims.sub) : null;
        if (!u) return sendJson(res, 400, { error: "invalid_grant", message: "Invalid refresh token" });
        return sendJson(res, 200, makeSession(u).session);
      }
      const rawLogin = String(body.email ?? "").trim().toLowerCase();
      const password = String(body.password ?? "");
      let u = db.prepare("SELECT * FROM users WHERE lower(email) = ?").get(rawLogin);
      if (!u) {
        const handle = rawLogin.replace(/^@/, "");
        const p = db.prepare("SELECT id FROM profiles WHERE lower(username) = ?").get(handle);
        if (p) u = db.prepare("SELECT * FROM users WHERE id = ?").get(p.id);
      }
      if (!u || !verifyPassword(password, u.password_hash)) {
        return sendJson(res, 400, { error: "invalid_grant", message: "Invalid login credentials" });
      }
      if (isBannedUser(u.id) && !isOwnerUserId(u.id)) {
        return sendJson(res, 403, { error: "banned", message: "banned" });
      }
      return sendJson(res, 200, makeSession(u).session);
    }

    if (sub === "/user" && req.method === "GET") {
      const me = currentUserFromReq(req);
      if (!me) return sendJson(res, 401, { message: "Unauthorized" });
      return sendJson(res, 200, makeSession(me).user);
    }

    if (sub === "/logout" && req.method === "POST") {
      return sendJson(res, 204, {});
    }
  }

  // PostgREST & RPC API (/rest/v1/...)
  if (url.pathname.startsWith("/rest/v1/")) {
    const me = currentUserFromReq(req);
    const uid = me?.id ?? null;
    const sub = url.pathname.slice("/rest/v1".length);
    const accept = String(req.headers.accept ?? "");
    const preferSingle = accept.includes("vnd.pgrst.object");

    const answer = (rows) => {
      if (preferSingle) {
        if (!rows || rows.length === 0) {
          return sendJson(res, 406, { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned" });
        }
        return sendJson(res, 200, rows[0]);
      }
      return sendJson(res, 200, rows);
    };

    if (sub.startsWith("/rpc/")) {
      const fn = sub.slice("/rpc/".length);
      const args = req.method === "POST" ? await readJsonBody(req) : {};
      const replyRpc = (val) => sendJson(res, 200, val);

      if (fn === "is_admin") return replyRpc(isAdminUser(uid));
      if (fn === "session_status") {
        return replyRpc({
          banned: uid ? isBannedUser(uid) && !isOwnerUserId(uid) : false,
          admin: isAdminUser(uid),
        });
      }
      if (fn === "username_available") {
        const wanted = String(args.name ?? "").trim().toLowerCase();
        if (isGekdake(wanted)) return replyRpc(Boolean(uid && isOwnerUserId(uid)));
        if (!usernameIsValid(wanted)) return replyRpc(false);
        const hit = db.prepare("SELECT id FROM profiles WHERE lower(username) = ?").get(wanted);
        return replyRpc(!hit || hit.id === uid);
      }

      if (fn === "complete_signup") {
        if (!uid) return sendRpcError(res, "not_signed_in", 401);
        const wanted = String(args.username ?? "").trim().toLowerCase();
        const bdate = String(args.birthdate ?? "");
        if (!bdate) return sendRpcError(res, "birthdate_required");
        if (ageOn(bdate) < 13) return sendRpcError(res, "too_young");
        if (isGekdake(wanted) && !isOwnerUserId(uid)) {
          if (!claimOwnerIfUnset(me.email)) return sendRpcError(res, "username_taken");
          db.prepare("INSERT INTO admins (user_id, note, added_at) VALUES (?, 'founder', ?) ON CONFLICT(user_id) DO NOTHING").run(uid, nowIso());
        } else if (!isGekdake(wanted) && !usernameIsValid(wanted)) {
          return sendRpcError(res, "invalid_username");
        }
        const conflict = db.prepare("SELECT id FROM profiles WHERE lower(username) = ? AND id <> ?").get(wanted, uid);
        if (conflict) return sendRpcError(res, "username_taken");
        const isFounder = isGekdake(wanted);
        db.prepare(
          "UPDATE profiles SET username = ?, display_name = CASE WHEN ? THEN 'Gekdake' ELSE display_name END, birthdate = ?, onboarded = 1, verified = CASE WHEN ? THEN 1 ELSE verified END WHERE id = ?",
        ).run(wanted, isFounder ? 1 : 0, bdate, isFounder ? 1 : 0, uid);
        return replyRpc(null);
      }

      if (fn === "delete_account") {
        if (!uid) return sendRpcError(res, "not_signed_in", 401);
        if (isOwnerUserId(uid)) return sendRpcError(res, "locked", 403);
        db.prepare("DELETE FROM users WHERE id = ?").run(uid);
        syncCountsAndFounder();
        return replyRpc(null);
      }

      // Upload & processing RPCs
      if (fn === "create_upload") {
        if (!uid) return sendRpcError(res, "not_signed_in", 401);
        if (isBannedUser(uid)) return sendRpcError(res, "banned", 403);
        if (!flagOnDb("upload", uid)) return sendRpcError(res, "upload_off", 403);
        const prof = db.prepare("SELECT * FROM profiles WHERE id = ?").get(uid);
        if (!prof?.onboarded) return sendRpcError(res, "not_onboarded", 403);
        const who = siteSettingVal("upload_who", "everyone");
        if (who === "verified" && !prof.verified && !isAdminUser(uid)) return sendRpcError(res, "not_allowed", 403);
        if (who === "invite" && !prof.invited && !prof.verified && !isAdminUser(uid)) return sendRpcError(res, "not_allowed", 403);

        const extMap = { "video/mp4": "mp4", "video/quicktime": "mov", "video/webm": "webm", "video/x-matroska": "mkv" };
        const ext = extMap[args.mime];
        if (!ext) return sendRpcError(res, "bad_type", 415);

        const videoId = randomUUID();
        const sourceKey = `uploads/${uid}/${videoId}/source.${ext}`;
        const ts = nowIso();
        const tags = Array.isArray(args.hashtags) ? args.hashtags.slice(0, 8) : [];
        const vis = args.visibility === "private" ? "private" : "public";
        db.prepare(
          `INSERT INTO videos (id, owner_id, caption, hashtags, visibility, status, source_key, source_bytes, source_mime, duration_s, cover_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'uploading', ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          videoId,
          uid,
          String(args.caption ?? "").slice(0, 300),
          JSON.stringify(tags),
          vis,
          sourceKey,
          Number(args.bytes) || 0,
          args.mime,
          args.duration_s ?? null,
          args.cover_at ?? 0.5,
          ts,
          ts,
        );
        const out = { video_id: videoId, source_key: sourceKey };
        return preferSingle ? sendJson(res, 200, out) : replyRpc([out]);
      }

      if (fn === "finish_upload") {
        if (!uid) return sendRpcError(res, "not_signed_in", 401);
        const vid = String(args.video_id ?? "");
        const v = db.prepare("SELECT * FROM videos WHERE id = ? AND owner_id = ?").get(vid, uid);
        if (!v) return sendRpcError(res, "not_found", 404);
        if (v.status !== "uploading") return sendRpcError(res, "not_uploading", 409);

        const relKey = String(v.source_key ?? "").replace(/^uploads\//, "");
        const videoDisk = join(storageRoot, "videos", relKey);
        let thumbUrl = v.thumbnail_url;
        if (FFMPEG_BIN && existsSync(videoDisk) && !thumbUrl) {
          const thumbDir = join(storageRoot, "thumbnails", uid, vid);
          mkdirSync(thumbDir, { recursive: true });
          const thumbFile = join(thumbDir, "thumb-1.webp");
          const seekS = Math.max(0, Number(v.cover_at) || 0.5).toFixed(2);
          await new Promise((resolve) => {
            const ff = spawn(
              FFMPEG_BIN,
              [
                "-threads", "1", "-hide_banner", "-loglevel", "error", "-y",
                "-ss", seekS, "-i", videoDisk,
                "-frames:v", "1", "-vf", "scale='min(720,iw)':-2", "-c:v", "libwebp", "-quality", "80",
                thumbFile,
              ],
              { stdio: "ignore", windowsHide: true },
            );
            const t = setTimeout(() => { try { ff.kill(); } catch {} resolve(); }, 8000);
            ff.on("close", () => { clearTimeout(t); resolve(); });
            ff.on("error", () => { clearTimeout(t); resolve(); });
          });
          if (existsSync(thumbFile)) {
            thumbUrl = `/storage/v1/object/public/thumbnails/${uid}/${vid}/thumb-1.webp`;
          }
        }

        const ts = nowIso();
        const hlsKey = `direct/${relKey}`;
        db.prepare(
          `UPDATE videos SET status = 'ready', hls_key = ?, thumbnail_url = COALESCE(?, thumbnail_url),
           width = COALESCE(width, 1080), height = COALESCE(height, 1920),
           published_at = COALESCE(published_at, ?), updated_at = ? WHERE id = ?`,
        ).run(hlsKey, thumbUrl, ts, ts, vid);
        db.prepare(
          `INSERT INTO encode_jobs (id, video_id, status, progress, attempts, updated_at, created_at)
           VALUES (?, ?, 'done', 100, 1, ?, ?)
           ON CONFLICT(video_id) DO UPDATE SET status = 'done', progress = 100, updated_at = excluded.updated_at`,
        ).run(randomUUID(), vid, ts, ts);
        syncCountsAndFounder();
        return replyRpc(null);
      }

      if (fn === "abandon_upload") {
        if (!uid) return sendRpcError(res, "not_signed_in", 401);
        const vid = String(args.video_id ?? "");
        db.prepare("UPDATE videos SET status = 'failed', error = ?, updated_at = ? WHERE id = ? AND owner_id = ?").run(
          String(args.reason ?? "cancelled"),
          nowIso(),
          vid,
          uid,
        );
        return replyRpc(null);
      }

      if (fn === "delete_video") {
        if (!uid) return sendRpcError(res, "not_signed_in", 401);
        const vid = String(args.video_id ?? "");
        const v = db.prepare("SELECT * FROM videos WHERE id = ?").get(vid);
        if (!v) return sendRpcError(res, "not_found", 404);
        if (v.owner_id !== uid && !isAdminUser(uid)) return sendRpcError(res, "not_allowed", 403);
        db.prepare("DELETE FROM videos WHERE id = ?").run(vid);
        rmSync(join(storageRoot, "videos", v.owner_id, vid), { recursive: true, force: true });
        rmSync(join(storageRoot, "thumbnails", v.owner_id, vid), { recursive: true, force: true });
        if (v.owner_id !== uid) logAdminAction(uid, "video.remove", "video", vid, { reason: "deleted" });
        syncCountsAndFounder();
        return replyRpc(null);
      }

      // Feed & Profile RPCs
      if (fn === "feed_page" || fn === "following_page") {
        const lim = Math.min(50, Math.max(1, Number(args.p_limit) || 8));
        const before = args.p_before ? String(args.p_before) : null;
        const beforeId = args.p_before_id ? String(args.p_before_id) : null;
        let rows = db
          .prepare(
            `SELECT v.* FROM videos v
             JOIN profiles p ON p.id = v.owner_id
             WHERE v.status = 'ready' AND v.visibility = 'public' AND v.removed_at IS NULL AND p.banned_at IS NULL
             ORDER BY COALESCE(v.published_at, v.created_at) DESC, v.id DESC`,
          )
          .all();
        if (fn === "following_page") {
          if (!uid) return replyRpc([]);
          const followed = new Set(db.prepare("SELECT following_id FROM follows WHERE follower_id = ?").all(uid).map((r) => r.following_id));
          rows = rows.filter((v) => followed.has(v.owner_id));
        }
        if (before) {
          rows = rows.filter((v) => {
            const t = v.published_at || v.created_at;
            return t < before || (t === before && (!beforeId || v.id < beforeId));
          });
        }
        return replyRpc(rows.slice(0, lim).map((v) => buildVideoCard(v, uid)).filter(Boolean));
      }

      if (fn === "video_by_id") {
        const vid = String(args.p_video ?? "").toLowerCase();
        const v = db.prepare("SELECT * FROM videos WHERE lower(id) = ?").get(vid);
        return replyRpc(buildVideoCard(v, uid));
      }

      if (fn === "profile_page") {
        const uname = String(args.p_username ?? "").toLowerCase();
        const lim = Math.min(60, Math.max(1, Number(args.p_limit) || 24));
        const p = db.prepare("SELECT * FROM profiles WHERE lower(username) = ?").get(uname);
        if (!p || (p.banned_at && uid !== p.id && !isAdminUser(uid))) return replyRpc(null);
        const mine = Boolean(uid && uid === p.id);
        const rawVids = mine
          ? db.prepare("SELECT * FROM videos WHERE owner_id = ? ORDER BY created_at DESC LIMIT ?").all(p.id, lim)
          : db
              .prepare(
                "SELECT * FROM videos WHERE owner_id = ? AND status = 'ready' AND visibility = 'public' AND removed_at IS NULL ORDER BY COALESCE(published_at, created_at) DESC LIMIT ?",
              )
              .all(p.id, lim);
        const following = uid
          ? Boolean(db.prepare("SELECT 1 FROM follows WHERE follower_id = ? AND following_id = ?").get(uid, p.id))
          : false;
        return replyRpc({
          profile: {
            ...authorObj(p),
            bio: p.bio || "",
            banned: Boolean(p.banned_at),
            follower_count: Number(p.follower_count) || 0,
            following_count: Number(p.following_count) || 0,
            video_count: Number(p.video_count) || 0,
            like_count: Number(p.like_count) || 0,
          },
          videos: rawVids.map((v) => buildVideoCard(v, uid)).filter(Boolean),
          following,
          mine,
        });
      }

      if (fn === "my_clips") {
        if (!uid) return replyRpc([]);
        const kind = String(args.p_kind ?? "liked");
        const lim = Math.min(60, Math.max(1, Number(args.p_limit) || 24));
        const tbl = kind === "saved" ? "saves" : "likes";
        const rows = db
          .prepare(`SELECT v.* FROM ${tbl} x JOIN videos v ON v.id = x.video_id WHERE x.user_id = ? ORDER BY x.created_at DESC LIMIT ?`)
          .all(uid, lim);
        return replyRpc(rows.map((v) => buildVideoCard(v, uid)).filter(Boolean));
      }

      // Social engagement RPCs
      if (fn === "toggle_like") {
        if (!uid) return sendRpcError(res, "not_signed_in", 401);
        if (isBannedUser(uid)) return sendRpcError(res, "banned", 403);
        const vid = String(args.p_video ?? "");
        const v = db.prepare("SELECT * FROM videos WHERE id = ? AND removed_at IS NULL").get(vid);
        if (!v) return sendRpcError(res, "not_found", 404);
        const has = Boolean(db.prepare("SELECT 1 FROM likes WHERE user_id = ? AND video_id = ?").get(uid, vid));
        const want = typeof args.p_on === "boolean" ? args.p_on : !has;
        if (want && !has) {
          db.prepare("INSERT INTO likes (user_id, video_id, created_at) VALUES (?, ?, ?)").run(uid, vid, nowIso());
          addNotification(v.owner_id, uid, "like", vid, null);
        } else if (!want && has) {
          db.prepare("DELETE FROM likes WHERE user_id = ? AND video_id = ?").run(uid, vid);
        }
        syncCountsAndFounder();
        const cnt = db.prepare("SELECT like_count FROM videos WHERE id = ?").get(vid)?.like_count ?? 0;
        return replyRpc({ liked: want, like_count: Number(cnt) });
      }

      if (fn === "toggle_save") {
        if (!uid) return sendRpcError(res, "not_signed_in", 401);
        if (isBannedUser(uid)) return sendRpcError(res, "banned", 403);
        const vid = String(args.p_video ?? "");
        const v = db.prepare("SELECT * FROM videos WHERE id = ? AND removed_at IS NULL").get(vid);
        if (!v) return sendRpcError(res, "not_found", 404);
        const has = Boolean(db.prepare("SELECT 1 FROM saves WHERE user_id = ? AND video_id = ?").get(uid, vid));
        const want = typeof args.p_on === "boolean" ? args.p_on : !has;
        if (want && !has) db.prepare("INSERT INTO saves (user_id, video_id, created_at) VALUES (?, ?, ?)").run(uid, vid, nowIso());
        else if (!want && has) db.prepare("DELETE FROM saves WHERE user_id = ? AND video_id = ?").run(uid, vid);
        syncCountsAndFounder();
        const cnt = db.prepare("SELECT save_count FROM videos WHERE id = ?").get(vid)?.save_count ?? 0;
        return replyRpc({ saved: want, save_count: Number(cnt) });
      }

      if (fn === "toggle_follow") {
        if (!uid) return sendRpcError(res, "not_signed_in", 401);
        if (isBannedUser(uid)) return sendRpcError(res, "banned", 403);
        const target = String(args.p_user ?? "");
        if (!target || target === uid) return sendRpcError(res, "cannot_follow_self");
        const has = Boolean(db.prepare("SELECT 1 FROM follows WHERE follower_id = ? AND following_id = ?").get(uid, target));
        const want = typeof args.p_on === "boolean" ? args.p_on : !has;
        if (want && !has) {
          db.prepare("INSERT INTO follows (follower_id, following_id, created_at) VALUES (?, ?, ?)").run(uid, target, nowIso());
          addNotification(target, uid, "follow", null, null);
        } else if (!want && has) {
          db.prepare("DELETE FROM follows WHERE follower_id = ? AND following_id = ?").run(uid, target);
        }
        syncCountsAndFounder();
        const cnt = db.prepare("SELECT follower_count FROM profiles WHERE id = ?").get(target)?.follower_count ?? 0;
        return replyRpc({ following: want, follower_count: Number(cnt) });
      }

      if (fn === "record_view") {
        const vid = String(args.p_video ?? "");
        const key = uid ? `u:${uid}` : `g:${String(args.p_viewer_key || "anon").slice(0, 64)}`;
        const day = nowIso().slice(0, 10);
        try {
          const info = db
            .prepare("INSERT INTO views (video_id, viewer_key, day, created_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING")
            .run(vid, key, day, nowIso());
          if (info.changes > 0) db.prepare("UPDATE videos SET view_count = view_count + 1 WHERE id = ?").run(vid);
        } catch {}
        return replyRpc(null);
      }

      if (fn === "record_share") {
        const vid = String(args.p_video ?? "");
        db.prepare("UPDATE videos SET share_count = share_count + 1 WHERE id = ?").run(vid);
        const cnt = db.prepare("SELECT share_count FROM videos WHERE id = ?").get(vid)?.share_count ?? 0;
        return replyRpc(Number(cnt));
      }

      // Comments RPCs
      if (fn === "video_comments") {
        const vid = String(args.p_video ?? "");
        const lim = Math.min(100, Math.max(1, Number(args.p_limit) || 30));
        const rows = db
          .prepare("SELECT * FROM comments WHERE video_id = ? AND parent_id IS NULL AND removed_at IS NULL ORDER BY created_at DESC LIMIT ?")
          .all(vid, lim);
        return replyRpc(rows.map((c) => buildCommentCard(c, uid)).filter(Boolean));
      }

      if (fn === "comment_replies") {
        const pid = String(args.p_comment ?? "");
        const lim = Math.min(100, Math.max(1, Number(args.p_limit) || 50));
        const rows = db
          .prepare("SELECT * FROM comments WHERE parent_id = ? AND removed_at IS NULL ORDER BY created_at ASC LIMIT ?")
          .all(pid, lim);
        return replyRpc(rows.map((c) => buildCommentCard(c, uid)).filter(Boolean));
      }

      if (fn === "add_comment") {
        if (!uid) return sendRpcError(res, "not_signed_in", 401);
        if (isBannedUser(uid)) return sendRpcError(res, "banned", 403);
        if (siteSettingVal("comments_enabled", true) === false) return sendRpcError(res, "comments_paused", 403);
        const vid = String(args.p_video ?? "");
        const body = String(args.p_body ?? "").trim();
        const parentId = args.p_parent ? String(args.p_parent) : null;
        if (!body) return sendRpcError(res, "comment_empty");
        if (body.length > 500) return sendRpcError(res, "comment_too_long");
        const v = db.prepare("SELECT * FROM videos WHERE id = ? AND removed_at IS NULL").get(vid);
        if (!v) return sendRpcError(res, "not_found", 404);
        let parentRow = null;
        if (parentId) {
          parentRow = db.prepare("SELECT * FROM comments WHERE id = ? AND video_id = ? AND removed_at IS NULL").get(parentId, vid);
          if (!parentRow) return sendRpcError(res, "not_found", 404);
        }
        const cid = randomUUID();
        const ts = nowIso();
        db.prepare(
          "INSERT INTO comments (id, video_id, user_id, parent_id, body, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        ).run(cid, vid, uid, parentRow ? parentRow.parent_id || parentRow.id : null, body, ts);
        syncCountsAndFounder();
        if (parentRow) addNotification(parentRow.user_id, uid, "reply", vid, cid);
        else addNotification(v.owner_id, uid, "comment", vid, cid);
        const created = db.prepare("SELECT * FROM comments WHERE id = ?").get(cid);
        return replyRpc(buildCommentCard(created, uid));
      }

      if (fn === "delete_comment") {
        if (!uid) return sendRpcError(res, "not_signed_in", 401);
        const cid = String(args.p_comment ?? "");
        const c = db.prepare("SELECT * FROM comments WHERE id = ?").get(cid);
        if (!c) return sendRpcError(res, "not_found", 404);
        const v = db.prepare("SELECT owner_id FROM videos WHERE id = ?").get(c.video_id);
        if (c.user_id !== uid && v?.owner_id !== uid && !isAdminUser(uid)) return sendRpcError(res, "not_allowed", 403);
        db.prepare("DELETE FROM comments WHERE id = ? OR parent_id = ?").run(cid, cid);
        syncCountsAndFounder();
        return replyRpc(null);
      }

      if (fn === "toggle_comment_like") {
        if (!uid) return sendRpcError(res, "not_signed_in", 401);
        if (isBannedUser(uid)) return sendRpcError(res, "banned", 403);
        const cid = String(args.p_comment ?? "");
        const c = db.prepare("SELECT * FROM comments WHERE id = ? AND removed_at IS NULL").get(cid);
        if (!c) return sendRpcError(res, "not_found", 404);
        const has = Boolean(db.prepare("SELECT 1 FROM comment_likes WHERE user_id = ? AND comment_id = ?").get(uid, cid));
        const want = typeof args.p_on === "boolean" ? args.p_on : !has;
        if (want && !has) {
          db.prepare("INSERT INTO comment_likes (user_id, comment_id, created_at) VALUES (?, ?, ?)").run(uid, cid, nowIso());
          addNotification(c.user_id, uid, "comment_like", c.video_id, cid);
        } else if (!want && has) {
          db.prepare("DELETE FROM comment_likes WHERE user_id = ? AND comment_id = ?").run(uid, cid);
        }
        syncCountsAndFounder();
        const cnt = db.prepare("SELECT like_count FROM comments WHERE id = ?").get(cid)?.like_count ?? 0;
        return replyRpc({ liked: want, like_count: Number(cnt) });
      }

      // Discover, Search, Hashtag & Follow Lists
      if (fn === "discover_page") {
        const liveVids = db
          .prepare(
            `SELECT v.* FROM videos v JOIN profiles p ON p.id = v.owner_id
             WHERE v.status = 'ready' AND v.visibility = 'public' AND v.removed_at IS NULL AND p.banned_at IS NULL
             ORDER BY v.view_count DESC, v.like_count DESC, v.created_at DESC LIMIT 18`,
          )
          .all();
        const tagCounts = new Map();
        for (const v of liveVids) {
          for (const t of parseJson(v.hashtags, [])) tagCounts.set(t, (tagCounts.get(t) || 0) + 1);
        }
        const tags = [...tagCounts.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 12)
          .map(([tag, clips]) => ({ tag, clips }));
        const creators = db
          .prepare("SELECT * FROM profiles WHERE onboarded = 1 AND banned_at IS NULL ORDER BY verified DESC, follower_count DESC, video_count DESC LIMIT 12")
          .all()
          .map(creatorCard);
        return replyRpc({
          tags,
          creators,
          clips: liveVids.map((v) => buildVideoCard(v, uid)).filter(Boolean),
        });
      }

      if (fn === "search_all") {
        const q = String(args.p_q ?? "").trim().toLowerCase();
        const lim = Math.min(40, Math.max(1, Number(args.p_limit) || 18));
        if (!q) return replyRpc({ q: "", people: [], tags: [], clips: [] });
        const people = db
          .prepare("SELECT * FROM profiles WHERE banned_at IS NULL AND (lower(username) LIKE ? OR lower(display_name) LIKE ?) ORDER BY verified DESC, follower_count DESC LIMIT ?")
          .all(`%${q}%`, `%${q}%`, lim)
          .map(creatorCard);
        const allLive = db
          .prepare(
            `SELECT v.* FROM videos v JOIN profiles p ON p.id = v.owner_id
             WHERE v.status = 'ready' AND v.visibility = 'public' AND v.removed_at IS NULL AND p.banned_at IS NULL
             ORDER BY v.created_at DESC`,
          )
          .all();
        const tagCounts = new Map();
        for (const v of allLive) {
          for (const t of parseJson(v.hashtags, [])) {
            if (t.includes(q.replace(/^#/, ""))) tagCounts.set(t, (tagCounts.get(t) || 0) + 1);
          }
        }
        const matchingClips = allLive
          .filter((v) => v.caption.toLowerCase().includes(q) || v.hashtags.toLowerCase().includes(q))
          .slice(0, lim)
          .map((v) => buildVideoCard(v, uid))
          .filter(Boolean);
        return replyRpc({
          q,
          people,
          tags: [...tagCounts.entries()].slice(0, 12).map(([tag, clips]) => ({ tag, clips })),
          clips: matchingClips,
        });
      }

      if (fn === "hashtag_page") {
        const tag = String(args.p_tag ?? "").replace(/^#+/, "").toLowerCase();
        const allLive = db
          .prepare(
            `SELECT v.* FROM videos v JOIN profiles p ON p.id = v.owner_id
             WHERE v.status = 'ready' AND v.visibility = 'public' AND v.removed_at IS NULL AND p.banned_at IS NULL
             ORDER BY v.created_at DESC`,
          )
          .all()
          .filter((v) => parseJson(v.hashtags, []).includes(tag));
        const viewCount = allLive.reduce((acc, v) => acc + (Number(v.view_count) || 0), 0);
        return replyRpc({
          tag,
          clip_count: allLive.length,
          view_count: viewCount,
          videos: allLive.slice(0, 36).map((v) => buildVideoCard(v, uid)).filter(Boolean),
        });
      }

      if (fn === "follow_list") {
        const uname = String(args.p_username ?? "").toLowerCase();
        const kind = String(args.p_kind ?? "followers");
        const p = db.prepare("SELECT * FROM profiles WHERE lower(username) = ? AND banned_at IS NULL").get(uname);
        if (!p) return replyRpc(null);
        const rows =
          kind === "following"
            ? db.prepare("SELECT pr.* FROM follows f JOIN profiles pr ON pr.id = f.following_id WHERE f.follower_id = ? AND pr.banned_at IS NULL ORDER BY f.created_at DESC LIMIT 60").all(p.id)
            : db.prepare("SELECT pr.* FROM follows f JOIN profiles pr ON pr.id = f.follower_id WHERE f.following_id = ? AND pr.banned_at IS NULL ORDER BY f.created_at DESC LIMIT 60").all(p.id);
        return replyRpc({ username: p.username, people: rows.map(creatorCard) });
      }

      // Inbox & Direct Messages
      if (fn === "inbox_unread") {
        if (!uid) return replyRpc(0);
        return replyRpc(db.prepare("SELECT COUNT(*) AS c FROM notifications WHERE user_id = ? AND read_at IS NULL").get(uid).c);
      }

      if (fn === "inbox_mark_read") {
        if (uid) db.prepare("UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL").run(nowIso(), uid);
        return replyRpc(null);
      }

      if (fn === "inbox_page") {
        if (!uid) return replyRpc([]);
        const lim = Math.min(80, Math.max(1, Number(args.p_limit) || 40));
        const rows = db.prepare("SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT ?").all(uid, lim);
        return replyRpc(
          rows
            .map((n) => {
              const actor = db.prepare("SELECT * FROM profiles WHERE id = ?").get(n.actor_id);
              if (!actor) return null;
              const v = n.video_id ? db.prepare("SELECT id, caption, thumbnail_url FROM videos WHERE id = ?").get(n.video_id) : null;
              const cm = n.comment_id ? db.prepare("SELECT body FROM comments WHERE id = ?").get(n.comment_id) : null;
              return {
                id: n.id,
                kind: n.kind,
                created_at: n.created_at,
                unread: !n.read_at,
                actor: authorObj(actor),
                video: v ? { id: v.id, caption: v.caption, thumbnail_url: v.thumbnail_url } : null,
                comment: cm?.body ?? null,
              };
            })
            .filter(Boolean),
        );
      }

      if (fn === "dm_unread") {
        if (!uid) return replyRpc(0);
        return replyRpc(db.prepare("SELECT COUNT(*) AS c FROM messages WHERE receiver_id = ? AND read_at IS NULL").get(uid).c);
      }

      const buildMsg = (m) => {
        const v = m.video_id
          ? db.prepare("SELECT v.id, v.caption, v.thumbnail_url, p.username FROM videos v JOIN profiles p ON p.id = v.owner_id WHERE v.id = ?").get(m.video_id)
          : null;
        return {
          id: m.id,
          body: m.body || "",
          created_at: m.created_at,
          mine: m.sender_id === uid,
          video: v ? { id: v.id, caption: v.caption, thumbnail_url: v.thumbnail_url, username: v.username } : null,
          had_video: Boolean(m.had_video && !v),
        };
      };

      if (fn === "dm_threads") {
        if (!uid) return replyRpc([]);
        const all = db
          .prepare("SELECT * FROM messages WHERE sender_id = ? OR receiver_id = ? ORDER BY id DESC")
          .all(uid, uid);
        const byPartner = new Map();
        for (const m of all) {
          const otherId = m.sender_id === uid ? m.receiver_id : m.sender_id;
          if (!byPartner.has(otherId)) byPartner.set(otherId, m);
        }
        const out = [];
        for (const [otherId, lastMsg] of byPartner.entries()) {
          const other = db.prepare("SELECT * FROM profiles WHERE id = ? AND banned_at IS NULL").get(otherId);
          if (!other) continue;
          const unread = db.prepare("SELECT COUNT(*) AS c FROM messages WHERE sender_id = ? AND receiver_id = ? AND read_at IS NULL").get(otherId, uid).c;
          out.push({ with: creatorCard(other), last: buildMsg(lastMsg), unread: Number(unread) });
        }
        return replyRpc(out);
      }

      if (fn === "dm_thread") {
        if (!uid) return sendRpcError(res, "not_signed_in", 401);
        const uname = String(args.p_username ?? "").toLowerCase();
        const other = db.prepare("SELECT * FROM profiles WHERE lower(username) = ? AND banned_at IS NULL").get(uname);
        if (!other) return replyRpc(null);
        db.prepare("UPDATE messages SET read_at = ? WHERE sender_id = ? AND receiver_id = ? AND read_at IS NULL").run(nowIso(), other.id, uid);
        const msgs = db
          .prepare("SELECT * FROM messages WHERE (sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?) ORDER BY id ASC LIMIT 100")
          .all(uid, other.id, other.id, uid);
        return replyRpc({ with: creatorCard(other), messages: msgs.map(buildMsg) });
      }

      if (fn === "send_message") {
        if (!uid) return sendRpcError(res, "not_signed_in", 401);
        if (isBannedUser(uid)) return sendRpcError(res, "banned", 403);
        const to = String(args.p_to ?? "");
        const body = String(args.p_body ?? "").trim();
        const vid = args.p_video ? String(args.p_video) : null;
        if (!body && !vid) return sendRpcError(res, "message_empty");
        const ts = nowIso();
        const info = db
          .prepare("INSERT INTO messages (sender_id, receiver_id, body, video_id, had_video, created_at) VALUES (?, ?, ?, ?, ?, ?)")
          .run(uid, to, body.slice(0, 1000), vid, vid ? 1 : 0, ts);
        const row = db.prepare("SELECT * FROM messages WHERE id = ?").get(info.lastInsertRowid);
        return replyRpc(buildMsg(row));
      }

      // Reports & Admin Panel RPCs
      if (fn === "report_content") {
        if (!uid) return sendRpcError(res, "not_signed_in", 401);
        const type = args.p_type === "comment" ? "comment" : "video";
        const targetId = String(args.p_id ?? "");
        let videoId = targetId;
        let commentId = null;
        if (type === "comment") {
          const c = db.prepare("SELECT video_id FROM comments WHERE id = ?").get(targetId);
          if (!c) return sendRpcError(res, "not_found", 404);
          videoId = c.video_id;
          commentId = targetId;
        }
        db.prepare(
          "INSERT INTO reports (id, reporter_id, target_type, video_id, comment_id, reason, note, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?)",
        ).run(randomUUID(), uid, type, videoId, commentId, String(args.p_reason ?? "other"), String(args.p_note ?? "").slice(0, 300), nowIso());
        return replyRpc(null);
      }

      // Admin-only RPCs
      if (fn.startsWith("admin_") || fn === "set_feature_flag" || fn === "set_site_setting") {
        if (!uid) return sendRpcError(res, "not_signed_in", 401);
        if (!isAdminUser(uid)) return sendRpcError(res, "not_admin", 403);

        if (fn === "set_feature_flag") {
          const key = String(args.p_key ?? "");
          const mode = String(args.p_mode ?? "");
          if (!["off", "test", "everyone"].includes(mode)) return sendRpcError(res, "bad_mode");
          if (key === "admin" && mode === "off") return sendRpcError(res, "locked");
          const old = db.prepare("SELECT * FROM feature_flags WHERE key = ?").get(key);
          if (!old) return sendRpcError(res, "not_found", 404);
          const users = parseJson(old.users, []);
          if (mode === "test" && !users.includes(uid)) users.push(uid);
          db.prepare("UPDATE feature_flags SET mode = ?, users = ?, updated_at = ?, updated_by = ? WHERE key = ?").run(
            mode,
            JSON.stringify(users),
            nowIso(),
            uid,
            key,
          );
          logAdminAction(uid, "flag.set", "flag", key, { from: old.mode, to: mode });
          return replyRpc({ key, mode });
        }

        if (fn === "set_site_setting") {
          const key = String(args.p_key ?? "");
          const s = db.prepare("SELECT * FROM site_settings WHERE key = ?").get(key);
          if (!s) return sendRpcError(res, "not_found", 404);
          const oldVal = parseJson(s.value, null);
          db.prepare("UPDATE site_settings SET value = ?, updated_at = ?, updated_by = ? WHERE key = ?").run(
            JSON.stringify(args.p_value),
            nowIso(),
            uid,
            key,
          );
          logAdminAction(uid, "setting.set", "setting", key, { from: oldVal, to: args.p_value });
          return replyRpc({ key, value: args.p_value });
        }

        if (fn === "admin_flags") {
          const rows = db.prepare("SELECT * FROM feature_flags ORDER BY key ASC").all();
          return replyRpc(
            rows.map((f) => {
              const users = parseJson(f.users, []);
              return {
                key: f.key,
                label: f.label,
                description: f.description,
                mode: f.mode,
                testers: users.length,
                me_listed: users.includes(uid),
                updated_at: f.updated_at,
                updated_by: adminWho(f.updated_by),
              };
            }),
          );
        }

        if (fn === "admin_settings") {
          const rows = db.prepare("SELECT * FROM site_settings ORDER BY sort ASC").all();
          return replyRpc(
            rows.map((s) => ({
              key: s.key,
              label: s.label,
              description: s.description,
              kind: s.kind,
              value: parseJson(s.value, ""),
              options: parseJson(s.options, []),
              min: s.min_value,
              max: s.max_value,
              updated_at: s.updated_at,
              updated_by: adminWho(s.updated_by),
            })),
          );
        }

        if (fn === "admin_accounts") {
          const q = String(args.p_q ?? "").trim().toLowerCase();
          const st = String(args.p_state ?? "all");
          let rows = db.prepare("SELECT * FROM profiles ORDER BY created_at DESC LIMIT 100").all();
          if (q) rows = rows.filter((p) => p.username.toLowerCase().includes(q) || p.display_name.toLowerCase().includes(q));
          if (st === "banned") rows = rows.filter((p) => Boolean(p.banned_at));
          if (st === "verified") rows = rows.filter((p) => Boolean(p.verified));
          if (st === "invited") rows = rows.filter((p) => Boolean(p.invited));
          return replyRpc(
            rows.map((p) => ({
              id: p.id,
              username: p.username,
              display_name: p.display_name,
              avatar_url: p.avatar_url,
              verified: Boolean(p.verified),
              invited: Boolean(p.invited),
              onboarded: Boolean(p.onboarded),
              banned: Boolean(p.banned_at),
              banned_reason: p.banned_reason,
              is_admin: isAdminUser(p.id),
              video_count: Number(p.video_count) || 0,
              follower_count: Number(p.follower_count) || 0,
              created_at: p.created_at,
            })),
          );
        }

        if (fn === "admin_set_mark") {
          const target = String(args.p_user ?? "");
          const mark = String(args.p_mark ?? "");
          const on = Boolean(args.p_on);
          if (isOwnerUserId(target) && !on) return sendRpcError(res, "cannot_ban_admin", 403);
          if (mark === "verified" || mark === "invited") {
            db.prepare(`UPDATE profiles SET ${mark} = ? WHERE id = ?`).run(on ? 1 : 0, target);
            logAdminAction(uid, `account.${mark}`, "account", target, { on });
          }
          return replyRpc(null);
        }

        if (fn === "admin_set_admin") {
          const target = String(args.p_user ?? "");
          const on = Boolean(args.p_on);
          if (isOwnerUserId(target) && !on) return sendRpcError(res, "cannot_ban_admin", 403);
          if (on) {
            db.prepare("INSERT INTO admins (user_id, note, added_at) VALUES (?, 'granted', ?) ON CONFLICT(user_id) DO NOTHING").run(target, nowIso());
          } else {
            db.prepare("DELETE FROM admins WHERE user_id = ?").run(target);
          }
          logAdminAction(uid, "account.admin", "account", target, { on });
          return replyRpc(null);
        }

        if (fn === "admin_ban") {
          const target = String(args.p_user ?? "");
          if (isOwnerUserId(target) || isAdminUser(target)) return sendRpcError(res, "cannot_ban_admin", 403);
          const reason = String(args.p_reason ?? "").trim();
          db.prepare("UPDATE profiles SET banned_at = ?, banned_reason = ?, banned_by = ? WHERE id = ?").run(nowIso(), reason || null, uid, target);
          logAdminAction(uid, "account.ban", "account", target, { reason });
          syncCountsAndFounder();
          return replyRpc(null);
        }

        if (fn === "admin_unban") {
          const target = String(args.p_user ?? "");
          db.prepare("UPDATE profiles SET banned_at = NULL, banned_reason = NULL, banned_by = NULL WHERE id = ?").run(target);
          logAdminAction(uid, "account.unban", "account", target, {});
          syncCountsAndFounder();
          return replyRpc(null);
        }

        if (fn === "admin_videos") {
          const q = String(args.p_q ?? "").trim().toLowerCase();
          const st = String(args.p_state ?? "all");
          let rows = db.prepare("SELECT * FROM videos ORDER BY created_at DESC LIMIT 100").all();
          if (q) {
            rows = rows.filter((v) => {
              const owner = adminWho(v.owner_id);
              return (
                v.id.toLowerCase().includes(q) ||
                v.caption.toLowerCase().includes(q) ||
                v.hashtags.toLowerCase().includes(q) ||
                (owner?.username ?? "").toLowerCase().includes(q.replace(/^@/, ""))
              );
            });
          }
          if (st === "live") rows = rows.filter((v) => v.status === "ready" && !v.removed_at);
          if (st === "removed") rows = rows.filter((v) => Boolean(v.removed_at));
          if (st === "processing") rows = rows.filter((v) => v.status === "uploading" || v.status === "uploaded" || v.status === "processing");
          if (st === "failed") rows = rows.filter((v) => v.status === "failed");
          return replyRpc(
            rows.map((v) => ({
              id: v.id,
              caption: v.caption,
              hashtags: parseJson(v.hashtags, []),
              status: v.status,
              visibility: v.visibility,
              thumbnail_url: v.thumbnail_url,
              duration_s: v.duration_s,
              error: v.error,
              view_count: Number(v.view_count) || 0,
              like_count: Number(v.like_count) || 0,
              comment_count: Number(v.comment_count) || 0,
              created_at: v.created_at,
              removed: Boolean(v.removed_at),
              removed_reason: v.removed_reason,
              owner: adminWho(v.owner_id),
              open_reports: db.prepare("SELECT COUNT(*) AS c FROM reports WHERE video_id = ? AND status = 'open'").get(v.id).c,
            })),
          );
        }

        if (fn === "admin_remove_video") {
          const vid = String(args.p_video ?? "");
          const reason = String(args.p_reason ?? "").trim();
          const ts = nowIso();
          db.prepare("UPDATE videos SET removed_at = ?, removed_by = ?, removed_reason = ? WHERE id = ?").run(ts, uid, reason || null, vid);
          db.prepare("UPDATE reports SET status = 'actioned', resolved_by = ?, resolved_at = ? WHERE video_id = ? AND status = 'open'").run(uid, ts, vid);
          logAdminAction(uid, "video.remove", "video", vid, { reason });
          syncCountsAndFounder();
          return replyRpc(null);
        }

        if (fn === "admin_restore_video") {
          const vid = String(args.p_video ?? "");
          db.prepare("UPDATE videos SET removed_at = NULL, removed_by = NULL, removed_reason = NULL WHERE id = ?").run(vid);
          logAdminAction(uid, "video.restore", "video", vid, {});
          syncCountsAndFounder();
          return replyRpc(null);
        }

        if (fn === "admin_remove_comment") {
          const cid = String(args.p_comment ?? "");
          const ts = nowIso();
          db.prepare("UPDATE comments SET removed_at = ?, removed_by = ? WHERE id = ?").run(ts, uid, cid);
          db.prepare("UPDATE reports SET status = 'actioned', resolved_by = ?, resolved_at = ? WHERE comment_id = ? AND status = 'open'").run(uid, ts, cid);
          logAdminAction(uid, "comment.remove", "comment", cid, {});
          syncCountsAndFounder();
          return replyRpc(null);
        }

        if (fn === "admin_dismiss_report") {
          const rid = String(args.p_report ?? "");
          db.prepare("UPDATE reports SET status = 'dismissed', resolved_by = ?, resolved_at = ? WHERE id = ?").run(uid, nowIso(), rid);
          logAdminAction(uid, "report.dismiss", "report", rid, {});
          return replyRpc(null);
        }

        if (fn === "admin_reports") {
          const wantOpen = args.p_status !== "closed";
          const rows = wantOpen
            ? db.prepare("SELECT * FROM reports WHERE status = 'open' ORDER BY created_at ASC LIMIT 60").all()
            : db.prepare("SELECT * FROM reports WHERE status <> 'open' ORDER BY resolved_at DESC LIMIT 60").all();
          return replyRpc(
            rows
              .map((r) => {
                const v = db.prepare("SELECT * FROM videos WHERE id = ?").get(r.video_id);
                if (!v) return null;
                const cm = r.comment_id ? db.prepare("SELECT * FROM comments WHERE id = ?").get(r.comment_id) : null;
                return {
                  id: r.id,
                  target_type: r.target_type,
                  reason: r.reason,
                  note: r.note,
                  status: r.status,
                  created_at: r.created_at,
                  resolved_at: r.resolved_at,
                  reporter: adminWho(r.reporter_id),
                  resolved_by: adminWho(r.resolved_by),
                  video: {
                    id: v.id,
                    caption: v.caption,
                    thumbnail_url: v.thumbnail_url,
                    removed: Boolean(v.removed_at),
                    owner: adminWho(v.owner_id),
                  },
                  comment: cm
                    ? { id: cm.id, body: cm.body, removed: Boolean(cm.removed_at), author: adminWho(cm.user_id) }
                    : null,
                };
              })
              .filter(Boolean),
          );
        }

        if (fn === "admin_log_page") {
          const lim = Math.min(100, Math.max(1, Number(args.p_limit) || 50));
          const rows = db.prepare("SELECT * FROM admin_log ORDER BY id DESC LIMIT ?").all(lim);
          return replyRpc(
            rows.map((l) => {
              let targetName = null;
              if (l.target_type === "account") {
                const p = adminWho(l.target_id);
                if (p) targetName = `@${p.username}`;
              }
              return {
                id: l.id,
                action: l.action,
                target_type: l.target_type,
                target_id: l.target_id,
                target_name: targetName,
                details: parseJson(l.details, {}),
                created_at: l.created_at,
                actor: adminWho(l.actor_id),
              };
            }),
          );
        }

        if (fn === "admin_stats") {
          const daysCount = Math.min(30, Math.max(1, Number(args.p_days) || 14));
          const days = [];
          for (let i = daysCount - 1; i >= 0; i--) {
            const d = new Date(Date.now() - i * 86400_000).toISOString().slice(0, 10);
            days.push({
              day: d,
              signups: db.prepare("SELECT COUNT(*) AS c FROM users WHERE substr(created_at,1,10) = ?").get(d).c,
              uploads: db.prepare("SELECT COUNT(*) AS c FROM videos WHERE substr(created_at,1,10) = ?").get(d).c,
              views: db.prepare("SELECT COUNT(*) AS c FROM views WHERE day = ?").get(d).c,
            });
          }
          return replyRpc({
            days,
            totals: {
              accounts: db.prepare("SELECT COUNT(*) AS c FROM profiles").get().c,
              clips: db.prepare("SELECT COUNT(*) AS c FROM videos WHERE status = 'ready' AND removed_at IS NULL").get().c,
              views: db.prepare("SELECT COALESCE(SUM(view_count),0) AS c FROM videos").get().c,
              open_reports: db.prepare("SELECT COUNT(*) AS c FROM reports WHERE status = 'open'").get().c,
              banned: db.prepare("SELECT COUNT(*) AS c FROM profiles WHERE banned_at IS NOT NULL").get().c,
              in_queue: db.prepare("SELECT COUNT(*) AS c FROM videos WHERE status IN ('uploading','uploaded','processing')").get().c,
              failed: db.prepare("SELECT COUNT(*) AS c FROM videos WHERE status = 'failed'").get().c,
            },
          });
        }
      }

      return replyRpc(null);
    }

    // Table queries (/rest/v1/<tableName>)
    const table = sub.replace(/^\//, "");
    const eq = (col) => {
      const v = url.searchParams.get(col);
      return v && v.startsWith("eq.") ? v.slice(3) : null;
    };

    if (table === "feature_flags") {
      let rows = db.prepare("SELECT key, label, description, mode, users, updated_at FROM feature_flags").all();
      if (eq("key")) rows = rows.filter((r) => r.key === eq("key"));
      return answer(rows.map((r) => ({ ...r, users: parseJson(r.users, []) })));
    }

    if (table === "site_settings") {
      let rows = db.prepare("SELECT * FROM site_settings ORDER BY sort ASC").all();
      if (eq("key")) rows = rows.filter((r) => r.key === eq("key"));
      return answer(rows.map((r) => ({ ...r, value: parseJson(r.value, ""), options: parseJson(r.options, []) })));
    }

    if (table === "profiles") {
      if (req.method === "PATCH") {
        if (!uid) return sendJson(res, 401, { message: "Unauthorized" });
        const body = await readJsonBody(req);
        if ("username" in body && typeof body.username === "string") {
          const uname = body.username.trim().toLowerCase();
          if (isGekdake(uname) && !isOwnerUserId(uid)) return sendJson(res, 400, { code: "23505", message: "username_taken" });
          if (!isGekdake(uname) && !usernameIsValid(uname)) return sendJson(res, 400, { message: "invalid_username" });
          const hit = db.prepare("SELECT id FROM profiles WHERE lower(username) = ? AND id <> ?").get(uname, uid);
          if (hit) return sendJson(res, 400, { code: "23505", message: "username_taken" });
          db.prepare("UPDATE profiles SET username = ? WHERE id = ?").run(uname, uid);
        }
        if ("display_name" in body) {
          const dn = String(body.display_name ?? "").trim().slice(0, 50);
          if (isGekdake(dn) && !isOwnerUserId(uid)) return sendJson(res, 400, { code: "23505", message: "username_taken" });
          db.prepare("UPDATE profiles SET display_name = ? WHERE id = ?").run(dn, uid);
        }
        if ("bio" in body) db.prepare("UPDATE profiles SET bio = ? WHERE id = ?").run(String(body.bio ?? "").slice(0, 300), uid);
        if ("avatar_url" in body) db.prepare("UPDATE profiles SET avatar_url = ? WHERE id = ?").run(body.avatar_url || null, uid);
        const p = db.prepare("SELECT * FROM profiles WHERE id = ?").get(uid);
        return answer(p ? [{ ...p, onboarded: Boolean(p.onboarded), verified: Boolean(p.verified) }] : []);
      }
      let rows = db.prepare("SELECT * FROM profiles").all();
      if (eq("id")) rows = rows.filter((r) => r.id === eq("id"));
      if (eq("username")) rows = rows.filter((r) => r.username.toLowerCase() === eq("username").toLowerCase());
      return answer(
        rows.map((p) => ({
          id: p.id,
          username: p.username,
          display_name: p.display_name,
          avatar_url: p.avatar_url,
          bio: p.bio,
          onboarded: Boolean(p.onboarded),
          verified: Boolean(p.verified),
          follower_count: Number(p.follower_count) || 0,
          following_count: Number(p.following_count) || 0,
          video_count: Number(p.video_count) || 0,
          like_count: Number(p.like_count) || 0,
          created_at: p.created_at,
        })),
      );
    }

    if (table === "videos") {
      let rows = db.prepare("SELECT * FROM videos ORDER BY created_at DESC").all();
      if (eq("id")) rows = rows.filter((r) => r.id === eq("id"));
      if (eq("owner_id")) rows = rows.filter((r) => r.owner_id === eq("owner_id"));
      return answer(rows.map((v) => ({ ...v, hashtags: parseJson(v.hashtags, []), renditions: parseJson(v.renditions, []) })));
    }

    if (table === "encode_jobs") {
      let rows = db.prepare("SELECT * FROM encode_jobs").all();
      if (eq("video_id")) rows = rows.filter((r) => r.video_id === eq("video_id"));
      return answer(rows);
    }

    return answer([]);
  }

  return false;
}

// 6. High-Speed Pooled Reverse Proxy & Dual-Port Listener ------------------------------

let publicUrl = process.env.PUBLIC_URL?.trim() || process.env.RENDER_EXTERNAL_URL?.trim() || `http://localhost:${GATEWAY_PORT}`;
const proxyAgent = new HttpAgent({ keepAlive: true, keepAliveMsecs: 30_000, maxSockets: 128 });
const nextStaticDir = join(root, ".next", "static");
const publicStaticDir = join(root, "public");

async function handleGatewayRequest(req, res) {
  try {
    const rawPath = (req.url ?? "/").split("?")[0];

    if ((req.method === "GET" || req.method === "HEAD") && rawPath.startsWith("/_next/static/")) {
      const rel = normalize(decodeURIComponent(rawPath.slice("/_next/static/".length))).replace(/^([/\\])+/, "");
      const target = join(nextStaticDir, rel);
      if (target.startsWith(nextStaticDir) && existsSync(target)) {
        return serveFileWithRange(req, res, target, "public, max-age=31536000, immutable");
      }
    }
    if (
      (req.method === "GET" || req.method === "HEAD") &&
      (rawPath === "/lahmacun.png" || rawPath === "/astronaut-empty.png" || rawPath === "/favicon.ico")
    ) {
      const target = join(publicStaticDir, rawPath.slice(1));
      if (existsSync(target)) {
        return serveFileWithRange(req, res, target, "public, max-age=86400");
      }
    }
    if ((req.method === "GET" || req.method === "HEAD") && rawPath === "/api/health") {
      return sendJson(res, 200, { ok: true });
    }

    const url = new URL(req.url ?? "/", publicUrl);
    const handled = await handleApi(req, res, url);
    if (handled || res.headersSent || res.writableEnded) return;

    const proxyReq = httpRequest(
      {
        hostname: "127.0.0.1",
        port: NEXT_PORT,
        path: req.url,
        method: req.method,
        agent: proxyAgent,
        headers: {
          ...req.headers,
          host: req.headers.host || `localhost:${GATEWAY_PORT}`,
        },
      },
      (proxyRes) => {
        if (!res.headersSent && !res.writableEnded) {
          res.writeHead(proxyRes.statusCode ?? 502, proxyRes.headers);
          proxyRes.pipe(res);
        } else {
          proxyRes.resume();
        }
      },
    );
    proxyReq.on("error", () => {
      if (!res.headersSent && !res.writableEnded) {
        res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
        res.end("LahmacunTok sunucusu hazırlanıyor, 1 saniye sonra yenileyin...");
      }
    });
    req.pipe(proxyReq);
  } catch (err) {
    if (!res.headersSent && !res.writableEnded) {
      sendJson(res, 500, { error: "internal_error", message: String(err?.message ?? err) });
    }
  }
}

const gateway = createServer(handleGatewayRequest);
const LISTEN_HOST = process.env.LISTEN_HOST || "0.0.0.0";
await new Promise((r) => gateway.listen(GATEWAY_PORT, LISTEN_HOST, r));
console.log(`LahmacunTok Gateway & SQLite Backend listening on http://${LISTEN_HOST}:${GATEWAY_PORT}`);

let loopback3500 = null;
if (GATEWAY_PORT !== 3500) {
  loopback3500 = createServer(handleGatewayRequest);
  loopback3500.on("error", () => {});
  await new Promise((r) => loopback3500.listen(3500, "127.0.0.1", r));
}

let tunnelProc = null;
if (USE_TUNNEL) {
  const cfBin = findExecutable("cloudflared", [
    "C:\\Program Files (x86)\\cloudflared\\cloudflared.exe",
    "C:\\Program Files\\cloudflared\\cloudflared.exe",
    join(
      process.env.LOCALAPPDATA ?? "",
      "Microsoft\\WinGet\\Packages\\Cloudflare.cloudflared_Microsoft.Winget.Source_8wekyb3d8bbwe\\cloudflared.exe",
    ),
  ]);
  if (cfBin) {
    tunnelProc = spawn(cfBin, ["tunnel", "--url", `http://127.0.0.1:${GATEWAY_PORT}`, "--no-autoupdate"], {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const foundUrl = await new Promise((resolveUrl) => {
      const timeout = setTimeout(() => resolveUrl(null), 20_000);
      const onChunk = (buf) => {
        const m = buf.toString("utf8").match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
        if (m) {
          clearTimeout(timeout);
          resolveUrl(m[0]);
        }
      };
      tunnelProc.stdout.on("data", onChunk);
      tunnelProc.stderr.on("data", onChunk);
      tunnelProc.on("exit", () => { clearTimeout(timeout); resolveUrl(null); });
    });
    if (foundUrl) {
      publicUrl = foundUrl;
      writeFileSync(join(root, "LIVE_URL.txt"), publicUrl + "\n");
      console.log(`PUBLIC ONLINE URL: ${publicUrl}`);
    }
  }
}

const standaloneDir = join(root, ".next", "standalone");
const standaloneServer = join(standaloneDir, "server.js");
if (existsSync(standaloneServer)) {
  if (existsSync(join(root, "public"))) {
    cpSync(join(root, "public"), join(standaloneDir, "public"), { recursive: true, force: true });
  }
  cpSync(join(root, ".next", "static"), join(standaloneDir, ".next", "static"), { recursive: true, force: true });
}

const nextCli = join(root, "node_modules", "next", "dist", "bin", "next");
const localGatewayUrl = `http://127.0.0.1:${GATEWAY_PORT}`;
const nextEnv = {
  ...process.env,
  NODE_ENV: "production",
  HOSTNAME: "127.0.0.1",
  PORT: String(NEXT_PORT),
  DATA_DIR: dataDir,
  NEXT_PUBLIC_SUPABASE_URL: localGatewayUrl,
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_lahmacuntok_builtin",
  MEDIA_PUBLIC_URL: "",
  SITE_URL: publicUrl,
  NO_PROXY: "127.0.0.1,localhost",
  no_proxy: "127.0.0.1,localhost",
};

console.log(`Starting Next.js production server on port ${NEXT_PORT}...`);
const nextProc = existsSync(standaloneServer)
  ? spawn(process.execPath, [standaloneServer], { cwd: standaloneDir, env: nextEnv, stdio: "inherit" })
  : spawn(process.execPath, [nextCli, "start", "-H", "127.0.0.1", "-p", String(NEXT_PORT)], { cwd: root, env: nextEnv, stdio: "inherit" });

const shutdown = () => {
  try { nextProc.kill(); } catch {}
  try { tunnelProc?.kill(); } catch {}
  try { loopback3500?.close(); } catch {}
  gateway.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
