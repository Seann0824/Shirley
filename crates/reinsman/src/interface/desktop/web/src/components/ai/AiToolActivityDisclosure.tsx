import { useState } from "react";
import { AlertCircle, BookOpen, Globe, ListChecks, LoaderCircle, Pencil, Search, Terminal, Wrench } from "lucide-react";
import type { AiToolExecution } from "@/types/ai";
import { TextDisclosure } from "./TextDisclosure";
import { ScrollArea } from "@/ui/scroll-area";
import { aggregateToolExecutions } from "./toolErrorUtils";
import { withRowKeys } from "@/lib/list-keys";

const TOOL_LABELS: Record<string, string> = {
  bash: "Run command",
  read: "Read file",
  // Legacy name remains displayable in persisted session history.
  read_file: "Read file",
  grep: "Grep files",
  read_skill_file: "Read skill file",
  edit: "Edit file",
  write: "Write file",
  web_search: "Search the web",
  todo: "Update tasks",
  activate_skill: "Activate skill",
  recall: "Search memory",
};

/** After the tool group is expanded, show concise activity rows; arguments and output expand on demand. */
export function AiToolActivityDisclosure({
  executions,
}: {
  executions: AiToolExecution[];
}) {
  if (executions.length === 0) return null;
  const running = executions.some((execution) => execution.status === "running");
  const labels = [...new Set(executions.map((execution) => TOOL_LABELS[execution.tool_name] || execution.tool_name))];
  const summary = `${labels.slice(0, 3).join(", ")}${labels.length > 3 ? " and more" : ""}`;
  const failures = executions.filter((execution) => execution.status === "error").length;

  return (
    <TextDisclosure
      defaultOpen
      leading={running ? <LoaderCircle className="shrink-0 animate-spin-soft" size={14} aria-hidden="true" /> : <ToolIcon execution={executions[0]} />}
      label={`${summary} · ${executions.length} items`}
      trailing={failures > 0 ? <span className="shrink-0 text-danger-ink">{failures} incomplete</span> : undefined}
      className="min-w-0"
      triggerClassName="max-w-full text-left"
      contentClassName="mt-2 flex min-w-0 flex-col gap-2"
    >
      {withRowKeys(aggregateToolExecutions(executions)).map(({ key: itemKey, row: item }) => {
        if (item.kind === "aggregated-error") {
          return (
            <TextDisclosure
              key={itemKey}
              label={`${item.executions.every((execution) => execution.tool_name === item.executions[0].tool_name) ? TOOL_LABELS[item.executions[0].tool_name] || "Tool call" : "Tool call"} · ${item.executions.length} incomplete`}
              leading={<AlertCircle size={14} className="shrink-0 text-danger-ink" aria-hidden="true" />}
              className="min-w-0"
              triggerClassName="max-w-full text-left"
              contentClassName="mt-2 flex min-w-0 flex-col gap-2 pl-5"
            >
              {withRowKeys(item.executions).map(({ key, row: execution }) => <ToolActivityRow key={key} execution={execution} />)}
            </TextDisclosure>
          );
        }
        const execution = item.execution;
        return <ToolActivityRow key={itemKey} execution={execution} />;
      })}
    </TextDisclosure>
  );
}

const READ_TOOLS = new Set(["read", "read_file", "read_skill_file"]);
/** Tools whose subject is a single workspace file, shown as "verb + file name". */
const FILE_WRITE_VERBS: Record<string, string> = { edit: "Edit", write: "Write" };

function fileBaseName(path: string): string {
  return path.replaceAll("\\", "/").split("/").findLast((segment) => segment.length > 0) ?? path;
}

function ToolIcon({ execution }: { execution: AiToolExecution }) {
  const iconClass = `shrink-0${execution.status === "running" ? " animate-spin-soft" : ""}${execution.status === "error" ? " text-danger-ink" : ""}`;
  if (execution.status === "error") return <AlertCircle size={14} aria-hidden="true" className={iconClass} />;
  if (execution.status === "running") return <LoaderCircle size={14} aria-hidden="true" className={iconClass} />;
  if (execution.tool_name === "bash") return <Terminal size={14} aria-hidden="true" className={iconClass} />;
  if (execution.tool_name === "web_search") return <Globe size={14} aria-hidden="true" className={iconClass} />;
  if (execution.tool_name === "grep") return <Search size={14} aria-hidden="true" className={iconClass} />;
  if (execution.tool_name === "todo") return <ListChecks size={14} aria-hidden="true" className={iconClass} />;
  if (READ_TOOLS.has(execution.tool_name)) return <BookOpen size={14} aria-hidden="true" className={iconClass} />;
  if (execution.tool_name in FILE_WRITE_VERBS) return <Pencil size={14} aria-hidden="true" className={iconClass} />;
  return <Wrench size={14} aria-hidden="true" className={iconClass} />;
}

function activityLabel(execution: AiToolExecution): string {
  const input = execution.input;
  const path = input?.path ?? input?.file_path;
  if (READ_TOOLS.has(execution.tool_name) && typeof path === "string") {
    return `Read ${fileBaseName(path)}`;
  }
  if (execution.tool_name in FILE_WRITE_VERBS && typeof path === "string") {
    return `${FILE_WRITE_VERBS[execution.tool_name]} ${fileBaseName(path)}`;
  }
  // Same "Verb + subject" shape as Read/Write, so the row reads as an action, not a bare tool id.
  if (execution.tool_name === "grep" && typeof input?.pattern === "string") {
    return `Grep ${input.pattern.replace(/\s+/g, " ").slice(0, 180)}`;
  }
  let detail: string | undefined;
  if (execution.tool_name === "bash" && typeof input?.command === "string") detail = input.command;
  if (execution.tool_name === "web_search") {
    const query = input?.query ?? input?.q;
    if (typeof query === "string") detail = query;
  }
  const label = TOOL_LABELS[execution.tool_name] || execution.tool_name;
  return typeof detail === "string" ? `${label}: ${detail.replace(/\s+/g, " ").slice(0, 180)}` : label;
}

/** Body of the output block: real output, a waiting hint, or an explicit empty marker. */
function outputText(execution: AiToolExecution, output: string): string {
  if (output) return displayOutput(output);
  if (execution.status === "running") return "Waiting for the tool to return...";
  return "No output saved for this record.";
}

function displayOutput(raw: string): string {
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "string" ? parsed : JSON.stringify(parsed, null, 2);
  } catch {
    return raw;
  }
}

function ToolActivityRow({ execution }: { execution: AiToolExecution }) {
  const [open, setOpen] = useState(false);
  const output = execution.error || execution.result_json || execution.summary;
  return (
    <TextDisclosure
      label={activityLabel(execution)}
      open={open}
      onOpenChange={setOpen}
      leading={<ToolIcon execution={execution} />}
      trailing={execution.status === "error" ? <span className="shrink-0 text-danger-ink">Incomplete</span> : undefined}
      className="min-w-0"
      triggerClassName="max-w-full text-left"
      contentClassName="mt-2 ml-5 min-w-0 rounded-control bg-inset p-3 text-caption"
    >
      {open && <>
      {execution.input && (
        <div className="mb-3">
          <p className="mb-1 text-muted">Arguments</p>
          <ScrollArea className="min-w-0" viewportClassName="max-h-48 overscroll-contain">
            <pre className="whitespace-pre-wrap break-words font-utility text-ink">{JSON.stringify(execution.input, null, 2)}</pre>
          </ScrollArea>
        </div>
      )}
      <p className="mb-1 text-muted">{execution.status === "error" ? "Error details" : "Output"}</p>
      <ScrollArea className="min-w-0" viewportClassName="max-h-80 overscroll-contain">
        <pre className="whitespace-pre-wrap break-words font-utility text-ink">{outputText(execution, output)}</pre>
      </ScrollArea>
      </>}
    </TextDisclosure>
  );
}
