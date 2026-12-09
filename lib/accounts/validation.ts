// Account rules shared by the forms and the tests (`node --test tests/`).
// No imports on purpose, so Node can load this file directly.

export const USERNAME_MIN = 3;
export const USERNAME_MAX = 24;
export const USERNAME_PATTERN = /^[a-z0-9_]{3,24}$/;
export const MIN_AGE = 13;
export const DISPLAY_NAME_MAX = 50;
export const BIO_MAX = 300;
export const PASSWORD_MIN = 8;

export const RESERVED_USERNAMES = new Set([
  "admin", "administrator", "api", "auth", "discover", "feed", "following", "foryou",
  "help", "inbox", "login", "logout", "me", "moderator", "null", "root", "search",
  "settings", "signup", "sounds", "staff", "support", "system", "tag", "undefined",
  "upload", "welcome", "yapin", "yaptok", "lahmacuntok",
]);

/** Usernames are stored lower case. Trims spaces and a leading "@". */
export function normalizeUsername(input: string): string {
  return input.trim().replace(/^@/, "").toLowerCase();
}

/** Returns a short reason, or null when the username is fine. Expects a normalized name. */
export function usernameProblem(name: string): string | null {
  if (name.length < USERNAME_MIN) return `En az ${USERNAME_MIN} karakter kullanın.`;
  if (name.length > USERNAME_MAX) return `En fazla ${USERNAME_MAX} karakter kullanın.`;
  if (!USERNAME_PATTERN.test(name)) return "Yalnızca harf, rakam ve alt çizgi kullanın.";
  if (RESERVED_USERNAMES.has(name)) return "Bu kullanıcı adı ayrılmıştır.";
  return null;
}

export type CalendarDate = { year: number; month: number; day: number };

/** Parses "YYYY-MM-DD" into a real calendar date, or null. */
export function parseDate(value: string): CalendarDate | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) {
    return null;
  }
  return { year, month, day };
}

export function formatDate({ year, month, day }: CalendarDate): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Today in the person's own calendar (local time). */
export function today(now: Date = new Date()): CalendarDate {
  return { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() };
}

/** Age in whole years on the given day. Someone born on 29 Feb turns a year older on 1 Mar. */
export function ageOn(birth: CalendarDate, on: CalendarDate): number {
  let age = on.year - birth.year;
  if (on.month < birth.month || (on.month === birth.month && on.day < birth.day)) age--;
  return age;
}

export type BirthdateProblem = "birthdate_required" | "invalid_birthdate" | "too_young";

/** Checks a "YYYY-MM-DD" birthdate against the 13+ rule. Null means fine. */
export function birthdateProblem(value: string, on: CalendarDate = today()): BirthdateProblem | null {
  if (!value.trim()) return "birthdate_required";
  const birth = parseDate(value);
  if (!birth) return "invalid_birthdate";
  if (birth.year < 1900 || formatDate(birth) > formatDate(on)) return "invalid_birthdate";
  if (ageOn(birth, on) < MIN_AGE) return "too_young";
  return null;
}

export const AVATAR_TYPES = ["image/png", "image/jpeg", "image/webp"];
export const AVATAR_MAX_BYTES = 2 * 1024 * 1024;
export const AVATAR_SIZE_PX = 256;

/** Checks a picked file before it is uploaded. Null means fine. */
export function avatarFileProblem(file: { type: string; size: number }): string | null {
  if (!AVATAR_TYPES.includes(file.type)) return "PNG, JPG veya WebP görsel seçin.";
  if (file.size > AVATAR_MAX_BYTES) return "Görsel boyutu 2 MB veya daha küçük olmalıdır.";
  return null;
}

/** Friendly Turkish text for the error codes raised by the database functions and auth. */
export function accountErrorText(code: string): string {
  const known: Record<string, string> = {
    not_signed_in: "Oturumunuz sona erdi. Tekrar giriş yapın.",
    invalid_username: "Bu kullanıcı adı kullanılamaz. 3 ile 24 karakter arası harf, rakam veya alt çizgi kullanın.",
    username_taken: "Bu kullanıcı adı alınmış. Başka bir ad deneyin.",
    birthdate_required: "Doğum tarihinizi girin.",
    invalid_birthdate: "Geçerli bir doğum tarihi girin.",
    too_young: `LahmacunTok kullanmak için ${MIN_AGE} yaş veya üzeri olmalısınız.`,
    already_complete: "Hesabınız zaten hazır.",
    banned: "Bu hesap yasaklandı.",
    locked: "Kurucu hesap silinemez.",
  };
  for (const key of Object.keys(known)) {
    if (code.includes(key)) return known[key];
  }
  if (/invalid login credentials/i.test(code)) return "E-posta/kullanıcı adı veya şifre hatalı.";
  if (/email not confirmed/i.test(code)) return "Önce e-posta adresinizi doğrulayın.";
  if (/user already registered/i.test(code)) return "Bu e-posta ile zaten bir hesap var. Giriş yapın.";
  if (/database error saving new user/i.test(code)) return "Hesap oluşturulamadı. Bilgilerinizi kontrol edip tekrar deneyin.";
  return code || "Bir sorun oluştu. Tekrar deneyin.";
}
