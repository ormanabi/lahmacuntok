"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { accountErrorText } from "@/lib/accounts/validation";
import { createClient } from "@/lib/supabase/client";

/** Delete account, with a confirmation step: type your username. */
export function DeleteAccount({
  username,
  disabled,
}: {
  username: string;
  disabled?: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function remove() {
    const supabase = createClient();
    if (!supabase) return setError("Veritabanı bağlı değil");
    setBusy(true);
    setError(null);
    const { error } = await supabase.rpc("delete_account");
    if (error) {
      setBusy(false);
      return setError(accountErrorText(error.message));
    }
    await supabase.auth.signOut();
    router.push("/");
    router.refresh();
  }

  if (!open) {
    return (
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen(true)}
        className="btn-ghost !text-error disabled:opacity-50"
      >
        Hesabı sil
      </button>
    );
  }

  return (
    <div role="alertdialog" aria-labelledby="delete-title" className="max-w-[440px] rounded-xl border border-divider p-4">
      <p id="delete-title" className="text-[14px] font-medium text-text">
        Bu işlem geri alınamaz.
      </p>
      <p className="mt-1 text-[14px] text-text-2">
        Onaylamak için <strong className="text-text">{username}</strong> yazın.
      </p>
      <input
        aria-label="Onaylamak için kullanıcı adınızı yazın"
        className="field mt-3"
        value={typed}
        autoCapitalize="none"
        onChange={(e) => setTyped(e.target.value)}
      />
      {error && <p role="alert" className="mt-2 text-[13px] text-error">{error}</p>}
      <div className="mt-4 flex justify-end gap-2">
        <button type="button" onClick={() => setOpen(false)} className="btn-ghost">
          İptal
        </button>
        <button
          type="button"
          disabled={busy || typed.trim().toLowerCase() !== username}
          onClick={remove}
          className="btn-danger"
        >
          {busy ? "Siliniyor" : "Hesabı kalıcı sil"}
        </button>
      </div>
    </div>
  );
}
