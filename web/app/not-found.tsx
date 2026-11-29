import Link from "next/link";

export default function NotFound() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-2 p-6 text-center">
      <p className="text-lg font-semibold">Page not found</p>
      <Link href="/" className="text-sm text-primary underline underline-offset-4">
        Back to the overview
      </Link>
    </main>
  );
}
