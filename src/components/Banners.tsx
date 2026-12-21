import type { Session } from "../types";
import { formatAge, isStale } from "../lib/derive";
import { Banner } from "../ui/primitives";

export function UnreachableBanner({ kind, host, lastSeenAt, now }: { kind: string; host: string; lastSeenAt?: string; now: Date }) {
  return (
    <span data-testid="unreachable-banner">
      <Banner tone="warn" role="alert">
        <strong>
          {kind} on {host} is unreachable.
        </strong>{" "}
        Showing the last successful read{lastSeenAt ? ` (${formatAge(lastSeenAt, now)})` : ""}. The composer is off; nothing here is live.
      </Banner>
    </span>
  );
}

export function StaleBanner({ asOf, now }: { asOf: string; now: Date }) {
  if (!isStale(asOf, now)) return null;
  return (
    <span data-testid="stale-banner">
      <Banner tone="quiet" role="status">
        last read {formatAge(asOf, now)} — older than 60 s, so this may be out of date
      </Banner>
    </span>
  );
}

export function LeaseBanner({ lease }: { lease: NonNullable<Session["lease"]> }) {
  return (
    <span data-testid="lease-banner">
      <Banner tone="quiet" role="status">
        write handle held by <strong>{lease.holder}</strong> since {lease.since}
      </Banner>
    </span>
  );
}
