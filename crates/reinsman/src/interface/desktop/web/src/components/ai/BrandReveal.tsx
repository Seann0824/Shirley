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
 * Timing lives in `tokens.css` (`--animate-brand-*`, `@keyframes brand-*`); the stagger is the
 * only thing set inline. The global prefers-reduced-motion rule in `index.css` collapses the
 * durations and the delays, which lands every element directly on its final state.
 */
const LETTERS = ["R", "e", "i", "n", "s", "m", "a", "n"];
const LETTER_DELAY_MS = 180;
const LETTER_STAGGER_MS = 55;
/** The rein line starts once the last letter has landed. */
const REIN_DELAY_MS = LETTER_DELAY_MS + (LETTERS.length - 1) * LETTER_STAGGER_MS + 420;
const HINT_DELAY_MS = REIN_DELAY_MS + 380;

export function BrandReveal() {
  return (
    <div className="chat-welcome brand-reveal flex flex-col items-center px-4 py-6 text-center sm:py-10">
      <h1
        aria-label="Reinsman"
        className="font-display text-display leading-none tracking-display text-ink"
      >
        {LETTERS.map((letter, index) => (
          <span
            key={index}
            aria-hidden="true"
            className="inline-block animate-brand-letter"
            style={{ animationDelay: `${LETTER_DELAY_MS + index * LETTER_STAGGER_MS}ms` }}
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
          style={{ animationDelay: `${REIN_DELAY_MS}ms` }}
        />
        <circle
          cx="222"
          cy="6"
          r="2.4"
          className="animate-brand-fade fill-accent"
          style={{ animationDelay: `${REIN_DELAY_MS + 700}ms` }}
        />
      </svg>
      <p
        className="brand-welcome-hint mt-4 max-w-sm animate-brand-fade text-body-sm text-muted"
        style={{ animationDelay: `${HINT_DELAY_MS}ms` }}
      >
        Start chatting with Reinsman. Type <kbd className="font-utility">@</kbd> to reference
        workspace files, or <kbd className="font-utility">/</kbd> to invoke a skill.
      </p>
    </div>
  );
}
