"use client";

import { useCallback, useEffect, useState } from "react";
import { Avatar } from "@/components/Avatar";
import { readCreators, type Creator } from "@/lib/discover/types";
import { socialErrorText } from "@/lib/feed/format";
import { readThreads } from "@/lib/social/messages";
import { useFlag, useSession } from "@/lib/store/session";
import { LinkIcon, ShareIcon } from "@/components/icons";
import type { Clip } from "@/lib/feed/types";
import { callRpc } from "@/lib/social/client";
import { useFeed } from "@/lib/store/feed";
import { useUi } from "@/lib/store/ui";
import { Sheet } from "./Sheet";

/** Share a clip: copy its link, send via DM, or hand it to native share. */
export function ShareSheet({ clip, signedIn }: { clip: Clip; signedIn: boolean }) {
  const openSheet = useFeed((s) => s.openSheet);
  const patch = useFeed((s) => s.patch);
  const showToast = useUi((s) => s.showToast);
  const close = useCallback(() => openSheet(null), [openSheet]);
  const [url] = useState(() => `${window.location.origin}/v/${clip.id}`);
  const [canShare] = useState(() => typeof navigator.share === "function");

  const messagesOn = useFlag("messages") && signedIn;
  const me = useSession((s) => s.user?.username ?? null);
  const [people, setPeople] = useState<Creator[]>([]);
  const [sent, setSent] = useState<Record<string, true>>({});
  useEffect(() => {
    if (!messagesOn || !me) return;
    let cancelled = false;
    void Promise.all([
      callRpc("dm_threads", { p_limit: 8 }),
      callRpc<{ people?: unknown } | null>("follow_list", { p_username: me, p_kind: "following", p_limit: 12 }),
    ]).then(([threads, following]) => {
      if (cancelled) return;
      const all = [
        ...(threads.ok ? readThreads(threads.data).map((t) => t.with) : []),
        ...(following.ok ? readCreators(following.data?.people) : []),
      ];
      setPeople(all.filter((p, i) => all.findIndex((x) => x.id === p.id) === i).slice(0, 12));
    });
    return () => {
      cancelled = true;
    };
  }, [messagesOn, me]);

  async function sendTo(person: Creator) {
    setSent((s) => ({ ...s, [person.id]: true }));
    const res = await callRpc("send_message", { p_to: person.id, p_body: "", p_video: clip.id });
    if (res.ok) {
      showToast(`@${person.username} hesabına gönderildi`);
      counted();
    } else {
      setSent((have) => {
        const next = { ...have };
        delete next[person.id];
        return next;
      });
      showToast(socialErrorText(res.code));
    }
  }

  const counted = () => {
    if (!signedIn) return;
    void callRpc<number | null>("record_share", { p_video: clip.id }).then((res) => {
      if (res.ok && typeof res.data === "number") patch(clip.id, { shareCount: res.data });
    });
  };

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      showToast("Bağlantı kopyalandı");
      counted();
      close();
    } catch {
      showToast("Bağlantıyı kutudan kopyalayabilirsin.");
    }
  }

  async function native() {
    try {
      await navigator.share({ title: `@${clip.author.username} | LahmacunTok`, text: clip.caption, url });
      counted();
      close();
    } catch {
      // Closed by user.
    }
  }

  return (
    <Sheet title="Paylaş" onClose={close}>
      <div className="space-y-3 p-4 pb-[max(16px,env(safe-area-inset-bottom))]">
        {people.length > 0 && (
          <div data-send-to>
            <p className="mb-2 text-[13px] text-text-2">Şuna gönder</p>
            <ul className="-mx-4 flex gap-3 overflow-x-auto px-4 pb-1">
              {people.map((p) => (
                <li key={p.id} className="shrink-0">
                  <button
                    type="button"
                    disabled={sent[p.id]}
                    onClick={() => void sendTo(p)}
                    className="flex w-16 flex-col items-center gap-1 text-[12px] text-text disabled:opacity-60"
                  >
                    <Avatar name={p.displayName} url={p.avatarUrl} size={48} />
                    <span className="w-full truncate">{sent[p.id] ? "Gönderildi" : p.username}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        <input aria-label="Video bağlantısı" readOnly value={url} onFocus={(e) => e.currentTarget.select()} className="field text-[14px]" data-share-url />
        <div className="flex gap-2">
          <button type="button" onClick={() => void copy()} className="btn-primary flex-1" data-share-copy>
            <LinkIcon className="h-5 w-5" />
            Bağlantıyı kopyala
          </button>
          {canShare && (
            <button type="button" onClick={() => void native()} className="btn-ghost flex-1">
              <ShareIcon className="h-5 w-5" />
              Daha fazla
            </button>
          )}
        </div>
      </div>
    </Sheet>
  );
}
