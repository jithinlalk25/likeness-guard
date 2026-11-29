"use client";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

/** A labelled select where "" means "any". */
export function FilterSelect<T extends string>({
  label, value, onChange, options,
}: { label: string; value: T | ""; onChange: (v: T | "") => void; options: Record<T, string> }) {
  return (
    <Select value={value || "__all"} onValueChange={(v) => onChange(v === "__all" ? "" : (v as T))}>
      <SelectTrigger size="sm" aria-label={label} className="min-w-36">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="__all">Any {label.toLowerCase()}</SelectItem>
        {(Object.entries(options) as [T, string][]).map(([k, v]) => (
          <SelectItem key={k} value={k}>
            {v}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
