// The reasons a clip or comment can be reported for.
// No imports, so the tests load it directly.

export const REPORT_REASONS = [
  { key: "spam", label: "Spam veya yanıltıcı içerik" },
  { key: "nudity", label: "Çıplaklık veya cinsel içerik" },
  { key: "violence", label: "Şiddet veya rahatsız edici görüntü" },
  { key: "harassment", label: "Taciz veya zorbalık" },
  { key: "hate", label: "Nefret söylemi" },
  { key: "dangerous", label: "Tehlikeli eylemler veya kendine zarar verme" },
  { key: "minor_safety", label: "Çocuk güvenliği riski" },
  { key: "copyright", label: "Telif hakkı ihlali" },
  { key: "other", label: "Diğer" },
] as const;

export type ReportReason = (typeof REPORT_REASONS)[number]["key"];

export const REPORT_NOTE_MAX = 500;

export function reasonLabel(key: string): string {
  return REPORT_REASONS.find((r) => r.key === key)?.label ?? key;
}

export function isReportReason(value: unknown): value is ReportReason {
  return REPORT_REASONS.some((r) => r.key === value);
}
