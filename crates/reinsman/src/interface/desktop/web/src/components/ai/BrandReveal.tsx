/**
 * Empty-chat brand reveal.
 *
 * The empty state used to open with an illustrated character; the brand is a wordmark now, so
 * the welcome screen opens with the name itself:
 *
 *   1. the letters of "Reinsman" rise in one after another (serif display face, tight tracking),
 *   2. a single rein line draws beneath them and settles on a small accent knot,
 *   3. the hint text fades in last.
 *
 * Everything is real text + one inline SVG -- no bitmap, no extra request, and the heading keeps
 * a real accessible name (`aria-label` on the h1; the per-letter spans are aria-hidden so
 * screen readers do not spell the word out letter by letter).
 *
 * Timing lives in `theme.css` (`--animate-brand-*`, `--brand-*-delay`, `@keyframes brand-*`);
 * this file only feeds those tokens into `animation-delay`. The global prefers-reduced-motion
 * rule in `index.css` collapses the durations and the delays, which lands every element
 * directly on its final state.
 */
const LETTER_ROWS = ["R", "e", "i", "n", "s", "m", "a", "n"].map((letter, offset) => ({
  key: `brand-letter-${offset}`,
  letter,
  offset,
}));

export function BrandReveal() {
  return (
    <div className="chat-welcome brand-reveal flex flex-col items-center px-4 py-10 text-center">
      <h1
        aria-label="Reinsman"
        className="font-display text-display leading-none tracking-display text-ink"
      >
        {LETTER_ROWS.map(({ key, letter, offset }) => (
          <span
            key={key}
            aria-hidden="true"
            className="inline-block animate-brand-letter"
            style={{ animationDelay: `calc(var(--brand-letter-delay) + ${offset} * var(--brand-letter-stagger))` }}
          >
            {letter}
          </span>
        ))}
      </h1>
      <svg
        aria-hidden="true"
        viewBox="0 0 232 16"
        fill="none"
        className="mt-3 h-4 w-[min(232px,58vw)] text-muted"
      >
        <path
          d="M2 11 C 34 3, 62 14, 94 8 S 154 2, 184 9 C 199 12, 212 11, 222 6"
          pathLength={1}
          stroke="currentColor"
          strokeOpacity="0.45"
          strokeWidth="1"
          strokeLinecap="round"
          strokeDasharray="1"
          className="animate-brand-rein"
          style={{ animationDelay: "var(--brand-rein-delay)" }}
        />
        <circle
          cx="222"
          cy="6"
          r="2.4"
          className="animate-brand-fade fill-accent"
          style={{ animationDelay: "var(--brand-knot-delay)" }}
        />
      </svg>
      <p
        className="brand-welcome-hint mt-4 max-w-sm animate-brand-fade text-body-sm text-muted"
        style={{ animationDelay: "var(--brand-hint-delay)" }}
      >
        What are we working on today?
      </p>
    </div>
  );
}
