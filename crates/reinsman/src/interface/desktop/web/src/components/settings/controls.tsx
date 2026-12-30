import type { ReactNode } from "react";
import { Select } from "@/ui/select";
import { cn } from "@/ui/utils";
import { Card } from "@/ui/card";

/** Compact select used in a row's trailing control slot. Delegates to the design-system Select. */
export function SettingsSelect<T extends string>({
  value,
  onChange,
  options,
  label,
  disabled,
}: {
  value: T;
  onChange: (next: T) => void;
  options: { value: T; label: string }[];
  label: string;
  disabled?: boolean;
}) {
  return (
    <Select<T>
      value={value}
      onChange={onChange}
      options={options}
      label={label}
      disabled={disabled}
    />
  );
}

/** One settings row: title + description on the left, a control on the right. */
export function SettingsRow({
  title,
  description,
  children,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex items-center gap-4 px-4 py-3", className)}>
      <div className="min-w-0 flex-1">
        <p className="text-body-sm text-ink">{title}</p>
        {description && <p className="mt-0.5 text-label leading-relaxed text-muted">{description}</p>}
      </div>
      {children && <div className="shrink-0">{children}</div>}
    </div>
  );
}

/**
 * A titled group of rows.
 *
 * The rows live in one `ui/card` surface (`gap-0`, `py-0` — a settings section is a list, not a
 * padded panel) with hairline dividers between rows; this wrapper only owns the heading above it.
 */
export function SettingsSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-8">
      <h2 className="mb-2 px-1 text-label font-medium text-muted">{title}</h2>
      <Card className="gap-0 divide-y divide-line overflow-hidden border border-line py-0">
        {children}
      </Card>
    </section>
  );
}
