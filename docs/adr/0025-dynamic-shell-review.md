# ADR-0025: Dynamic shell review belongs to the host

Status: accepted for this implementation, following the owner's request to fix the repeated hook denial.

## Decision

The engineering matcher represents unsupported dynamic shell analysis as `review-required`, rather than treating dynamic syntax itself as a policy violation. Recognized Git restrictions still produce `denied` before the review fallback. Missing or invalid command input remains denied.

Claude PreToolUse maps pending review to `ask`. Cursor shell hooks map it to `ask`. The normalized CI adapter returns exit 3 and the structured review result; unresolved review never passes a required technical gate. A host without an interactive reviewer may block execution. An allowed matcher result continues to abstain from granting Claude permission.

The hook does not execute substitutions, certify their safety, or provide a complete shell parser. Approval remains with the host and applicable authority. Users and agents can avoid unnecessary dynamic analysis by using file-search tools or separate commands with literal paths.

## Ownership and verification

The implementation lives in agenthouse-hooks and is consumed through its content-pinned export. Regression tests cover the reported search, each vendor translation, non-passing CI review, policy denial precedence, malformed commands, and quoted heredoc literals. Native host UI behavior is documented by the vendors but is not certified by these fixture tests.

Host contracts: [Claude PreToolUse decision control](https://code.claude.com/docs/en/hooks#pretooluse-decision-control) and [Cursor shell hooks](https://cursor.com/docs/hooks).

## Amendment: configurable mode

Status: proposed, following [issue #7](https://github.com/agenthouse-org/agentic-engineering/issues/7). Teams reported constant review prompts for read-only substitutions such as `$(git ls-files)`; the only escape, removing the hooks, also dropped the Git guards.

`hooks.dynamicShell.mode` keeps `ask` as the default and adds `allow-readonly`, `host` and `deny`.

- **`allow-readonly`** stops requesting review only when every expansion is a side-effect-free parameter form, or a pipeline of commands from a read-only word-prefix list (default, or `hooks.dynamicShell.readOnly`) without options that write or run programs. Everything else still requests review.
- **`host`** delegates expansion review to the host's permission rules, for hosts that review commands themselves.
- **`deny`** suits noninteractive runs that should fail fast.

A passing result remains an abstention in every mode, so the host keeps the approval of the whole command. Git denials keep precedence, and a force push to an expanded target is denied when protected branches are configured. An inherited mandatory `hooks` rule can lock the mode. The review message names the setting, so users know it is configurable.

Evidence from one team (about a month of Claude transcripts, about 400 review prompts) was that every prompt was approved. Widening the read-only rules addresses about half of them. `host` addresses all of them where the host reviews commands itself.
