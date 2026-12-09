import Link from "next/link";
import type { ReactNode } from "react";

/**
 * What the feed's place shows when there is nothing to play: the database is
 * not connected, the feed is off, or nobody has posted yet. Uses the astronaut
 * illustration when no videos exist, with zero fake skeleton placeholders.
 */
export function FeedNotice({
  state,
  title,
  children,
  action,
}: {
  state: string;
  title?: string;
  children?: ReactNode;
  action?: { href: string; label: string };
}) {
  const showAstronaut = state === "empty" || state === "following-empty";
  return (
    <div className="feed-stage flex items-center justify-center !bg-page px-6" data-feed-empty={state}>
      <div className="max-w-[360px] text-center">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={showAstronaut ? "/astronaut-empty.png" : "/lahmacun.png"}
          alt=""
          className={showAstronaut ? "mx-auto h-36 w-36 rounded-2xl object-contain" : "mx-auto h-16 w-16 rounded-full object-contain opacity-90"}
        />
        {title && <h1 className="mt-5 text-[20px] font-medium leading-7 text-text">{title}</h1>}
        {children && <div className="mt-2 text-[14px] leading-5 text-text-2">{children}</div>}
        {action && (
          <Link href={action.href} prefetch={false} className="btn-primary mt-5">
            {action.label}
          </Link>
        )}
      </div>
    </div>
  );
}

/** Minimal clean stage while the first page of the feed loads (no fake video skeleton cards). */
export function FeedSkeleton() {
  return <div className="feed-stage !bg-page" aria-hidden />;
}
