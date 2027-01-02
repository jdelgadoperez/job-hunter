import { isJobPostingClosed } from "@app/discovery/connectors/jsonld";
import { workdayPostingAvailable } from "@app/discovery/connectors/workday";
import type { LiveStatus } from "@app/domain/types";
import expiredMarkers from "./data/expired-markers.json";

export type LivenessSignal =
  | { kind: "ats-feed"; feedAvailable: boolean; postingPresent: boolean }
  | { kind: "http"; statusCode: number; finalUrl: string; originalUrl: string; bodyText: string };

// Lower-cased substrings that indicate a posting has been taken down. Externalized to
// expired-markers.json, where each marker is annotated with the captured expired-page
// fixture it was confirmed against (see detect-liveness.test.ts).
const EXPIRED_MARKERS = expiredMarkers.markers.map((entry) => entry.marker);

export function detectLiveness(signal: LivenessSignal, now: Date = new Date()): LiveStatus {
  if (signal.kind === "ats-feed") {
    // A feed we couldn't fetch is inconclusive, not proof the posting was removed.
    if (!signal.feedAvailable) {
      return "unknown";
    }
    return signal.postingPresent ? "live" : "expired";
  }

  if (signal.statusCode === 404 || signal.statusCode === 410) {
    return "expired";
  }

  const ok = signal.statusCode >= 200 && signal.statusCode < 300;
  // Workday says outright whether the job is posted, so that settles it before any text is matched.
  const posted = ok ? workdayPostingAvailable(signal.bodyText) : undefined;
  if (posted !== undefined) return posted ? "live" : "expired";

  const body = signal.bodyText.toLowerCase();
  if (EXPIRED_MARKERS.some((marker) => body.includes(marker))) {
    return "expired";
  }

  if (ok) {
    // A job page whose own JobPosting data says it closed (validThrough has passed).
    return isJobPostingClosed(signal.bodyText, now) ? "expired" : "live";
  }

  return "unknown";
}
