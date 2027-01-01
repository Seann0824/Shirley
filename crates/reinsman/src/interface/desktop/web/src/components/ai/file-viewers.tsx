/**
 * The preview sidebar's **viewer registry**: a scored table, one entry per medium.
 *
 * The rule is the same one the chat already follows ("one channel, mime decides the renderer"),
 * with one upgrade: instead of a boolean `match` where the first hit wins, every viewer now
 * *scores* the file and the highest score takes it. That is what makes "a `.csv` is text, but the
 * CSV viewer is better than the plain-text viewer" expressible without ordering accidents, and it
 * keeps the door open for a real editor-grade viewer to outbid the built-in one later.
 *
 * Degrading is mandatory: a viewer that declines (`score` 0) everything still leaves the fallback
 * entry, so a preview is never a blank box.
 */
import type { ComponentType } from "react";
import { AiMarkdown } from "@/components/ai/AiMarkdown";
import { ScrollArea } from "@/ui/scroll-area";

/** Mime without parameters, lower case (`Text/Markdown; charset=utf-8` -> `text/markdown`). */
export function normalizeMime(mime: string | null): string {
  return mime?.split(";")[0]?.trim().toLowerCase() ?? "";
}

/** What a viewer is handed: the payload as far as the sidebar could resolve it. */
export type ViewerFile = {
  name: string;
  /** Normalized mime (`""` when the producer did not say). */
  mime: string;
  /** Loadable URL for the bytes, when the medium is bytes (workspace handle or artifact). */
  url: string | null;
  /** The document as text, when the medium is text. */
  text: string | null;
  /** The payload was cut short (byte or line cap). */
  truncated: boolean;
  /** Total lines of the document, when it is text. */
  totalLines: number | null;
};

export type ViewerEntry = {
  /** Stable id (also the debug handle). */
  id: string;
  /** How well this viewer fits; `0` declines. The highest score wins. */
  score: (file: ViewerFile) => number;
  component: ComponentType<{ file: ViewerFile }>;
};

const FRAME = "h-full w-full border-0 bg-paper";

const SCROLL = "min-h-0 flex-1";
const SCROLL_PAD = "overscroll-contain p-4";

/** The image viewer's score. Only `image/*` scores: every other medium has its own entry below, and
 * a tie would go to whichever entry comes first (`pickViewer` keeps the strictly higher score). */
const IMAGE_SCORE = 90;

/** The text mimes the app is willing to show as a document. */
function textScore(mime: string): number {
  if (mime === "text/markdown") return 70;
  if (mime === "application/json") return 65;
  if (mime.startsWith("text/")) return 60;
  return 0;
}

function Missing() {
  return <p className="p-4 text-caption text-muted">预览加载中或不可用</p>;
}

function ImageViewer({ file }: { file: ViewerFile }) {
  if (!file.url) return <Missing />;
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden p-3">
      <img src={file.url} alt={file.name} className="max-h-full max-w-full object-contain" />
    </div>
  );
}

/** Interactive HTML runs on an opaque origin (`srcDoc` + `sandbox`, never `allow-same-origin`). */
function HtmlViewer({ file }: { file: ViewerFile }) {
  if (file.url) {
    return (
      <iframe
        src={file.url}
        title={file.name}
        sandbox="allow-scripts allow-forms allow-modals allow-popups"
        className={FRAME}
      />
    );
  }
  if (file.text === null) return <Missing />;
  return (
    <iframe
      srcDoc={file.text}
      title={file.name}
      sandbox="allow-scripts allow-forms allow-modals allow-popups"
      className={FRAME}
    />
  );
}

function PdfViewer({ file }: { file: ViewerFile }) {
  if (!file.url) return <Missing />;
  return <iframe src={file.url} title={file.name} sandbox="allow-scripts" className={FRAME} />;
}

function VideoViewer({ file }: { file: ViewerFile }) {
  if (!file.url) return <Missing />;
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden p-3">
      <video src={file.url} controls className="max-h-full w-full">
        <track kind="captions" />
      </video>
    </div>
  );
}

function AudioViewer({ file }: { file: ViewerFile }) {
  if (!file.url) return <Missing />;
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center p-4">
      <audio src={file.url} controls className="w-full">
        <track kind="captions" />
      </audio>
    </div>
  );
}

function MarkdownViewer({ file }: { file: ViewerFile }) {
  if (file.text === null) return <Missing />;
  return (
    <ScrollArea className={SCROLL} viewportClassName={SCROLL_PAD}>
      <AiMarkdown content={file.text} streaming={false} codeBlockMaxHeight="none" />
    </ScrollArea>
  );
}

function PlainTextViewer({ file }: { file: ViewerFile }) {
  if (file.text === null) return <Missing />;
  return (
    <ScrollArea className={SCROLL} viewportClassName={SCROLL_PAD}>
      <TruncationNote file={file} />
      <pre className="whitespace-pre-wrap break-words font-utility text-caption text-ink" aria-label={file.name}>
        {file.text}
      </pre>
    </ScrollArea>
  );
}

/** Says out loud that the payload is partial, so nobody reads the cut as the end of the file. */
function TruncationNote({ file }: { file: ViewerFile }) {
  if (!file.truncated) return null;
  return <p className="mb-2 text-caption text-muted">文件较大，这里只显示前一部分内容。</p>;
}

/** Extension without the dot, lower case (`src/Main.RS` -> `rs`). */
function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return "";
  return name.slice(dot + 1).toLowerCase();
}

/**
 * Source files worth highlighting, mapped to the Shiki language id.
 *
 * `.html` stays out on purpose: it belongs to {@link HtmlViewer} (score 88), which renders the
 * document rather than its source.
 */
const CODE_LANGUAGES: Record<string, string> = {
  rs: "rust",
  ts: "typescript",
  tsx: "tsx",
  js: "javascript",
  jsx: "jsx",
  mjs: "javascript",
  cjs: "javascript",
  py: "python",
  rb: "ruby",
  go: "go",
  java: "java",
  kt: "kotlin",
  swift: "swift",
  c: "c",
  h: "c",
  cc: "cpp",
  cpp: "cpp",
  hpp: "cpp",
  cs: "csharp",
  php: "php",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  fish: "fish",
  ps1: "powershell",
  lua: "lua",
  sql: "sql",
  toml: "toml",
  yaml: "yaml",
  yml: "yaml",
  ini: "ini",
  xml: "xml",
  css: "css",
  scss: "scss",
  diff: "diff",
  patch: "diff",
  graphql: "graphql",
  dart: "dart",
  zig: "zig",
  vue: "vue",
  svelte: "svelte",
};

/** Longest run of backticks in `text` (the fence must be longer than any run inside the body). */
function longestBacktickRun(text: string): number {
  let longest = 0;
  let run = 0;
  for (const ch of text) {
    if (ch === "`") {
      run += 1;
      if (run > longest) longest = run;
    } else {
      run = 0;
    }
  }
  return longest;
}

/** Wrap `text` in a fenced code block so `AiMarkdown` renders it with the bundled Shiki. */
function fenced(text: string, lang: string): string {
  const fence = "`".repeat(Math.max(3, longestBacktickRun(text) + 1));
  const body = text.endsWith("\n") ? text : `${text}\n`;
  return `${fence}${lang}\n${body}${fence}`;
}

/**
 * Source / config files: highlighted by the same Shiki the chat already renders code blocks with.
 *
 * Nothing new is added to the bundle — the language grammars are already lazy chunks of the
 * streamdown code plugin; an unknown language simply degrades to plain text inside the block.
 */
function CodeViewer({ file }: { file: ViewerFile }) {
  if (file.text === null) return <Missing />;
  const lang = CODE_LANGUAGES[extensionOf(file.name)] ?? "text";
  return (
    <ScrollArea className={SCROLL} viewportClassName={SCROLL_PAD}>
      <TruncationNote file={file} />
      <AiMarkdown content={fenced(file.text, lang)} streaming={false} codeBlockMaxHeight="none" />
    </ScrollArea>
  );
}

/** JSON: pretty-print when it parses, otherwise highlight the raw text as-is. */
function JsonViewer({ file }: { file: ViewerFile }) {
  if (file.text === null) return <Missing />;
  let pretty = file.text;
  try {
    pretty = JSON.stringify(JSON.parse(file.text), null, 2);
  } catch {
    // Truncated file / JSON Lines / a syntax error: show what is actually there, invent nothing.
  }
  return (
    <ScrollArea className={SCROLL} viewportClassName={SCROLL_PAD}>
      <TruncationNote file={file} />
      <AiMarkdown content={fenced(pretty, "json")} streaming={false} codeBlockMaxHeight="none" />
    </ScrollArea>
  );
}

/** Rows shown for a delimited file; the rest is reported, not silently dropped. */
const MAX_TABLE_ROWS = 300;

/** Minimal RFC 4180 reader: quoted cells, doubled quotes, CRLF, and a custom delimiter. */
function parseDelimited(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index];
    if (quoted) {
      if (ch !== '"') {
        cell += ch;
      } else if (text[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else {
        quoted = false;
      }
      continue;
    }
    if (ch === '"') {
      quoted = true;
      continue;
    }
    if (ch === delimiter) {
      row.push(cell);
      cell = "";
      continue;
    }
    if (ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      continue;
    }
    if (ch !== "\r") cell += ch;
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

/** Escape a cell so its text stays inside one markdown table cell. */
function tableCell(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim();
}

/** Render rows as a markdown table so the shared table renderer draws it. */
function markdownTable(rows: string[][]): string {
  const columns = rows.reduce((max, row) => Math.max(max, row.length), 1);
  const line = (row: string[]) =>
    `| ${Array.from({ length: columns }, (_, index) => tableCell(row[index] ?? "")).join(" | ")} |`;
  const [header = [], ...body] = rows;
  const divider = `| ${Array.from({ length: columns }, () => "---").join(" | ")} |`;
  return [line(header), divider, ...body.map(line)].join("\n");
}

/** CSV / TSV: the first row is the header, the rest are capped and the cut is reported. */
function CsvViewer({ file }: { file: ViewerFile }) {
  if (file.text === null) return <Missing />;
  const delimiter = extensionOf(file.name) === "tsv" ? "\t" : ",";
  const rows = parseDelimited(file.text, delimiter);
  const shown = rows.slice(0, MAX_TABLE_ROWS + 1);
  if (shown.length < 2) return <PlainTextViewer file={file} />;
  const hidden = rows.length - shown.length;
  return (
    <ScrollArea className={SCROLL} viewportClassName={SCROLL_PAD}>
      <TruncationNote file={file} />
      {hidden > 0 && (
        <p className="mb-2 text-caption text-muted">
          共 {rows.length - 1} 行数据，这里只显示前 {MAX_TABLE_ROWS} 行。
        </p>
      )}
      <AiMarkdown content={markdownTable(shown)} streaming={false} />
    </ScrollArea>
  );
}

/** The floor: never declines, so a preview can always say *what* it could not show. */
function FallbackViewer({ file }: { file: ViewerFile }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
      <p className="text-body-sm text-ink">{file.name}</p>
      {file.mime && <p className="text-caption text-muted">{file.mime}</p>}
      <p className="text-caption text-muted">该格式无法在站内预览{file.url ? "，可下载后用本地应用打开" : ""}。</p>
    </div>
  );
}

/**
 * Built-in viewers, in no significant order (scores decide).
 *
 * A new medium is a new entry here — or, later, a viewer that comes from elsewhere (a language
 * grammar, a table viewer) and simply outbids these.
 */
export const FILE_VIEWERS: ViewerEntry[] = [
  { id: "image", score: (file) => (file.mime.startsWith("image/") ? IMAGE_SCORE : 0), component: ImageViewer },
  { id: "html", score: (file) => (file.mime === "text/html" ? 88 : 0), component: HtmlViewer },
  { id: "pdf", score: (file) => (file.mime === "application/pdf" ? 86 : 0), component: PdfViewer },
  { id: "video", score: (file) => (file.mime.startsWith("video/") ? 84 : 0), component: VideoViewer },
  { id: "audio", score: (file) => (file.mime.startsWith("audio/") ? 84 : 0), component: AudioViewer },
  {
    id: "markdown",
    score: (file) => (file.mime === "text/markdown" ? 70 : 0),
    component: MarkdownViewer,
  },
  {
    id: "json",
    score: (file) => (extensionOf(file.name) === "json" || file.mime === "application/json" ? 78 : 0),
    component: JsonViewer,
  },
  {
    id: "csv",
    score: (file) => (["csv", "tsv"].includes(extensionOf(file.name)) ? 78 : 0),
    component: CsvViewer,
  },
  {
    id: "code",
    score: (file) => (CODE_LANGUAGES[extensionOf(file.name)] ? 76 : 0),
    component: CodeViewer,
  },
  { id: "text", score: (file) => textScore(file.mime), component: PlainTextViewer },
  { id: "fallback", score: () => 1, component: FallbackViewer },
];

/** Add a viewer. Appended; the highest score still wins, so a later entry can outbid a built-in. */
export function registerFileViewer(entry: ViewerEntry): void {
  FILE_VIEWERS.push(entry);
}

/** The best viewer for this file, or the fallback when everything declines. */
export function pickViewer(file: ViewerFile): ViewerEntry {
  let best: ViewerEntry | null = null;
  let bestScore = 0;
  for (const entry of FILE_VIEWERS) {
    const value = entry.score(file);
    if (value > bestScore) {
      best = entry;
      bestScore = value;
    }
  }
  return best ?? { id: "fallback", score: () => 1, component: FallbackViewer };
}
