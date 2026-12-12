import {
  Building2,
  House,
  ListChecks,
  type LucideIcon,
  Menu,
  Moon,
  Send,
  Settings as SettingsIcon,
  Sun,
  Target,
  X,
} from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { UpdateBanner } from "./components/UpdateBanner";
import { useVersion } from "./hooks";
import { useTheme } from "./theme";
import { Applications } from "./views/Applications";
import { Companies } from "./views/Companies";
import { Home } from "./views/Home";
import { Matches } from "./views/Matches";
import { Settings } from "./views/Settings";
import { Skills } from "./views/Skills";

const TABS = ["Home", "Matches", "Applications", "Skills", "Companies", "Settings"] as const;
type Tab = (typeof TABS)[number];

/** Map the URL hash (e.g. `#companies`, `#matches?min=60`) to a tab, falling back to Home.
 *  Case-insensitive. */
function tabFromHash(): Tab {
  // The Matches tab keeps its filters after a `?` (see match-view.ts); only the part before names
  // the tab.
  const raw = window.location.hash.replace(/^#\/?/, "").split("?")[0]?.toLowerCase() ?? "";
  return TABS.find((t) => t.toLowerCase() === raw) ?? "Home";
}

function subscribeToHash(cb: () => void): () => void {
  window.addEventListener("hashchange", cb);
  return () => window.removeEventListener("hashchange", cb);
}

/** The active tab, read from the URL hash. Mirrors `useTheme`'s useSyncExternalStore shape so the
 *  two "sync external browser state into React" patterns are consistent. The hash is the single
 *  source of truth; selecting a tab writes it and the store re-reads. */
function useHashTab(): { tab: Tab; selectTab: (t: Tab) => void } {
  const tab = useSyncExternalStore(subscribeToHash, tabFromHash);
  const selectTab = (t: Tab) => {
    window.location.hash = t.toLowerCase();
  };
  return { tab, selectTab };
}

const TAB_ICONS: Record<Tab, LucideIcon> = {
  Home: House,
  Matches: Target,
  Applications: Send,
  Skills: ListChecks,
  Companies: Building2,
  Settings: SettingsIcon,
};

/** Tabs in the sidebar's main group; Settings sits apart at the bottom with the other utilities. */
const MAIN_TABS = TABS.filter((t) => t !== "Settings");

function NavItem({
  tab,
  active,
  onSelect,
}: {
  tab: Tab;
  active: boolean;
  onSelect: (t: Tab) => void;
}) {
  const Icon = TAB_ICONS[tab];
  return (
    <button
      type="button"
      onClick={() => onSelect(tab)}
      aria-current={active ? "page" : undefined}
      className={`flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/30 ${
        active
          ? "bg-accent-soft font-medium text-accent-ink"
          : "text-muted hover:bg-subtle hover:text-fg"
      }`}
    >
      <Icon size={16} strokeWidth={1.75} aria-hidden="true" className="flex-none" />
      {tab}
    </button>
  );
}

function ThemeToggle({ theme, toggle }: { theme: string; toggle: () => void }) {
  const next = theme === "dark" ? "light" : "dark";
  const Icon = theme === "dark" ? Sun : Moon;
  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={`Switch to ${next} mode`}
      title={`Switch to ${next} mode`}
      className="flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-sm text-muted transition-colors hover:bg-subtle hover:text-fg focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/30"
    >
      <Icon size={16} strokeWidth={1.75} aria-hidden="true" className="flex-none" />
      {theme === "dark" ? "Light mode" : "Dark mode"}
    </button>
  );
}

function Wordmark() {
  return (
    <span className="flex items-center gap-2.5">
      <img src="/favicon-32x32.png" alt="" width={24} height={24} className="h-6 w-6 rounded-md" />
      <span className="text-[15px] font-semibold tracking-[-0.01em] text-fg">
        job<span className="text-accent">-hunter</span>
      </span>
    </span>
  );
}

export function App() {
  // The active tab lives in the URL hash so tabs are deep-linkable and the browser back/forward
  // buttons move between them — no router dependency.
  const { tab, selectTab } = useHashTab();
  const version = useVersion();
  const { theme, toggle } = useTheme();
  // Phone-width navigation: a full-screen sheet opened from the top bar. Rendered only while open,
  // so the sidebar's buttons are the only nav buttons in the DOM the rest of the time.
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const menuSheet = useRef<HTMLDivElement>(null);
  // Where focus goes when the menu closes: back to the menu button, or to the new view after a
  // tab was picked from it.
  const focusAfterMenu = useRef<"button" | "main">("button");
  const choose = (t: Tab) => {
    selectTab(t);
    focusAfterMenu.current = "main";
    setMenuOpen(false);
  };

  // The browser tab names the view, so history entries and tab strips are distinguishable.
  useEffect(() => {
    document.title = `${tab} · job-hunter`;
  }, [tab]);

  // While the phone menu is open it behaves like a dialog: focus moves into it, Escape closes it,
  // and focus returns to the menu button afterwards. The page behind it is `inert` (below), so Tab
  // can't wander into content the sheet covers.
  useEffect(() => {
    if (!menuOpen) return;
    focusAfterMenu.current = "button";
    menuSheet.current?.querySelector<HTMLElement>("button")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    // The sheet and its button only exist below the lg breakpoint: widening the window past it
    // closes the menu, or the inert page behind it would stay unusable with no way to close it.
    const wide = window.matchMedia?.("(min-width: 1024px)");
    const onWide = () => {
      if (!wide?.matches) return;
      focusAfterMenu.current = "main"; // the menu button is hidden at this width
      setMenuOpen(false);
    };
    document.addEventListener("keydown", onKey);
    wide?.addEventListener("change", onWide);
    const button = menuButton.current;
    return () => {
      document.removeEventListener("keydown", onKey);
      wide?.removeEventListener("change", onWide);
      if (focusAfterMenu.current === "main") document.getElementById("main")?.focus();
      else button?.focus();
    };
  }, [menuOpen]);

  return (
    <div className="min-h-screen bg-canvas text-fg">
      {/* A button, not a #main link: the hash holds the active tab, so following a link would
          navigate away from it. */}
      <button
        type="button"
        inert={menuOpen}
        onClick={() => document.getElementById("main")?.focus()}
        className="sr-only z-50 rounded-md bg-surface px-3 py-2 text-sm font-medium text-fg focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:ring-3 focus:ring-ring/30"
      >
        Skip to content
      </button>
      <div inert={menuOpen}>
        <UpdateBanner version={version.data} />
      </div>

      {/* Phone top bar: the product, the current view, and the menu button. */}
      <div className="sticky top-0 z-20 flex h-12 items-center justify-between border-b border-border bg-canvas px-4 lg:hidden">
        <Wordmark />
        <button
          ref={menuButton}
          type="button"
          onClick={() => setMenuOpen((open) => !open)}
          aria-expanded={menuOpen}
          aria-label={menuOpen ? "Close menu" : "Open menu"}
          className="flex h-9 w-9 items-center justify-center rounded-md text-muted hover:bg-subtle hover:text-fg focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/30"
        >
          {menuOpen ? <X size={18} aria-hidden="true" /> : <Menu size={18} aria-hidden="true" />}
        </button>
      </div>
      {menuOpen ? (
        <div
          ref={menuSheet}
          role="dialog"
          aria-modal="true"
          aria-label="Menu"
          className="fixed inset-x-0 top-12 bottom-0 z-20 overflow-y-auto bg-canvas px-4 py-4 lg:hidden"
        >
          <nav aria-label="Primary" className="space-y-0.5">
            {TABS.map((t) => (
              <NavItem key={t} tab={t} active={tab === t} onSelect={choose} />
            ))}
          </nav>
          <div className="mt-4 border-t border-border pt-4">
            <ThemeToggle theme={theme} toggle={toggle} />
          </div>
        </div>
      ) : null}

      <div className="lg:flex" inert={menuOpen}>
        {/* Sidebar on the page ground, divided from the canvas by one hairline. */}
        <aside className="sticky top-0 hidden h-screen w-60 flex-none flex-col border-r border-border px-3 py-5 lg:flex">
          <div className="px-2.5">
            <Wordmark />
          </div>
          {menuOpen ? null : (
            <nav aria-label="Primary" className="mt-7 flex flex-1 flex-col">
              <div className="space-y-0.5">
                {MAIN_TABS.map((t) => (
                  <NavItem key={t} tab={t} active={tab === t} onSelect={selectTab} />
                ))}
              </div>
              <div className="mt-auto space-y-0.5">
                <NavItem tab="Settings" active={tab === "Settings"} onSelect={selectTab} />
                <ThemeToggle theme={theme} toggle={toggle} />
                {version.data ? (
                  <p className="num px-2.5 pt-2 text-xs text-faint">v{version.data.version}</p>
                ) : null}
              </div>
            </nav>
          )}
        </aside>

        {/* Keep every tab mounted and toggle visibility, so local view state (Matches filters, draft
            form text) survives tab switches instead of being discarded on unmount. */}
        <main
          id="main"
          tabIndex={-1}
          className="min-w-0 flex-1 px-4 py-6 outline-none sm:px-8 lg:py-9"
        >
          <div className="mx-auto max-w-[1120px]">
            <div hidden={tab !== "Home"}>
              <Home active={tab === "Home"} />
            </div>
            <div hidden={tab !== "Matches"}>
              <Matches />
            </div>
            <div hidden={tab !== "Applications"}>
              <Applications />
            </div>
            <div hidden={tab !== "Skills"}>
              <Skills />
            </div>
            <div hidden={tab !== "Companies"}>
              <Companies active={tab === "Companies"} />
            </div>
            <div hidden={tab !== "Settings"}>
              <Settings />
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}
