import { ExternalLink } from "lucide-react";
import Link from "next/link";
import { SeerrLink, WatchlistLink } from "@/components/ChatDialog";

/**
 * Renders the item://, watchlist:// and seerr:// links in the summary of an
 * AI task run as links into Streamystats, Jellyfin and Seerr.
 */
export function createSummaryLinkComponents({
  serverId,
  seerrUrl,
}: {
  serverId: number;
  seerrUrl: string | null;
}) {
  return {
    a: ({ href, children }: { href?: string; children?: React.ReactNode }) => {
      if (href?.startsWith("item://")) {
        const itemId = href.replace("item://", "");
        return (
          <Link
            href={`/servers/${serverId}/library/${itemId}`}
            className="text-primary hover:underline font-medium"
          >
            {children}
          </Link>
        );
      }
      if (href?.startsWith("watchlist://")) {
        const watchlistId = href.replace("watchlist://", "");
        return (
          <WatchlistLink watchlistId={watchlistId} serverId={String(serverId)}>
            {children}
          </WatchlistLink>
        );
      }
      if (href?.startsWith("seerr://")) {
        const [mediaType, tmdbId] = href.replace("seerr://", "").split("/");
        if (
          (mediaType === "movie" || mediaType === "tv") &&
          tmdbId &&
          /^\d+$/.test(tmdbId)
        ) {
          return (
            <SeerrLink
              mediaType={mediaType}
              tmdbId={tmdbId}
              seerrUrl={seerrUrl}
            >
              {children}
            </SeerrLink>
          );
        }
      }
      return (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="text-primary hover:underline inline-flex items-center gap-0.5"
        >
          {children}
          <ExternalLink className="h-3 w-3" />
        </a>
      );
    },
  };
}
