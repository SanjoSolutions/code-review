# Codex Reviewers

This repository provides small Node and TypeScript command-line tools that use Codex CLI to review a project and produce fix-ready reports.

The current reviewers are:

- `pnpm review:srp` for Single Responsibility Principle violations
- `pnpm review:libraries` for places where a popular third-party library should replace a custom implementation
- `pnpm review:dry` for meaningful duplication that should be consolidated

Each reviewer asks Codex to inspect the target codebase, produce a structured review, and write a report that is easy to hand back to Codex for a follow-up fix pass.

## Install

```bash
pnpm install
```

## Usage

Run the SRP reviewer from the repository root:

```bash
pnpm review:srp -- --project /path/to/project
```

Run the library replacement reviewer:

```bash
pnpm review:libraries -- --project /path/to/project
```

Run the DRY reviewer:

```bash
pnpm review:dry -- --project /path/to/project
```

Optional flags:

- `--report /path/to/output.json` sets the saved report path.
- `pnpm review:srp` defaults to `srp-review-report.json`.
- `pnpm review:libraries` defaults to `library-review-report.json`.
- `pnpm review:dry` defaults to `dry-review-report.json`.
- `--model gpt-5` selects the Codex model used for the review.

The CLI prints a short summary to standard output and writes the full report to the JSON file.

## SRP Report Shape

The saved report contains:

- `summary`
- `findings[]`

Each finding includes:

- `title`
- `filePath`
- `startLine`
- `endLine`
- `responsibilities`
- `recommendation`
- `followUpPrompt`
- `suggestedFixCommand`

`suggestedFixCommand` is a ready-to-run `codex exec` command that targets the same project and uses the `followUpPrompt` from that finding.

## Library Report Shape

The library replacement report uses the same top-level shape:

- `summary`
- `findings[]`

Each finding includes:

- `title`
- `filePath`
- `startLine`
- `endLine`
- `currentImplementation`
- `candidateLibrary`
- `packageName`
- `recommendation`
- `followUpPrompt`
- `suggestedFixCommand`

The `followUpPrompt` and `suggestedFixCommand` are written so Codex can replace the custom implementation with the suggested library in a later pass.

## DRY Report Shape

The DRY report also uses the same top-level shape:

- `summary`
- `findings[]`

Each finding includes:

- `title`
- `duplicatedBehavior`
- `locations`
- `recommendation`
- `followUpPrompt`
- `suggestedFixCommand`

Each `locations` entry includes:

- `filePath`
- `startLine`
- `endLine`

The `followUpPrompt` and `suggestedFixCommand` are written so Codex can consolidate the repeated logic across all reported duplicate locations in a later pass.

## Running A Fix

After reviewing the report, copy the `suggestedFixCommand` from the finding you want to address and run it in a shell. It launches Codex against the same project path with a prompt that describes how to split the responsibilities.

If you want to re-run the fix later, use the same command again or edit the prompt in the report if the scope has changed.
