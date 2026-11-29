import { CircleAlert, RefreshCw, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type { ApiError } from "@/lib/api";
import { cn } from "@/lib/utils";

export function LoadingRows({ rows = 4, className }: { rows?: number; className?: string }) {
  return (
    <div className={cn("space-y-2", className)} aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-10 w-full" />
      ))}
    </div>
  );
}

export function EmptyState({
  icon: Icon, title, children, className,
}: { icon: LucideIcon; title: string; children?: React.ReactNode; className?: string }) {
  return (
    <div className={cn("flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed px-6 py-10 text-center", className)}>
      <Icon className="size-6 text-muted-foreground" aria-hidden />
      <p className="font-medium">{title}</p>
      {children && <div className="max-w-md text-sm text-muted-foreground">{children}</div>}
    </div>
  );
}

function errorText(error: ApiError): { title: string; text: string } {
  if (error.status === 0) return { title: "Backend not reachable", text: error.message };
  if (error.status === 404 && error.code === "http_404")
    return { title: "Not available yet", text: "This part of the API isn't deployed yet." };
  if (error.status === 404) return { title: "Not found", text: error.message };
  if (error.status === 401) return { title: "Signed out", text: "Your session ended. Please sign in again." };
  return { title: "Something went wrong", text: `${error.message} (${error.code})` };
}

export function ErrorState({ error, onRetry, className }: { error: ApiError; onRetry?: () => void; className?: string }) {
  const { title, text } = errorText(error);
  return (
    <div
      role="alert"
      className={cn("flex flex-col items-center justify-center gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-6 py-8 text-center", className)}
    >
      <CircleAlert className="size-6 text-destructive" aria-hidden />
      <p className="font-medium">{title}</p>
      <p className="max-w-md text-sm text-muted-foreground">{text}</p>
      {onRetry && (
        <Button variant="outline" size="sm" onClick={onRetry} className="mt-1">
          <RefreshCw /> Try again
        </Button>
      )}
    </div>
  );
}

/** Render loading / error / content for one `useApi` result. */
export function Loadable<T>({
  state, rows, children,
}: {
  state: { data: T | undefined; error: ApiError | undefined; loading: boolean; reload: () => void };
  rows?: number;
  children: (data: T) => React.ReactNode;
}) {
  if (state.data !== undefined) return <>{children(state.data)}</>;
  if (state.error) return <ErrorState error={state.error} onRetry={state.reload} />;
  return <LoadingRows rows={rows} />;
}
