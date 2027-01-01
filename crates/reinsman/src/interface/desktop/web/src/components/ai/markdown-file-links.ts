/**
 * Gets a `reinsman-file:` link past `rehype-harden` (`docs/file-preview-sidebar.html` §2.4).
 *
 * Streamdown pipes every answer through `rehype-harden`, whose default configuration only
 * whitelists `http(s)` link protocols and, when it rejects a link, replaces it with plain text
 * carrying a ` [blocked]` suffix. Our `reinsman-file:` destination is therefore gone before the
 * `a` component could see it. The default plugin chain cannot be reconfigured through props in a
 * supported way, so the markdown **text** is rewritten before it reaches Streamdown: the
 * destination becomes an ordinary https URL carrying the original href in its query
 * (`fileLinkPlaceholder`), and `AiMarkdown`'s `a` branch restores it with `unwrapFileLinkHref`.
 *
 * Only link destinations are touched -- not the visible text, not an image destination, and not
 * anything inside a fenced block or an inline code span (that text is content, not a link).
 */
import { fileLinkPlaceholder } from "@/lib/file-links";

/** The two spellings `file-links` accepts, as a markdown link destination. */
const FILE_DESTINATION = "(?:reinsman-file:|file://)";

/** A fenced block delimiter: three or more backticks or tildes, at most three spaces in. */
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/** `[text](destination)` (and `![alt](destination)`, which is not ours to rewrite). */
const LINK = new RegExp(`(!?)\\[[^\\]]*\\]\\(\\s*((${FILE_DESTINATION})[^)\\s]*)\\s*\\)`, "g");

/** A reference-style link definition: `[id]: destination`. */
const LINK_DEFINITION = new RegExp(`^( {0,3}\\[[^\\]]+\\]:\\s*)(${FILE_DESTINATION}\\S+)\\s*$`);

const NEEDLE = ["reinsman-file:", "file://"];

/**
 * Rewrites every workspace-file link destination in `markdown` into the `http(s)` stand-in.
 *
 * Cheap no-op for the common case (an answer that names no file), and idempotent: a rewritten
 * destination is no longer `reinsman-file:`, so running it twice changes nothing.
 */
export function rewriteFileLinks(markdown: string): string {
  if (!NEEDLE.some((needle) => markdown.includes(needle))) return markdown;

  const out: string[] = [];
  let fenceChar = "";
  let fenceLen = 0;

  for (const line of markdown.split("\n")) {
    if (fenceLen > 0) {
      out.push(line);
      const close = FENCE.exec(line);
      if (
        close &&
        close[1][0] === fenceChar &&
        close[1].length >= fenceLen &&
        line.slice(close[0].length).trim() === ""
      ) {
        fenceChar = "";
        fenceLen = 0;
      }
      continue;
    }
    const open = FENCE.exec(line);
    if (open) {
      fenceChar = open[1][0];
      fenceLen = open[1].length;
      out.push(line);
      continue;
    }
    out.push(rewriteLine(line));
  }
  return out.join("\n");
}

/** One line outside a fenced block: link definitions, then every non-code stretch of text. */
function rewriteLine(line: string): string {
  const definition = LINK_DEFINITION.exec(line);
  if (definition) return `${definition[1]}${fileLinkPlaceholder(definition[2])}`;

  let result = "";
  let index = 0;
  while (index < line.length) {
    if (line[index] === "`") {
      let run = 0;
      while (line[index + run] === "`") run += 1;
      const close = closingBackticks(line, index + run, run);
      // An unterminated backtick run is plain text for the rest of the line.
      if (close < 0) return result + line.slice(index);
      result += line.slice(index, close + run);
      index = close + run;
      continue;
    }
    const next = line.indexOf("`", index);
    const end = next < 0 ? line.length : next;
    result += rewriteSegment(line.slice(index, end));
    index = end;
  }
  return result;
}

/** The index of a run of exactly `len` backticks, or `-1` when the span never closes. */
function closingBackticks(line: string, from: number, len: number): number {
  let index = from;
  while (index < line.length) {
    const at = line.indexOf("`", index);
    if (at < 0) return -1;
    let run = 0;
    while (line[at + run] === "`") run += 1;
    if (run === len) return at;
    index = at + run;
  }
  return -1;
}

/** Replaces the destination of every file link in a plain-text stretch of a line. */
function rewriteSegment(segment: string): string {
  if (!segment.includes("](")) return segment;
  return segment.replace(LINK, (whole: string, bang: string, href: string) => {
    // An image is not a clickable file reference (and its destination is a real URL to load).
    if (bang) return whole;
    const destination = whole.indexOf("](") + 2;
    return `${whole.slice(0, destination).trimEnd()}${fileLinkPlaceholder(href)})`;
  });
}
