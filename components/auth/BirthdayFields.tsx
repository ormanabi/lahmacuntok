"use client";

import { SelectField, TextField } from "./fields";

const months = [
  "Ocak", "Şubat", "Mart", "Nisan", "Mayıs", "Haziran",
  "Temmuz", "Ağustos", "Eylül", "Ekim", "Kasım", "Aralık",
];

export type Birthday = { month: string; day: string; year: string };

export const emptyBirthday: Birthday = { month: "", day: "", year: "" };

/** "YYYY-MM-DD", or "" while a part is missing. */
export function birthdayValue(b: Birthday): string {
  if (!b.month || !b.day || !b.year) return "";
  return `${b.year.padStart(4, "0")}-${b.month.padStart(2, "0")}-${b.day.padStart(2, "0")}`;
}

export function BirthdayFields({
  value,
  onChange,
  disabled,
}: {
  value: Birthday;
  onChange: (b: Birthday) => void;
  disabled?: boolean;
}) {
  return (
    <fieldset>
      <legend className="sr-only">Doğum tarihi</legend>
      <div className="grid grid-cols-[1.4fr_1fr_1fr] gap-3">
        <SelectField
          label="Ay"
          value={value.month}
          disabled={disabled}
          required
          onChange={(e) => onChange({ ...value, month: e.target.value })}
        >
          <option value="" disabled>
            Ay
          </option>
          {months.map((m, i) => (
            <option key={m} value={String(i + 1)}>
              {m}
            </option>
          ))}
        </SelectField>
        <TextField
          label="Gün"
          inputMode="numeric"
          maxLength={2}
          value={value.day}
          disabled={disabled}
          required
          onChange={(e) => onChange({ ...value, day: e.target.value.replace(/\D/g, "") })}
        />
        <TextField
          label="Yıl"
          inputMode="numeric"
          maxLength={4}
          value={value.year}
          disabled={disabled}
          required
          onChange={(e) => onChange({ ...value, year: e.target.value.replace(/\D/g, "") })}
        />
      </div>
    </fieldset>
  );
}
