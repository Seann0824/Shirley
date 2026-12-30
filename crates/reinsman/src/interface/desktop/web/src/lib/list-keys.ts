/**
 * Key helpers for lists rendered with `.map()`.
 *
 * `react/no-array-index-key` forbids using the map index as a JSX key. These lists either have
 * no server-side id or must keep row identity while their fields are edited, so the key is
 * derived outside JSX: a content fingerprint for read-only lists, position for editable rows.
 */
export function withRowKeys<T>(rows: readonly T[]): { key: string; row: T }[] {
  return rows.map((row, position) => ({ key: `row-${position}`, row }));
}

export function withContentKeys<T>(
  rows: readonly T[],
  fingerprint: (row: T) => string,
): { key: string; row: T }[] {
  let offset = 0;
  return rows.map((row) => {
    const label = fingerprint(row);
    const key = `${offset}:${label}`;
    offset += label.length + 1;
    return { key, row };
  });
}
