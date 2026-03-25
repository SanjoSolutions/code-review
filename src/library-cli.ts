#!/usr/bin/env node

import { cwd } from "node:process";

import { parseLibraryReviewerArguments, runLibraryReview } from "./library-reviewer.js";

async function main(): Promise<void> {
  const options = parseLibraryReviewerArguments(process.argv.slice(2), cwd());
  const report = await runLibraryReview(options);

  console.log(report.summary);
  console.log(`Report written to ${options.reportPath}`);

  if (report.findings.length === 0) {
    return;
  }

  console.log(
    `Found ${report.findings.length} library replacement opportunit${
      report.findings.length === 1 ? "y" : "ies"
    }.`
  );
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(message);
  process.exitCode = 1;
});
