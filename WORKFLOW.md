# WORKFLOW.md — One Task, One Session, One Commit

This four-step protocol is mandatory for every change. Do not skip, reorder,
or merge steps. A task is complete only after all four exits are recorded.

## 1. PLAN — no code before the plan
Write a short plan in the chat:
- **Goal:** one verifiable outcome.
- **Files (2–4):** exact paths to read/edit.
- **Invariants affected:** names from `AGENTS.md` §4, or "none".
- **Acceptance check:** how the gatekeeper will prove success.
- **Out of scope:** adjacent work that must not leak into this task.

Do not edit before the plan is visible. If investigation is required, name the
files and line ranges to inspect.

## 2. ISOLATED PATCH — smallest honest diff
- Make the minimal targeted changes; preserve unrelated behavior and formatting.
- You may not rewrite a working file wholesale, mass-reformat it, or leave stubs:
  no `TODO`, `FIXME`, empty blocks, commented-out code, or fake tests.
- Do not weaken or delete tests just to make the gate pass.
- If the patch needs files outside PLAN, stop and re-plan first.
- Keep one task's changes coherent enough for a single review and a single commit.

## 3. GATEKEEPER — Rust-only verification
From the repository root run:

```bash
cargo run --quiet --manifest-path tools/xtask/Cargo.toml -- verify
```

The gate checks tests, unfinished markers, forbidden scripts, and the
`AGENTS.md` budget. On any failure, fix it inside the planned scope or revert
the patch. Do not answer the user while a gate is red, and never circumvent the
check with `--no-verify`, skip flags, or silenced errors.

## 4. CHECKPOINT — atomic commit and history
1. Append 2–3 lines to `docs/HISTORY.md`: what changed, how it was verified,
   and any gotcha. Append only; do not read or rewrite the archive.
2. Review `git diff --check` and `git status --short`; ensure no generated,
   unrelated, or secret files are staged.
3. Create exactly one atomic commit:

```bash
git add -- <planned files> docs/HISTORY.md
git commit -m "<area>: <imperative summary>"
```

4. Confirm `git status --short` is clean and report the commit hash.

If the gate cannot pass before the turn ends, revert the patch and report the
blocker. Never commit a broken state or open a second "fixup" commit in the same
task.

## 5. SUBAGENTS — parallel work without collisions

Delegate independent subtasks to subagents instead of growing one context.
The serial steps 1–4 still apply to the final result; this section governs how
work is split, not whether the protocol is followed.

1. **Zero File Overlap.** Assign each worker an exclusive set of files or one
   directory (`worker 1 → core/`, `worker 2 → ui/`). Never give two subagents
   the same file: a shared file is a merge conflict by construction. The
   orchestrator owns every shared file (manifests, configs, this workflow) and
   applies worker proposals itself.
2. **Thin context.** Pass a subagent only its subtask and the 1–2 target files,
   never the transcript of the whole session. If a subagent needs the plan, it
   re-reads the 2–4 PLAN paths instead of inheriting the conversation.
3. **Reviewer subagent.** Before the final commit of a non-trivial task, run a
   read-only reviewer over `git diff`: missing stubs, leaked secrets or debug
   output, dead code, weakened tests, and any break of `AGENTS.md` §4. Its
   findings block the commit until fixed or explicitly waived by the user.
4. **Integration.** The orchestrator reviews the merged diff, resolves the
   files no subagent owned, and runs the gatekeeper once on the integrated tree.
   Subagents never commit; exactly one commit closes the task (§4).

Parallelism is allowed only between genuinely independent subtasks. When two
candidates touch the same invariant or file, run them sequentially.

## Final response (<=5 lines)
- What changed (files).
- Gatekeeper result.
- Commit hash.
- Blocker or follow-up, only if one exists.
