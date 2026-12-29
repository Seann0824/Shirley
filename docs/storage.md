# Global application storage

All Reinsman runtime state lives under one global application directory:
`~/.reinsman` (an explicit home path, identical across platforms and interfaces).
The desktop app and the TUI share this single root; there is no per-interface split. Source workspaces no longer contain an active `.reinsman` directory.

```text
~/.reinsman/
  config.toml                  # shared provider, memory, compression and runtime settings
  model-providers.json         # host-local provider profiles and model lists (includes credentials)
  projects.json                # project registry
  memory/                      # personal / cross-project memory and vectors
  chat/                        # ordinary Chat working directory
  workspaces/<workspace-id>/
    workspace.json             # canonical source workspace path
    sessions/*.jsonl           # conversation logs
    sessions/*.title           # titles
    sessions/*.model.json      # provider/model binding, no credentials
    sessions/*.agents/         # subagent index and transcripts
    memory/                    # project memory and vectors
```

`crates/reinsman/src/infra/storage.rs` owns path resolution. The workspace id is UUID v5 over
the canonical path; identically named folders cannot collide, and opening a symlink to
the same workspace uses the same namespace. Source working directories and project
associations remain intact. Personal and project memory keep their semantic domains;
both are physically stored globally.

Settings use `defaults < global config < explicit environment overrides`. There is no
per-project configuration layer and nothing is imported any more: `/login` writes the
global config. Already loaded runtimes retain their current settings until recreated;
restart after a global configuration change to apply it everywhere.

**The one-time migration is gone.** Older builds moved `<workspace>/.reinsman`, the former
`<config_dir>/reinsman` root and the legacy single-file `session.jsonl` into this layout.
Those migrations have finished their job and were deleted: `~/.reinsman` is now used as it
is, with no legacy detection, no merge, no file lock and no `--migrate-data` path. A
workspace that still carries a `.reinsman/` directory is simply ignored.
