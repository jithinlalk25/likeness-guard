"use client";

import { useEffect } from "react";
import Link from "next/link";
import { CircleAlert, House, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";

/** Error boundary for the console pages: the sidebar stays, and the page offers a retry instead of a crash. */
export default function ConsoleError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <div
      role="alert"
      className="mx-auto mt-8 flex max-w-lg flex-col items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-6 py-10 text-center"
    >
      <CircleAlert className="size-6 text-destructive" aria-hidden />
      <p className="font-medium">This page couldn&apos;t be shown</p>
      <p className="text-sm text-muted-foreground">
        Something went wrong while drawing it. Nothing was changed or sent. Try again, or go back to the overview.
      </p>
      <div className="mt-2 flex flex-wrap justify-center gap-2">
        <Button variant="outline" size="sm" onClick={() => retry()}>
          <RefreshCw /> Try again
        </Button>
        <Button variant="ghost" size="sm" asChild>
          <Link href="/">
            <House /> Overview
          </Link>
        </Button>
      </div>
    </div>
  );
}
