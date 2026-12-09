import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { Uploader } from "@/components/upload/Uploader";
import { uploadWhoText } from "@/lib/site/settings-core";
import { uploadPageState } from "@/lib/upload/server";

export const metadata = { title: "Video Yükle | LahmacunTok" };

async function UploadGate() {
  const state = await uploadPageState();
  if (state.kind === "no-db") {
    return <Uploader settings={state.settings} recordOn={false} blocked="Sunucu bağlı değil. Bu ekran yükleme formunun önizlemesidir." />;
  }
  if (state.kind === "off") {
    notFound();
  }
  if (state.kind === "signed-out") redirect("/login?next=/upload");
  if (state.kind === "not-onboarded") redirect("/welcome?next=/upload");
  const { settings, user } = state;
  const shutOut =
    (settings.uploadWho === "verified" && !user.verified) || settings.uploadWho === "invite"
      ? `Video yükleme şu an sınırlandırılmış: ${uploadWhoText(settings.uploadWho).toLowerCase()}.`
      : null;
  return (
    <>
      {shutOut && settings.uploadWho === "verified" && (
        <p role="status" className="mb-4 rounded-xl border border-divider bg-hover px-4 py-3 text-[14px] text-text">
          {shutOut} Formu inceleyebilir, onay için yöneticiden destek isteyebilirsiniz.
        </p>
      )}
      <Uploader
        settings={settings}
        recordOn={state.recordOn}
        blocked={state.configured ? null : "Depolama henüz yapılandırılmadı."}
      />
    </>
  );
}

export default function UploadPage() {
  return (
    <div className="mx-auto max-w-[900px] px-4 py-6 sm:px-6">
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-[24px] font-medium leading-8 text-text">Video Yükle</h1>
        <Link href="/" className="text-[14px] text-text-2 hover:underline">
          Akışa dön
        </Link>
      </div>
      <Suspense fallback={<div className="mx-auto h-64 max-w-[560px] rounded-2xl bg-skeleton" aria-hidden />}>
        <UploadGate />
      </Suspense>
    </div>
  );
}
