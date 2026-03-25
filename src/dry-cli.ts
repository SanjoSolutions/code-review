#!/usr/bin/env node

import { cwd } from "node:process";

import { parseDryReviewerArguments, runDryReview } from "./dry-reviewer.js";

async function main(): Promise<void> {
  const options = parseDryReviewerArguments(process.argv.slice(2), cwd());
  const report = await runDryReview(options);

  console.log(report.summary);
  console.log(`Report written to ${options.reportPath}`);

  if (report.findings.length === 0) {
    return;
  }

  console.log(`Found ${report.findings.length} DRY duplication hotspot(s).`);
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(message);
  process.exitCode = 1;
});
