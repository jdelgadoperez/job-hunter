import { type FormEvent, useState } from "react";
import { Button, Card, CardHeader, Empty, ErrorNote, Loading } from "../components/ui";
import { formatCount } from "../format";
import { useAddJobBoardFeed, useJobBoardFeeds, useRemoveJobBoardFeed } from "../hooks";

/** RSS/Atom feeds from niche job boards (e.g. a professional association's career center). */
export function JobBoardFeeds() {
  const feeds = useJobBoardFeeds();
  const add = useAddJobBoardFeed();
  const remove = useRemoveJobBoardFeed();
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");

  function submit(e: FormEvent) {
    e.preventDefault();
    const trimmed = url.trim();
    if (!trimmed) return;
    add.mutate(
      { url: trimmed, ...(name.trim() ? { name: name.trim() } : {}) },
      {
        onSuccess: () => {
          setUrl("");
          setName("");
        },
      },
    );
  }

  return (
    <Card>
      <CardHeader
        title="Job-board feeds"
        meta={
          feeds.data
            ? `${formatCount(feeds.data.length)} ${feeds.data.length === 1 ? "feed" : "feeds"}`
            : undefined
        }
      />
      <p className="mt-1 text-sm text-muted">
        Many fields hire through niche boards, like a professional association's career center. If a
        board offers an RSS or Atom feed (often a saved search or job alert), add its URL and its
        jobs are included in your scans. Feeds stay on this computer. Only add feeds a board
        publishes, and follow its terms.
      </p>
      <form onSubmit={submit} className="mt-4 flex flex-wrap gap-2">
        <input
          type="url"
          aria-label="Feed URL"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://jobs.example.org/jobs/rss"
          className="input mt-0 min-w-0 flex-[1_1_14rem]"
        />
        <input
          aria-label="Feed name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Name (optional)"
          className="input mt-0 w-44"
        />
        <Button type="submit" disabled={add.isPending || !url.trim()}>
          Add feed
        </Button>
      </form>
      {add.isError ? (
        <div className="mt-2">
          <ErrorNote error={add.error} />
        </div>
      ) : null}
      {remove.isError ? (
        <div className="mt-2">
          <ErrorNote error={remove.error} />
        </div>
      ) : null}
      <div className="mt-4">
        {feeds.isPending ? (
          <Loading label="Loading feeds…" />
        ) : feeds.isError ? (
          <ErrorNote error={feeds.error} />
        ) : feeds.data.length === 0 ? (
          <Empty>No job-board feeds yet.</Empty>
        ) : (
          <ul className="-mx-5 divide-y divide-rule border-t border-rule">
            {feeds.data.map((feed) => (
              <li
                key={feed.url}
                className="flex min-h-12 items-center justify-between gap-3 px-5 py-2"
              >
                <div className="min-w-0">
                  <p className="truncate font-medium text-fg">{feed.name ?? feed.url}</p>
                  {feed.name ? <p className="truncate text-xs text-faint">{feed.url}</p> : null}
                </div>
                <Button
                  variant="ghost"
                  onClick={() => remove.mutate(feed.url)}
                  disabled={remove.isPending}
                  aria-label={`Remove feed ${feed.name ?? feed.url}`}
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}
