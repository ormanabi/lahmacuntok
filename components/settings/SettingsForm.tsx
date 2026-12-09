"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  AVATAR_TYPES,
  BIO_MAX,
  DISPLAY_NAME_MAX,
  accountErrorText,
  avatarFileProblem,
  normalizeUsername,
} from "@/lib/accounts/validation";
import { useUi } from "@/lib/store/ui";
import { createClient } from "@/lib/supabase/client";
import { Avatar } from "../Avatar";
import { FormError, TextField } from "../auth/fields";
import { useUsernameCheck, usernameNote } from "../auth/useUsernameCheck";
import { DeleteAccount } from "./DeleteAccount";

export type SettingsProfile = {
  id: string;
  email: string | null;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  bio: string;
};

function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <section className="border-b border-divider py-6 last:border-0 md:grid md:grid-cols-[220px_1fr] md:gap-8">
      <div className="mb-4 md:mb-0">
        <h2 className="text-[16px] font-medium leading-[22px] text-text">{title}</h2>
        {description && <p className="mt-1 text-[13px] leading-[18px] text-text-2">{description}</p>}
      </div>
      <div className="min-w-0">{children}</div>
    </section>
  );
}

/** The settings form, with live profile picture upload. */
export function SettingsForm({ profile, disabled }: { profile: SettingsProfile; disabled?: boolean }) {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);
  const [displayName, setDisplayName] = useState(profile.displayName);
  const [username, setUsername] = useState(profile.username);
  const [bio, setBio] = useState(profile.bio);
  const [avatarUrl, setAvatarUrl] = useState<string | null>(profile.avatarUrl);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const status = useUsernameCheck(username, profile.username);
  const note = usernameNote(status);
  const isFounder = profile.username.toLowerCase() === "gekdake";

  const dirty =
    displayName !== profile.displayName ||
    normalizeUsername(username) !== profile.username ||
    bio !== profile.bio;

  async function onPickAvatar(file: File) {
    setError(null);
    const problem = avatarFileProblem(file);
    if (problem) return setError(problem);
    const supabase = createClient();
    if (!supabase) return setError("Veritabanı bağlı değil");
    setUploadingAvatar(true);
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      if (!token) {
        setUploadingAvatar(false);
        return setError("Oturumunuz sona erdi. Lütfen tekrar giriş yapın.");
      }
      const ext = file.type === "image/png" ? "png" : file.type === "image/webp" ? "webp" : "jpg";
      const path = `${profile.id}/avatar-${Date.now()}.${ext}`;
      const uploadRes = await fetch(`/storage/v1/object/avatars/${path}`, {
        method: "PUT",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": file.type,
        },
        body: file,
      });
      if (!uploadRes.ok) {
        setUploadingAvatar(false);
        return setError("Profil fotoğrafı yüklenemedi. Tekrar deneyin.");
      }
      const publicUrl = `/storage/v1/object/public/avatars/${path}`;
      const { error: dbErr } = await supabase.from("profiles").update({ avatar_url: publicUrl }).eq("id", profile.id);
      setUploadingAvatar(false);
      if (dbErr) return setError(accountErrorText(dbErr.message));
      setAvatarUrl(publicUrl);
      useUi.getState().showToast("Profil fotoğrafı güncellendi");
      router.refresh();
    } catch {
      setUploadingAvatar(false);
      setError("Profil fotoğrafı yüklenirken bir hata oluştu.");
    }
  }

  async function removeAvatar() {
    const supabase = createClient();
    if (!supabase) return;
    setUploadingAvatar(true);
    await supabase.from("profiles").update({ avatar_url: null }).eq("id", profile.id);
    setUploadingAvatar(false);
    setAvatarUrl(null);
    useUi.getState().showToast("Profil fotoğrafı kaldırıldı");
    router.refresh();
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSaved(false);
    if (status.state === "invalid" || status.state === "taken") return setError(note.error!);
    if (displayName.trim().length > DISPLAY_NAME_MAX) return setError(`Adınız en fazla ${DISPLAY_NAME_MAX} karakter olabilir.`);
    if (bio.length > BIO_MAX) return setError(`Biyografi en fazla ${BIO_MAX} karakter olabilir.`);
    const supabase = createClient();
    if (!supabase) return setError("Veritabanı bağlı değil");

    setBusy(true);
    const { error } = await supabase
      .from("profiles")
      .update({
        display_name: displayName.trim(),
        username: normalizeUsername(username),
        bio: bio.trim(),
      })
      .eq("id", profile.id);
    setBusy(false);
    if (error) {
      return setError(error.code === "23505" ? accountErrorText("username_taken") : accountErrorText(error.message));
    }
    setSaved(true);
    useUi.getState().showToast("Profil kaydedildi");
    router.refresh();
  }

  return (
    <div>
      <Section title="Profil fotoğrafı" description="PNG, JPG veya WebP (en fazla 2 MB).">
        <div className="flex flex-wrap items-center gap-4">
          <Avatar name={displayName || profile.username} url={avatarUrl} size={96} />
          <input
            ref={fileRef}
            type="file"
            accept={AVATAR_TYPES.join(",")}
            className="hidden"
            disabled={disabled || uploadingAvatar}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void onPickAvatar(f);
              e.target.value = "";
            }}
          />
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={disabled || uploadingAvatar}
              onClick={() => fileRef.current?.click()}
              className="btn-primary btn-sm"
            >
              {uploadingAvatar ? "Yükleniyor..." : "Fotoğraf yükle"}
            </button>
            {avatarUrl && (
              <button
                type="button"
                disabled={disabled || uploadingAvatar}
                onClick={() => void removeAvatar()}
                className="btn-ghost btn-sm"
              >
                Kaldır
              </button>
            )}
          </div>
        </div>
      </Section>

      <form onSubmit={save}>
        <Section title="Ad ve kullanıcı adı" description="Adınız ve kullanıcı adınız herkese açıktır.">
          <div className="max-w-[440px] space-y-5">
            <TextField
              label="Görünen ad"
              value={displayName}
              maxLength={DISPLAY_NAME_MAX}
              disabled={disabled}
              onChange={(e) => setDisplayName(e.target.value)}
            />
            <TextField
              label="Kullanıcı adı"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={25}
              value={username}
              disabled={disabled || isFounder}
              onChange={(e) => setUsername(e.target.value)}
              hint={isFounder ? "Kurucu kullanıcı adı korumalıdır" : normalizeUsername(username) === profile.username ? "Mevcut kullanıcı adınız" : note.hint}
              error={note.error}
            />
          </div>
        </Section>

        <Section title="Hakkında" description="İzleyicilere kendinden bahset.">
          <div className="max-w-[560px]">
            <textarea
              aria-label="Biyografi"
              placeholder="Kendinden kısaca bahset..."
              className="field min-h-[120px] text-[14px]"
              maxLength={BIO_MAX}
              value={bio}
              disabled={disabled}
              onChange={(e) => setBio(e.target.value)}
            />
            <p className="mt-1 text-right text-[12px] text-text-2">
              {bio.length}/{BIO_MAX}
            </p>
          </div>
        </Section>

        <div className="flex items-center justify-end gap-4 py-4">
          {saved && !dirty && <span className="text-[14px] text-text-2">Kaydedildi</span>}
          <FormError message={error} />
          <button type="submit" disabled={disabled || busy || !dirty} className="btn-primary">
            {busy ? "Kaydediliyor" : "Kaydet"}
          </button>
        </div>
      </form>

      {!isFounder && (
        <Section title="Hesabı sil" description="Profilini, videolarını ve giriş bilgilerini kalıcı olarak siler.">
          <DeleteAccount username={profile.username} disabled={disabled} />
        </Section>
      )}
    </div>
  );
}
