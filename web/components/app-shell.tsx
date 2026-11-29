"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Activity, FlaskConical, FolderKanban, Inbox, Info, LayoutDashboard, List, LogOut, Menu, Settings, ShieldAlert,
  Workflow, type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { OverviewProvider, useOverview } from "@/components/overview-context";
import { ThemeToggle } from "@/components/theme";
import { clearToken } from "@/lib/api";
import { fmtAgo } from "@/lib/format";
import { useNow, useToken } from "@/lib/hooks";
import { LogoMark } from "@/components/logo";
import { cn } from "@/lib/utils";

const NAV: { href: string; label: string; icon: LucideIcon }[] = [
  { href: "/", label: "Overview", icon: LayoutDashboard },
  { href: "/activity/", label: "Live activity", icon: Activity },
  { href: "/items/", label: "Items", icon: List },
  { href: "/cases/", label: "Cases", icon: FolderKanban },
  { href: "/review/", label: "Exception queue", icon: Inbox },
  { href: "/settings/", label: "Settings", icon: Settings },
  { href: "/evals/", label: "Evals", icon: FlaskConical },
  { href: "/how-it-works/", label: "How it works", icon: Workflow },
  { href: "/about/", label: "About", icon: Info },
];

/** Pages anyone can read without signing in. */
const PUBLIC = ["/how-it-works/", "/about/"];

const norm = (p: string) => (p.endsWith("/") ? p : `${p}/`);

function Brand() {
  return (
    <Link href="/" className="flex items-center gap-2 px-2 font-semibold tracking-tight">
      <LogoMark className="size-7" />
      Likeness Guard
    </Link>
  );
}

function NavLinks({ onNavigate, signedIn }: { onNavigate?: () => void; signedIn: boolean }) {
  const pathname = norm(usePathname());
  const counts = useOverview().data?.counts;
  // The badge leads with likely harm (as the Review page's first tab); older API versions only send the total.
  const reviewBadge = counts ? (counts.review_harm ?? counts.review_open) : 0;
  const reviewTitle =
    counts?.review_harm !== undefined ? `${counts.review_harm} likely harm · ${counts.review_low ?? 0} low signal` : `${reviewBadge} waiting for review`;
  const links = signedIn ? NAV : NAV.filter((n) => PUBLIC.includes(n.href));
  return (
    <nav className="flex flex-col gap-0.5">
      {links.map(({ href, label, icon: Icon }) => {
        const active = href === "/" ? pathname === "/" : pathname.startsWith(href) || (href === "/cases/" && pathname === "/case/");
        return (
          <Link
            key={href}
            href={href}
            onClick={onNavigate}
            aria-current={active ? "page" : undefined}
            className={cn(
              "flex items-center gap-2.5 rounded-md px-2 py-1.5 text-sm transition-colors",
              active ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground" : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-foreground",
            )}
          >
            <Icon className="size-4" aria-hidden />
            {label}
            {href === "/review/" && reviewBadge > 0 && (
              <span className="ml-auto rounded-full bg-muted px-1.5 text-xs font-medium text-muted-foreground tabular-nums" title={reviewTitle}>
                {reviewBadge}
              </span>
            )}
          </Link>
        );
      })}
    </nav>
  );
}

function SidebarFooter({ signedIn }: { signedIn: boolean }) {
  const router = useRouter();
  return (
    <div className="mt-auto flex flex-col gap-0.5">
      <ThemeToggle />
      {signedIn ? (
        <Button
          variant="ghost"
          size="sm"
          className="justify-start text-muted-foreground"
          onClick={() => {
            clearToken();
            router.replace("/login/");
          }}
        >
          <LogOut /> Sign out
        </Button>
      ) : (
        <Button variant="ghost" size="sm" className="justify-start text-muted-foreground" asChild>
          <Link href="/login/">
            <LogOut className="rotate-180" /> Sign in
          </Link>
        </Button>
      )}
    </div>
  );
}

/** "Monitoring Subject A · last scan 3 min ago", or why not. */
export function StatusLine({ className }: { className?: string }) {
  const { data, error } = useOverview();
  const now = useNow(30_000);
  if (!data) {
    if (error) {
      return (
        <p className={cn("flex items-center gap-2 text-sm text-muted-foreground", className)}>
          <ShieldAlert className="size-4 text-warning" aria-hidden /> Status unavailable: {error.status === 0 ? "backend not reachable" : error.message}
        </p>
      );
    }
    return <Skeleton className={cn("h-5 w-72", className)} />;
  }
  const s = data.status;
  const ok = !s.engine_paused;
  // Searches keep running while the image worker is down, but image checks wait: amber, no pulse.
  const healthy = ok && s.worker_ok !== false;
  const parts = [`last scan ${fmtAgo(s.last_scan_at, now)}`];
  if (s.ai_paused_today) parts.push("AI budget paused for today");
  if (s.worker_ok === false) parts.push("image worker not responding");
  return (
    <p className={cn("flex min-w-0 items-center gap-2 text-sm", className)} role="status">
      <span className="relative flex size-2.5 shrink-0">
        {healthy && <span className="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-50 motion-reduce:hidden" />}
        <span className={cn("relative inline-flex size-2.5 rounded-full", healthy ? "bg-success" : "bg-warning")} />
      </span>
      <span className="truncate">
        <span className="font-medium">{ok ? "Monitoring Subject A" : "Engine paused: Subject A is not being watched"}</span>
        <span className="text-muted-foreground"> · {parts.join(" · ")}</span>
      </span>
    </p>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const token = useToken();
  const pathname = norm(usePathname());
  const router = useRouter();
  const [menuOpen, setMenuOpen] = useState(false);
  const isPublic = PUBLIC.includes(pathname);
  const signedIn = !!token;

  useEffect(() => {
    if (token === null && !isPublic) router.replace("/login/");
  }, [token, isPublic, router]);

  // Until the token is read on the client, render a quiet frame (also what the static HTML contains).
  const ready = token !== undefined && (signedIn || isPublic);

  return (
    <OverviewProvider enabled={signedIn}>
      <div className="flex min-h-dvh">
        {/* The aside stretches to the full page height (background and border); its content stays in view. */}
        <aside className="hidden w-56 shrink-0 border-r bg-sidebar md:block">
          <div className="sticky top-0 flex h-dvh flex-col gap-6 p-3">
            <div className="pt-1">
              <Brand />
            </div>
            {ready && <NavLinks signedIn={signedIn} />}
            {ready && <SidebarFooter signedIn={signedIn} />}
          </div>
        </aside>
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-30 flex h-12 items-center gap-3 border-b bg-background/90 px-4 backdrop-blur md:px-6">
            <Button variant="ghost" size="icon-sm" className="md:hidden" onClick={() => setMenuOpen(true)} aria-label="Open menu">
              <Menu />
            </Button>
            {signedIn ? <StatusLine /> : <span className="text-sm text-muted-foreground md:hidden">Likeness Guard</span>}
          </header>
          <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 md:px-6">
            {ready ? children : <Skeleton className="h-40 w-full" />}
          </main>
        </div>
      </div>
      <Sheet open={menuOpen} onOpenChange={setMenuOpen}>
        <SheetContent side="left" className="flex w-64 flex-col gap-4 bg-sidebar p-3">
          <SheetHeader className="p-0 pt-1">
            <SheetTitle asChild>
              <div>
                <Brand />
              </div>
            </SheetTitle>
          </SheetHeader>
          {ready && <NavLinks signedIn={signedIn} onNavigate={() => setMenuOpen(false)} />}
          {ready && <SidebarFooter signedIn={signedIn} />}
        </SheetContent>
      </Sheet>
    </OverviewProvider>
  );
}
