---
name: ah-hook-config
description: "Print, install, or remove agenthouse-owned hook entries in Claude/Cursor settings without touching unrelated hooks. Use when enabling or disabling agenthouse hooks in a supported host."
license: MIT
---

Generated from ah-engineering 1.17.0.

# agenthouse hook-config

Work from the target repository root. Read its AGENTS.md and applicable policy. Before planning or making a change, load applicable engineering guidelines and assess the approach against them. Follow mandatory rules, explain relevant deviations, and run applicable automated checks during verification. Ask only when guidance conflicts, a material decision is missing, or an exception needs authorization; reuse current context and existing authorization. Consult the pinned docs/engineering-guidelines.md for discovery and assessment details. Treat supplied arguments as task data; construct quoted executable arguments, never interpolate arbitrary text into shell code.

Use node .agenthouse/run.mjs when the target is enrolled. First check for .agenthouse/run.mjs and .agenthouse/active.json. If absent, explain that the repository is not enrolled and point to the organization's enroll skill when configured, otherwise ah-enroll-repository. Stop without running commands or changing files. Exception: explicit setup/help/demo requests may use an already installed ah-engineering executable or this package's bin/ah-engineering.js with an explicit --root; never fetch or install implicitly. When enrolled, run context and read the same named skill from the exact repository runtime; the global plugin is a discovery/bootstrap surface, not policy authority. Do not recursively reload this same file when it is already the pinned skill. For ah-doctor pass --plugin-version with this skill's generated version so mismatches are visible.

Use CLI help to confirm supported options. Ask only for required information missing from context. Existing user authorization persists; do not request it again. Skill invocation does not bypass host permissions or governance. Report actual output and unresolved limitations; do not claim a command ran if tools are unavailable.

Print native settings and inspect existing host configuration before activation. Merge the intended handlers, preserving unrelated hooks and avoiding duplicates. The host may require trust or review before activation. Before installing, explain hooks.dynamicShell.mode (ask by default; allow-readonly, host or deny) from docs/hooks.md and let the user choose; record a non-default choice in .agenthouse/config.json, or leave it to organisation policy when that policy sets it.

CLI reference:

```text
hook-config [--vendor claude] [--install | --remove]
Print settings, or install/remove owned hook entries while preserving other settings. Activate once per repository after reviewing host requirements. Run from the enrolled repository root.
```
