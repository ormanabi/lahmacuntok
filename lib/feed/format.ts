// Small text helpers for counts and times. No imports, so the tests load it directly.

/** 0, 999, 1.2K, 15K, 3.4M: at most four characters. */
export function compactCount(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n < 1000) return String(Math.floor(n));
  const units: [number, string][] = [
    [1e9, "B"],
    [1e6, "M"],
    [1e3, "K"],
  ];
  for (const [size, letter] of units) {
    if (n >= size) {
      const v = n / size;
      const text = v < 10 ? (Math.floor(v * 10) / 10).toFixed(1).replace(/\.0$/, "") : String(Math.floor(v));
      return text + letter;
    }
  }
  return String(Math.floor(n));
}

/** "az önce", "5dk", "3sa", "2g", "1hf", then a Turkish date. */
export function timeAgo(iso: string | null | undefined, now: number = Date.now()): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const s = Math.max(0, Math.floor((now - t) / 1000));
  if (s < 60) return "az önce";
  if (s < 3600) return `${Math.floor(s / 60)}dk`;
  if (s < 86400) return `${Math.floor(s / 3600)}sa`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)}g`;
  if (s < 35 * 86400) return `${Math.floor(s / (7 * 86400))}hf`;
  return new Date(t).toLocaleDateString("tr-TR", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

/** 75.4 -> "1:15". */
export function clipLength(seconds: number | null | undefined): string {
  if (!seconds || !Number.isFinite(seconds) || seconds < 0) return "0:00";
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Friendly Turkish text for the error codes the social functions raise. */
export function socialErrorText(code: string | null | undefined): string {
  switch (code) {
    case "not_signed_in":
      return "Önce giriş yapmalısın.";
    case "banned":
      return "Bu hesap yasaklandı.";
    case "not_onboarded":
      return "Önce hesap kurulumunu tamamla.";
    case "comments_off":
    case "comments_paused":
      return "Yorumlar şu an kapalı.";
    case "message_invalid":
    case "message_empty":
      return "1 ile 1000 karakter arası bir mesaj yazın.";
    case "likes_off":
    case "follows_off":
    case "messages_off":
    case "replies_off":
    case "saves_off":
    case "reports_off":
      return "Bu özellik şu an kapalı.";
    case "comment_invalid":
    case "comment_empty":
    case "comment_too_long":
      return "1 ile 500 karakter arası bir yorum yazın.";
    case "slow_down":
      return "Çok hızlı işlem yaptın. Biraz bekleyip tekrar dene.";
    case "not_found":
      return "Bu video artık mevcut değil.";
    case "self":
    case "cannot_follow_self":
      return "Kendini takip edemezsin.";
    case "no_db":
      return "Veritabanı bağlı değil";
    default:
      return "Bir sorun oluştu. Tekrar deneyin.";
  }
}

/** The code inside a Supabase RPC error. */
export function rpcCode(error: { message?: string } | null | undefined): string | null {
  if (!error) return null;
  const m = error.message ?? "";
  return /^[a-z_]{3,40}$/.test(m) ? m : "error";
}
