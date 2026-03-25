import { dirname, isAbsolute, join, resolve } from "node:path";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";

export type DryReviewerOptions = {
  projectPath: string;
  reportPath: string;
  model?: string;
};

export type StructuredDryLocation = {
  filePath: string;
  startLine: number;
  endLine: number;
};

export type StructuredDryFinding = {
  title: string;
  duplicatedBehavior: string;
  locations: StructuredDryLocation[];
  recommendation: string;
  followUpPrompt: string;
};

export type StructuredDryReport = {
  summary: string;
  findings: StructuredDryFinding[];
};

export type PersistedDryFinding = StructuredDryFinding & {
  suggestedFixCommand: string;
};

export type PersistedDryReport = {
  summary: string;
  findings: PersistedDryFinding[];
};

type CodexCommandBuildOptions = {
  projectPath: string;
  schemaPath: string;
  responsePath: string;
  model?: string;
};

type ExecuteCodexReviewInput = {
  argumentsList: string[];
  prompt: string;
};

type ExecuteCodexReviewResult = {
  exitCode: number;
  responseBody?: string;
  standardError?: string;
};

type RunDryReviewDependencies = {
  executeCodexReview?: (
    input: ExecuteCodexReviewInput
  ) => ExecuteCodexReviewResult | Promise<ExecuteCodexReviewResult>;
};

const structuredDryReviewSchema = {
  type: "object",
  additionalProperties: false,
  required: ["summary", "findings"],
  properties: {
    summary: {
      type: "string",
      minLength: 1
    },
    findings: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "title",
          "duplicatedBehavior",
          "locations",
          "recommendation",
          "followUpPrompt"
        ],
        properties: {
          title: {
            type: "string",
            minLength: 1
          },
          duplicatedBehavior: {
            type: "string",
            minLength: 1
          },
          locations: {
            type: "array",
            minItems: 2,
            items: {
              type: "object",
              additionalProperties: false,
              required: ["filePath", "startLine", "endLine"],
              properties: {
                filePath: {
                  type: "string",
                  minLength: 1
                },
                startLine: {
                  type: "integer",
                  minimum: 1
                },
                endLine: {
                  type: "integer",
                  minimum: 1
                }
              }
            }
          },
          recommendation: {
            type: "string",
            minLength: 1
          },
          followUpPrompt: {
            type: "string",
            minLength: 1
          }
        }
      }
    }
  }
} as const;

export function parseDryReviewerArguments(
  argumentsList: string[],
  currentWorkingDirectory: string
): DryReviewerOptions {
  let projectPath = currentWorkingDirectory;
  let reportPath = join(currentWorkingDirectory, "dry-review-report.json");
  let model: string | undefined;

  for (let index = 0; index < argumentsList.length; index += 1) {
    const argument = argumentsList[index];

    if (argument === "--") {
      continue;
    }

    if (argument === "--project") {
      const value = argumentsList[index + 1];
      if (!value) {
        throw new Error("Missing value for --project");
      }
      projectPath = resolve(currentWorkingDirectory, value);
      index += 1;
      continue;
    }

    if (argument === "--report") {
      const value = argumentsList[index + 1];
      if (!value) {
        throw new Error("Missing value for --report");
      }
      reportPath = resolve(currentWorkingDirectory, value);
      index += 1;
      continue;
    }

    if (argument === "--model") {
      const value = argumentsList[index + 1];
      if (!value) {
        throw new Error("Missing value for --model");
      }
      model = value;
      index += 1;
      continue;
    }

    throw new Error(`Unknown argument: ${argument}`);
  }

  return {
    projectPath,
    reportPath,
    model
  };
}

export function buildDryReviewPrompt(projectPath: string): string {
  return [
    `Review the project at ${projectPath} for violations of the Don't Repeat Yourself principle.`,
    "Inspect the codebase and report only meaningful duplication that should be consolidated.",
    "Ignore tiny repeated literals, acceptable repetition, and domain-specific duplication that should remain separate.",
    "Return JSON only and match the supplied schema exactly.",
    "For each finding include:",
    "- a title",
    "- a concise description of the duplicatedBehavior",
    "- locations with at least two duplicate code ranges using absolute file path values",
    "- a concise recommendation",
    "- a followUpPrompt that a later Codex CLI run can use directly to remove the duplication",
    "The followUpPrompt must mention the duplicate locations and explain what shared helper, module, service, or component should replace the repeated code.",
    "If you are unsure whether the code is materially duplicated, omit the finding.",
    "If there are no meaningful DRY violations, return an empty findings array and explain that in the summary."
  ].join("\n");
}

export function buildDryCodexCommandArguments(
  options: CodexCommandBuildOptions
): string[] {
  const argumentsList = [
    "exec",
    "--skip-git-repo-check",
    "--cd",
    options.projectPath,
    "--output-schema",
    options.schemaPath,
    "--output-last-message",
    options.responsePath
  ];

  if (options.model) {
    argumentsList.push("--model", options.model);
  }

  argumentsList.push("-");

  return argumentsList;
}

export function readStructuredDryReport(responseBody: string): StructuredDryReport {
  const parsed = JSON.parse(responseBody) as unknown;

  if (!isRecord(parsed)) {
    throw new Error("The structured DRY report must be an object.");
  }

  const summary = parsed.summary;
  const findings = parsed.findings;

  if (typeof summary !== "string" || summary.length === 0) {
    throw new Error("The structured DRY report must include a summary.");
  }

  if (!Array.isArray(findings)) {
    throw new Error("The structured DRY report must include a findings array.");
  }

  return {
    summary,
    findings: findings.map((finding) => readStructuredDryFinding(finding))
  };
}

export async function runDryReview(
  options: DryReviewerOptions,
  dependencies: RunDryReviewDependencies = {}
): Promise<PersistedDryReport> {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "codex-dry-review-"));
  const schemaPath = join(temporaryDirectory, "dry-review-schema.json");
  const responsePath = join(temporaryDirectory, "dry-review-response.json");

  mkdirSync(dirname(options.reportPath), { recursive: true });
  writeFileSync(schemaPath, JSON.stringify(structuredDryReviewSchema, null, 2), "utf8");

  const executeCodexReview =
    dependencies.executeCodexReview ?? defaultExecuteCodexReview;
  const executionResult = await executeCodexReview({
    argumentsList: buildDryCodexCommandArguments({
      projectPath: options.projectPath,
      schemaPath,
      responsePath,
      model: options.model
    }),
    prompt: buildDryReviewPrompt(options.projectPath)
  });

  try {
    if (executionResult.exitCode !== 0) {
      throw new Error(
        executionResult.standardError ||
          `Codex DRY review failed with exit code ${executionResult.exitCode}.`
      );
    }

    const responseBody =
      executionResult.responseBody ?? readFileSync(responsePath, "utf8");
    const report = readStructuredDryReport(responseBody);
    const persistedReport = createPersistedDryReport(report, options);

    writeFileSync(options.reportPath, JSON.stringify(persistedReport, null, 2), "utf8");

    return persistedReport;
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

function createPersistedDryReport(
  report: StructuredDryReport,
  options: DryReviewerOptions
): PersistedDryReport {
  return {
    summary: report.summary,
    findings: report.findings.map((finding) => ({
      ...finding,
      suggestedFixCommand: buildSuggestedFixCommand(finding, options)
    }))
  };
}

function buildSuggestedFixCommand(
  finding: StructuredDryFinding,
  options: DryReviewerOptions
): string {
  const commandParts = ["codex", "exec", "--skip-git-repo-check", "--cd"];
  const duplicateScope = finding.locations
    .map((location) => `${location.filePath}:${location.startLine}-${location.endLine}`)
    .join(", ");
  const followUpPrompt = [
    finding.followUpPrompt,
    `Focus on consolidating these duplicate ranges: ${duplicateScope}.`
  ].join(" ");

  commandParts.push(shellQuote(options.projectPath));

  if (options.model) {
    commandParts.push("--model", shellQuote(options.model));
  }

  commandParts.push(shellQuote(followUpPrompt));

  return commandParts.join(" ");
}

function readStructuredDryFinding(value: unknown): StructuredDryFinding {
  if (!isRecord(value)) {
    throw new Error("Each DRY finding must be an object.");
  }

  const title = value.title;
  const duplicatedBehavior = value.duplicatedBehavior;
  const locations = value.locations;
  const recommendation = value.recommendation;
  const followUpPrompt = value.followUpPrompt;

  if (typeof title !== "string" || title.length === 0) {
    throw new Error("Each DRY finding must include a title.");
  }

  if (typeof duplicatedBehavior !== "string" || duplicatedBehavior.length === 0) {
    throw new Error("Each DRY finding must include duplicatedBehavior.");
  }

  if (!Array.isArray(locations) || locations.length < 2) {
    throw new Error("Each DRY finding must include at least two locations.");
  }

  if (typeof recommendation !== "string" || recommendation.length === 0) {
    throw new Error("Each DRY finding must include a recommendation.");
  }

  if (typeof followUpPrompt !== "string" || followUpPrompt.length === 0) {
    throw new Error("Each DRY finding must include a followUpPrompt.");
  }

  return {
    title,
    duplicatedBehavior,
    locations: locations.map((location) => readStructuredDryLocation(location)),
    recommendation,
    followUpPrompt
  };
}

function readStructuredDryLocation(value: unknown): StructuredDryLocation {
  if (!isRecord(value)) {
    throw new Error("Each DRY location must be an object.");
  }

  const filePath = value.filePath;
  const startLine = value.startLine;
  const endLine = value.endLine;

  if (typeof filePath !== "string" || filePath.length === 0) {
    throw new Error("Each DRY location must include a filePath.");
  }

  if (!isAbsolute(filePath)) {
    throw new Error(`Each DRY location filePath must be an absolute file path: ${filePath}`);
  }

  if (!isPositiveInteger(startLine)) {
    throw new Error("Each DRY location must include a valid startLine.");
  }

  if (!isPositiveInteger(endLine) || endLine < startLine) {
    throw new Error("Each DRY location must include a valid endLine.");
  }

  return {
    filePath,
    startLine,
    endLine
  };
}

function defaultExecuteCodexReview(
  input: ExecuteCodexReviewInput
): ExecuteCodexReviewResult {
  const result = spawnSync("codex", input.argumentsList, {
    encoding: "utf8",
    input: input.prompt
  });

  return {
    exitCode: result.status ?? 1,
    standardError: result.stderr
  };
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1;
}
