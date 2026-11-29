import { TabsList } from "@/components/ui/tabs";

/** A tab row that scrolls sideways on narrow screens instead of overflowing the page. */
export function ScrollTabs({ children }: { children: React.ReactNode }) {
  return (
    <div className="-mx-4 overflow-x-auto px-4 md:mx-0 md:overflow-visible md:px-0">
      <TabsList className="w-max">{children}</TabsList>
    </div>
  );
}
