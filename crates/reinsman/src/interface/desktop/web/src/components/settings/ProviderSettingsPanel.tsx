import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Download, LoaderCircle, Plus, RefreshCw, Trash2 } from "lucide-react";
import { agentBridge } from "@/lib/bridge";
import {
  emptyModel,
  emptyProvider,
  type ModelDefinition,
  type ProviderDefinition,
  type ProviderProtocol,
  type ProviderRegistry,
  type ProviderView,
} from "@/lib/model-providers";
import { Button } from "@/ui/button";
import { Checkbox } from "@/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/ui/collapsible";
import { Dialog } from "@/ui/dialog";
import { Input } from "@/ui/input";
import { ScrollArea } from "@/ui/scroll-area";
import { Select } from "@/ui/select";
import { Textarea } from "@/ui/textarea";
import { withRowKeys } from "@/lib/list-keys";
import { cn } from "@/ui/utils";

const PROTOCOL_OPTIONS: { value: ProviderProtocol; label: string }[] = [
  { value: "chat_completions", label: "Chat Completions" },
  { value: "responses", label: "Responses" },
  { value: "anthropic_messages", label: "Anthropic Messages" },
];

const TOOL_MODE_OPTIONS: { value: ModelDefinition["tool_mode"]; label: string }[] = [
  { value: "native", label: "Native tool calls" },
  { value: "content", label: "Text tool calls" },
];

const EFFORT_OPTIONS: { value: NonNullable<ModelDefinition["reasoning_effort"]> | ""; label: string }[] = [
  { value: "", label: "Unspecified" },
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
];

const SCOPE_LABEL: Record<string, string> = {
  local: "This machine",
  demo: "Demo mode: config is not written locally and no real model is called",
};

/** A field caption above a control, so every label in this page is the same shape. */
function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <label className="block text-body-sm text-ink">
      {label}
      <span className="mt-1 block">{children}</span>
      {hint ? <span className="mt-1 block text-caption text-muted">{hint}</span> : null}
    </label>
  );
}

function draftOf(provider: ProviderView): ProviderDefinition {
  const { has_api_key: _, ...draft } = provider;
  return { ...structuredClone(draft), api_key: null };
}

type Loaded = { registry: ProviderRegistry; scope: string; provider: ProviderDefinition; extraBody: string };

/**
 * Read the provider registry from the bridge and pick the provider to edit.
 *
 * Module-level on purpose: the effect below depends on it, so it must not close over component
 * state (a fresh function identity per render would re-trigger the effect forever).
 */
async function loadRegistry(keepId: string): Promise<Loaded> {
  const bridge = await agentBridge();
  const next = await bridge.providers.get();
  const provider = next.providers.find((item) => item.id === keepId) ?? next.providers[0];
  const draft = provider ? draftOf(provider) : emptyProvider();
  return {
    registry: next,
    scope: SCOPE_LABEL[bridge.capabilities().configurationScope] ?? "",
    provider: draft,
    extraBody: draft.extra_body ? JSON.stringify(draft.extra_body, null, 2) : "",
  };
}

/**
 * Provider / model configuration, embedded inside the unified Settings dialog.
 *
 * Same logic as the former standalone ProviderManager dialog (CRUD + model list +
 * fetch-from-endpoint + import legacy), rendered as a full-width settings page rather
 * than a nested modal. On save it dispatches `model-providers-updated` so the composer's
 * model selector refreshes.
 */
export function ProviderSettingsPanel() {
  const confirmId = useId();
  const [registry, setRegistry] = useState<ProviderRegistry | null>(null);
  const [draft, setDraft] = useState<ProviderDefinition>(emptyProvider);
  const [key, setKey] = useState("");
  const [clearKey, setClearKey] = useState(false);
  const [makeDefault, setMakeDefault] = useState(false);
  const [extraBody, setExtraBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [scope, setScope] = useState("");
  const [fetched, setFetched] = useState<ModelDefinition[]>([]);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const loaded = useRef(false);
  const saved = registry?.providers.find((provider) => provider.id === draft.id);
  const currentDefault = !!registry?.default_selection?.startsWith(`provider:${draft.id}:`);
  const routeChanged =
    saved &&
    (saved.base_url !== draft.base_url.trim().replace(/\/+$/, "") || saved.protocol !== draft.protocol);

  const edit = (provider: ProviderDefinition, state: ProviderRegistry | null = registry) => {
    setDraft(structuredClone(provider));
    setKey("");
    setClearKey(false);
    setError("");
    setNotice("");
    setExtraBody(provider.extra_body ? JSON.stringify(provider.extra_body, null, 2) : "");
    setMakeDefault(
      !state?.default_selection || !!state.default_selection.startsWith(`provider:${provider.id}:`),
    );
    setFetched([]);
    setChosen(new Set());
  };

  const applyLoaded = useCallback((payload: Loaded) => {
    setScope(payload.scope);
    setRegistry(payload.registry);
    setDraft(structuredClone(payload.provider));
    setKey("");
    setClearKey(false);
    setError("");
    setNotice("");
    setExtraBody(payload.extraBody);
    setMakeDefault(
      !payload.registry.default_selection ||
        !!payload.registry.default_selection.startsWith(`provider:${payload.provider.id}:`),
    );
    setFetched([]);
    setChosen(new Set());
  }, []);

  const keepId = draft.id;
  const reload = useCallback(async () => {
    setBusy(true);
    setError("");
    try {
      applyLoaded(await loadRegistry(keepId));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }, [applyLoaded, keepId]);

  useEffect(() => {
    if (loaded.current) return;
    loaded.current = true;
    void reload();
  }, [reload]);

  const inputProvider = () => ({
    ...draft,
    api_key: key || null,
    extra_body: extraBody.trim() ? (JSON.parse(extraBody) as Record<string, unknown>) : null,
  });
  const changed = (next: ProviderRegistry) => {
    setRegistry(next);
    window.dispatchEvent(new CustomEvent("model-providers-updated"));
  };
  const save = async () => {
    if (!registry) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const next = await (await agentBridge()).providers.save({
        revision: registry.revision,
        provider: inputProvider(),
        clear_api_key: clearKey,
        set_default: makeDefault,
      });
      changed(next);
      const provider = next.providers.find((item) => item.id === draft.id);
      if (!provider) throw new Error("The saved provider is missing from the registry.");
      edit(draftOf(provider), next);
      setNotice(
        "Saved. Existing chats keep their current connection; apply it by picking it in the model list — new chats use the default model.",
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!registry || !saved) return;
    setConfirming(false);
    setBusy(true);
    setError("");
    try {
      const next = await (await agentBridge()).providers.delete(registry.revision, saved.id);
      changed(next);
      edit(next.providers[0] ? draftOf(next.providers[0]) : emptyProvider(), next);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  const importLegacy = async () => {
    if (!registry) return;
    setBusy(true);
    setError("");
    try {
      const next = await (await agentBridge()).providers.importLegacy(registry.revision);
      changed(next);
      const imported = next.providers[next.providers.length - 1];
      if (!imported) throw new Error("Import returned no provider.");
      edit(draftOf(imported), next);
      setNotice(
        "Imported the current connection and default model. You can keep adding models manually or fetch them from the endpoint.",
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  const fetchModels = async () => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const entries = await (await agentBridge()).providers.fetchModels(inputProvider(), clearKey);
      setFetched(entries);
      setChosen(new Set());
      if (!entries.length) setNotice("The endpoint returned no models; please add them manually.");
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  const updateModel = (index: number, patch: Partial<ModelDefinition>) =>
    setDraft((old) => {
      const models = old.models.map((model, i) => (i === index ? { ...model, ...patch } : model));
      const renamed = patch.id !== undefined && old.default_model === old.models[index].id;
      return { ...old, models, default_model: renamed ? patch.id ?? "" : old.default_model };
    });
  const addFetched = () => {
    const additions = fetched.filter(
      (model) => chosen.has(model.id) && !draft.models.some((old) => old.id === model.id),
    );
    setDraft((old) => {
      const models = [...old.models.filter((model) => model.id.trim()), ...additions];
      return { ...old, models, default_model: old.default_model || models[0]?.id || "" };
    });
    setFetched([]);
    setChosen(new Set());
  };
  const dropModel = (index: number) =>
    setDraft((old) => {
      const models = old.models.filter((_, i) => i !== index);
      const dropped = old.models[index].id;
      return {
        ...old,
        models,
        default_model: old.default_model === dropped ? models[0]?.id || "" : old.default_model,
      };
    });
  const toggleChosen = (id: string, next: boolean) =>
    setChosen((old) => {
      const copy = new Set(old);
      if (next) copy.add(id);
      else copy.delete(id);
      return copy;
    });

  return (
    <div className="flex min-h-0 flex-col gap-4">
      <p className="text-label text-muted">
        {scope} · Connection and keys are stored on the current runtime
      </p>
      <div className="grid gap-4 lg:grid-cols-[13rem_minmax(0,1fr)]">
        <aside className="flex flex-col gap-2">
          <Button size="sm" className="w-full" disabled={busy} onClick={() => edit(emptyProvider())}>
            <Plus />
            Add provider
          </Button>
          <ScrollArea
            orientation="both"
            className="min-w-0"
            viewportClassName="overscroll-contain [&>div]:!flex [&>div]:!gap-1 lg:[&>div]:!flex-col"
          >
            {registry?.providers.map((provider) => (
              <Button
                key={provider.id}
                variant="ghost"
                disabled={busy}
                onClick={() => edit(draftOf(provider))}
                className={cn(
                  "h-auto min-w-28 flex-col items-start justify-start gap-0 px-3 py-2 text-left text-body-sm",
                  provider.id === draft.id && "bg-selected",
                )}
              >
                <span className="block max-w-full truncate">{provider.name}</span>
                {registry.default_selection?.startsWith(`provider:${provider.id}:`) && (
                  <span className="text-caption text-muted">New chat default</span>
                )}
              </Button>
            ))}
          </ScrollArea>
          <Button
            size="sm"
            variant="ghost"
            className="w-full"
            disabled={busy || !registry}
            onClick={() => void importLegacy()}
          >
            Import existing connection
          </Button>
        </aside>
        <form
          className="min-w-0 space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <div className="grid grid-cols-2 gap-3">
            <Field label="Provider name">
              <Input
                required
                disabled={busy}
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            </Field>
            <Field label="Protocol">
              <Select<ProviderProtocol>
                className="w-full max-w-none"
                label="Protocol"
                disabled={busy}
                value={draft.protocol}
                onChange={(next) => setDraft({ ...draft, protocol: next })}
                options={PROTOCOL_OPTIONS}
              />
            </Field>
          </div>
          <Field
            label="Endpoint"
            hint="Accepts a service root, /v1, or a full endpoint URL."
          >
            <Input
              type="url"
              required
              disabled={busy}
              placeholder="https://api.example.com/v1"
              value={draft.base_url}
              onChange={(e) => setDraft({ ...draft, base_url: e.target.value })}
            />
          </Field>
          <Field label="API Key">
            <Input
              type="password"
              autoComplete="new-password"
              disabled={busy || clearKey}
              placeholder={
                saved?.has_api_key && !routeChanged
                  ? "Saved; leave blank to keep the current key"
                  : "Leave blank for local services without auth"
              }
              value={key}
              onChange={(e) => setKey(e.target.value)}
            />
          </Field>
          {saved?.has_api_key && (
            <Checkbox
              disabled={busy}
              checked={clearKey}
              onChange={setClearKey}
              className="text-caption text-muted"
            >
              Clear the saved key
            </Checkbox>
          )}
          {routeChanged && saved?.has_api_key && !key && !clearKey && (
            <p className="text-caption text-muted">
              Endpoint or protocol changed, so the old key is not reused; re-enter it if authentication
              is required.
            </p>
          )}
          <Collapsible>
            <CollapsibleTrigger asChild>
              <Button variant="ghost" size="xs" className="text-muted">
                Advanced connection settings
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent className="mt-3 space-y-3">
              <Field label="Model list URL (optional)">
                <Input
                  type="url"
                  disabled={busy}
                  placeholder="Leave blank to derive /models automatically"
                  value={draft.models_url || ""}
                  onChange={(e) => setDraft({ ...draft, models_url: e.target.value || null })}
                />
              </Field>
              <Field label="Extra request body (JSON object, optional)">
                <Textarea
                  className="min-h-24 font-mono"
                  disabled={busy}
                  placeholder='{"enable_thinking": false}'
                  value={extraBody}
                  onChange={(e) => setExtraBody(e.target.value)}
                />
              </Field>
            </CollapsibleContent>
          </Collapsible>
          <section className="border-t border-line pt-3" aria-label="Provider model list">
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <h3 className="mr-auto text-body-sm font-medium">Models</h3>
              <Button
                size="sm"
                disabled={busy}
                onClick={() => setDraft((old) => ({ ...old, models: [...old.models, emptyModel()] }))}
              >
                <Plus />
                Add manually
              </Button>
              <Button size="sm" disabled={busy || !draft.base_url} onClick={() => void fetchModels()}>
                <Download />
                Fetch from endpoint
              </Button>
            </div>
            {fetched.length > 0 && (
              <div className="mb-3 rounded-control border border-line p-3">
                <p className="mb-2 text-caption text-muted">
                  Select the models to add. Fetching the list only checks the list endpoint; it does not
                  verify model inference.
                </p>
                <ScrollArea viewportClassName="max-h-44 overscroll-contain">
                  {fetched.map((model) => (
                    <Checkbox
                      key={model.id}
                      className="py-1"
                      checked={chosen.has(model.id)}
                      disabled={draft.models.some((old) => old.id === model.id)}
                      onChange={(next) => toggleChosen(model.id, next)}
                    >
                      <span className="break-all">{model.name || model.id}</span>
                    </Checkbox>
                  ))}
                </ScrollArea>
                <Button
                  size="sm"
                  className="mt-2"
                  disabled={!chosen.size}
                  onClick={addFetched}
                >
                  Add selected models
                </Button>
              </div>
            )}
            <div className="space-y-3">
              {withRowKeys(draft.models).map(({ key: rowKey, row: model }, index) => (
                <div key={rowKey} className="rounded-control border border-line p-3">
                  <div className="flex items-start gap-2">
                    <div className="grid min-w-0 flex-1 grid-cols-2 gap-2">
                      <Field label="Model ID">
                        <Input
                          required
                          disabled={busy}
                          placeholder="Model ID used in actual requests"
                          value={model.id}
                          onChange={(e) => updateModel(index, { id: e.target.value })}
                        />
                      </Field>
                      <Field label="Display name">
                        <Input
                          disabled={busy}
                          placeholder="Uses the model ID when blank"
                          value={model.name}
                          onChange={(e) => updateModel(index, { name: e.target.value })}
                        />
                      </Field>
                    </div>
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={`Remove model ${model.id || index + 1}`}
                      disabled={busy}
                      className="mt-6 text-muted hover:text-danger-ink"
                      onClick={() => dropModel(index)}
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </div>
                  <Collapsible className="mt-2">
                    <CollapsibleTrigger asChild>
                      <Button variant="ghost" size="xs" className="text-caption text-muted">
                        Capabilities · context {model.context_window_tokens.toLocaleString()}
                      </Button>
                    </CollapsibleTrigger>
                    <CollapsibleContent className="mt-2 grid grid-cols-2 gap-3">
                      <Field label="Context length">
                        <Input
                          type="number"
                          min="1"
                          max="4294967295"
                          step="1"
                          required
                          disabled={busy}
                          value={model.context_window_tokens || ""}
                          onChange={(e) =>
                            updateModel(index, { context_window_tokens: Number(e.target.value) })
                          }
                        />
                      </Field>
                      <Field label="Tool calling">
                        <Select<ModelDefinition["tool_mode"]>
                          className="w-full max-w-none"
                          label="Tool calling"
                          disabled={busy}
                          value={model.tool_mode}
                          onChange={(next) => updateModel(index, { tool_mode: next })}
                          options={TOOL_MODE_OPTIONS}
                        />
                      </Field>
                      <Checkbox
                        disabled={busy}
                        checked={model.thinking}
                        onChange={(next) => updateModel(index, { thinking: next })}
                      >
                        Enable thinking
                      </Checkbox>
                      <Field label="Reasoning effort">
                        <Select<NonNullable<ModelDefinition["reasoning_effort"]> | "">
                          className="w-full max-w-none"
                          label="Reasoning effort"
                          disabled={busy}
                          value={model.reasoning_effort || ""}
                          onChange={(next) =>
                            updateModel(index, { reasoning_effort: next === "" ? null : next })
                          }
                          options={EFFORT_OPTIONS}
                        />
                      </Field>
                    </CollapsibleContent>
                  </Collapsible>
                </div>
              ))}
            </div>
          </section>
          <Field label="Provider default model">
            <Select<string>
              className="w-full max-w-none"
              label="Provider default model"
              disabled={busy}
              value={draft.default_model}
              onChange={(next) => setDraft({ ...draft, default_model: next })}
              placeholder="Select…"
              options={draft.models
                .filter((model) => model.id.trim())
                .map((model) => ({ value: model.id, label: model.name || model.id }))}
            />
          </Field>
          <Checkbox disabled={busy || currentDefault} checked={makeDefault} onChange={setMakeDefault}>
            {currentDefault
              ? "Currently the new-chat default; change it in another provider"
              : "Set as the default provider and model for new chats"}
          </Checkbox>
          {error && (
            <p role="alert" className="text-body-sm break-words text-danger-ink">
              {error}
            </p>
          )}
          {notice && (
            <p role="status" className="text-body-sm text-muted">
              {notice}
            </p>
          )}
          <footer className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
            <Button type="submit" variant="primary" size="sm" disabled={busy || !registry}>
              {busy ? <LoaderCircle className="animate-spin-soft" /> : null}
              Save config
            </Button>
            <Button size="sm" disabled={busy} onClick={() => void reload()}>
              <RefreshCw />
              Reload
            </Button>
            {saved && (
              <Button
                size="sm"
                variant="danger"
                className="ml-auto"
                disabled={busy}
                onClick={() => setConfirming(true)}
              >
                <Trash2 />
                Delete provider
              </Button>
            )}
          </footer>
        </form>
      </div>

      <Dialog
        open={confirming}
        onClose={() => setConfirming(false)}
        labelledBy={confirmId}
        className="w-[min(26rem,calc(100vw-1.5rem))]"
      >
        <div className="flex flex-col gap-3 p-5">
          <h2 id={confirmId} className="text-body font-medium">
            Delete provider
          </h2>
          <p className="text-body-sm text-muted">
            Delete “{saved?.name}”? Chats using it will need to pick a model again.
          </p>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
            <Button size="sm" variant="danger" onClick={() => void remove()}>
              Delete provider
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
