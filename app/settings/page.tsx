import { redirect } from "next/navigation";
import { Suspense } from "react";
import { DbNotConnected, FeatureOff, FormSkeleton } from "@/components/auth/AuthCard";
import { SettingsForm, type SettingsProfile } from "@/components/settings/SettingsForm";
import { accountsState } from "@/lib/accounts/server";

export const metadata = { title: "Ayarlar | LahmacunTok" };

const preview: SettingsProfile = {
  id: "preview",
  email: null,
  username: "kullanici_adin",
  displayName: "Adın",
  avatarUrl: null,
  bio: "",
};

async function SettingsGate() {
  const state = await accountsState();
  if (state.kind === "off") return <FeatureOff />;
  if (state.kind === "no-db") {
    return (
      <>
        <DbNotConnected />
        <SettingsForm profile={preview} disabled />
      </>
    );
  }
  const user = state.user;
  if (!user) redirect("/login?next=/settings");
  return (
    <>
      {user.email && (
        <p className="text-[14px] text-text-2">
          Giriş yapılan hesap: <span className="text-text">{user.email}</span>
        </p>
      )}
      <SettingsForm
        profile={{
          id: user.id,
          email: user.email,
          username: user.username,
          displayName: user.displayName,
          avatarUrl: user.avatarUrl,
          bio: user.bio,
        }}
      />
    </>
  );
}

export default function SettingsPage() {
  return (
    <div className="mx-auto max-w-[900px] px-4 py-6 sm:px-6">
      <div className="card px-4 py-6 sm:px-8">
        <h1 className="text-[24px] font-medium leading-8 text-text">Ayarlar</h1>
        <p className="mb-4 mt-1 text-[14px] text-text-2">LahmacunTok&apos;ta nasıl göründüğünü düzenle.</p>
        <Suspense fallback={<FormSkeleton />}>
          <SettingsGate />
        </Suspense>
      </div>
    </div>
  );
}
