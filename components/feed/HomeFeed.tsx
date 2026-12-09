import { notFound } from "next/navigation";
import { Feed } from "@/components/feed/Feed";
import { FeedNotice } from "@/components/feed/FeedNotice";
import { getCurrentUser } from "@/lib/auth";
import { feedState, type FeedSource } from "@/lib/feed/server";
import { FeedTabs } from "./FeedTabs";
import { flagOn } from "@/lib/flags";

/**
 * A feed, or the notice that says why there is none. `first` puts one clip at
 * the top (/v/<id>); `source` picks For You or Following.
 */
export async function HomeFeed({ first, source = "feed_page" }: { first?: string; source?: FeedSource }) {
  const state = await feedState(first, source);
  if (state.kind === "no-db") {
    return (
      <FeedNotice state="no-db" title="Sunucu bağlı değil">
        LahmacunTok videolarını görmek için çevrimiçi sunucuyu <code>npm run online</code> komutuyla başlatın.
      </FeedNotice>
    );
  }
  if (state.kind === "off") {
    if (first || source === "following_page") notFound();
    return <FeedNotice state="off" />;
  }
  if (state.kind === "not-set-up") {
    return (
      <FeedNotice state="not-set-up" title="Neredeyse hazır.">
        Veritabanı bağlı ancak akış tabloları henüz hazır değil. Sayfayı yenileyin.
      </FeedNotice>
    );
  }
  const tabs = state.followingOn ? <FeedTabs current={source === "following_page" ? "following" : "foryou"} /> : null;
  if (source === "following_page") {
    if (!state.followingOn) notFound();
    if (!state.signedIn) {
      return (
        <>
          {tabs}
          <FeedNotice state="following-signed-out" title="Takip Edilenler akışı" action={{ href: "/login?next=/following", label: "Giriş yap" }}>
            Takip ettiğin üreticilerin videolarını görmek için giriş yap.
          </FeedNotice>
        </>
      );
    }
    if (state.clips.length === 0) {
      return (
        <>
          {tabs}
          <FeedNotice state="following-empty" title="Henüz burada video yok." action={{ href: "/", label: "Senin İçin akışına göz at" }}>
            Üreticileri takip ettiğinde yeni videoları burada görünür.
          </FeedNotice>
        </>
      );
    }
  }
  if (state.clips.length === 0) {
    const user = await getCurrentUser();
    const canUpload = await flagOn("upload", user?.id ?? null);
    return (
      <FeedNotice
        state="empty"
        title="Henüz video bulunamadı."
        action={canUpload ? { href: user ? "/upload" : "/login?next=/upload", label: "İlk videoyu sen yükle" } : undefined}
      >
        Paylaşılan gerçek videolar burada görünür. Sıradaki video için yukarı kaydır.
      </FeedNotice>
    );
  }
  return (
    <>
      {tabs}
      <Feed initial={state.clips} mediaBase={state.mediaBase} signedIn={state.signedIn} source={source} />
    </>
  );
}
