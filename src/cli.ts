#!/usr/bin/env node

import { cwd } from "node:process";

import { parseReviewerArguments, runSrpReview } from "./reviewer.js";

async function main(): Promise<void> {
  const options = parseReviewerArguments(process.argv.slice(2), cwd());
  const report = await runSrpReview(options);

  console.log(report.summary);
  console.log(`Report written to ${options.reportPath}`);

  if (report.findings.length === 0) {
    return;
  }

  console.log(`Found ${report.findings.length} SRP violation(s).`);
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(message);
  process.exitCode = 1;
});
