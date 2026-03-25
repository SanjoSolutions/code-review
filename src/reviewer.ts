import { dirname, isAbsolute, join, resolve } from "node:path";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";

export type ReviewerOptions = {
  projectPath: string;
  reportPath: string;
  model?: string;
};

export type StructuredFinding = {
  title: string;
  filePath: string;
  startLine: number;
  endLine: number;
  responsibilities: string[];
  recommendation: string;
  followUpPrompt: string;
};

export type StructuredReport = {
  summary: string;
  findings: StructuredFinding[];
};

export type PersistedFinding = StructuredFinding & {
  suggestedFixCommand: string;
};

export type PersistedReport = {
  summary: string;
  findings: PersistedFinding[];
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

type RunSrpReviewDependencies = {
  executeCodexReview?: (
    input: ExecuteCodexReviewInput
  ) => ExecuteCodexReviewResult | Promise<ExecuteCodexReviewResult>;
};

const structuredReviewSchema = {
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
          "filePath",
          "startLine",
          "endLine",
          "responsibilities",
          "recommendation",
          "followUpPrompt"
        ],
        properties: {
          title: {
            type: "string",
            minLength: 1
          },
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
          },
          responsibilities: {
            type: "array",
            minItems: 2,
            items: {
              type: "string",
              minLength: 1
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

export function parseReviewerArguments(
  argumentsList: string[],
  currentWorkingDirectory: string
): ReviewerOptions {
  let projectPath = currentWorkingDirectory;
  let reportPath = join(currentWorkingDirectory, "srp-review-report.json");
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

export function buildReviewPrompt(projectPath: string): string {
  return [
    `Review the project at ${projectPath} for Single Responsibility Principle violations.`,
    "Inspect the codebase and report only concrete issues.",
    "A violation means one module, class, or function handles multiple distinct responsibilities or reasons to change.",
    "Return JSON only and match the supplied schema exactly.",
    "For each finding include:",
    "- an absolute file path",
    "- a precise line range",
    "- at least two distinct responsibilities",
    "- a concise recommendation",
    "- a followUpPrompt that a later Codex CLI run can use directly to fix the issue",
    "The followUpPrompt must mention the same absolute file path and describe how to split the responsibilities.",
    "If you are unsure about a finding, omit it.",
    "If there are no violations, return an empty findings array and explain that in the summary."
  ].join("\n");
}

export function buildCodexCommandArguments(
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

export function readStructuredReport(responseBody: string): StructuredReport {
  const parsed = JSON.parse(responseBody) as unknown;

  if (!isRecord(parsed)) {
    throw new Error("The structured report must be an object.");
  }

  const summary = parsed.summary;
  const findings = parsed.findings;

  if (typeof summary !== "string" || summary.length === 0) {
    throw new Error("The structured report must include a summary.");
  }

  if (!Array.isArray(findings)) {
    throw new Error("The structured report must include a findings array.");
  }

  return {
    summary,
    findings: findings.map((finding) => readStructuredFinding(finding))
  };
}

export async function runSrpReview(
  options: ReviewerOptions,
  dependencies: RunSrpReviewDependencies = {}
): Promise<PersistedReport> {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "codex-srp-review-"));
  const schemaPath = join(temporaryDirectory, "srp-review-schema.json");
  const responsePath = join(temporaryDirectory, "srp-review-response.json");

  mkdirSync(dirname(options.reportPath), { recursive: true });
  writeFileSync(
    schemaPath,
    JSON.stringify(structuredReviewSchema, null, 2),
    "utf8"
  );

  const executeCodexReview =
    dependencies.executeCodexReview ?? defaultExecuteCodexReview;
  const executionResult = await executeCodexReview({
    argumentsList: buildCodexCommandArguments({
      projectPath: options.projectPath,
      schemaPath,
      responsePath,
      model: options.model
    }),
    prompt: buildReviewPrompt(options.projectPath)
  });

  try {
    if (executionResult.exitCode !== 0) {
      throw new Error(
        executionResult.standardError ||
          `Codex review failed with exit code ${executionResult.exitCode}.`
      );
    }

    const responseBody =
      executionResult.responseBody ?? readFileSync(responsePath, "utf8");
    const structuredReport = readStructuredReport(responseBody);
    const persistedReport = createPersistedReport(structuredReport, options);

    writeFileSync(options.reportPath, JSON.stringify(persistedReport, null, 2), "utf8");

    return persistedReport;
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

function createPersistedReport(
  report: StructuredReport,
  options: ReviewerOptions
): PersistedReport {
  return {
    summary: report.summary,
    findings: report.findings.map((finding) => ({
      ...finding,
      suggestedFixCommand: buildSuggestedFixCommand(finding.followUpPrompt, options)
    }))
  };
}

function buildSuggestedFixCommand(
  followUpPrompt: string,
  options: ReviewerOptions
): string {
  const commandParts = ["codex", "exec", "--skip-git-repo-check", "--cd"];

  commandParts.push(shellQuote(options.projectPath));

  if (options.model) {
    commandParts.push("--model", shellQuote(options.model));
  }

  commandParts.push(shellQuote(followUpPrompt));

  return commandParts.join(" ");
}

function readStructuredFinding(value: unknown): StructuredFinding {
  if (!isRecord(value)) {
    throw new Error("Each finding must be an object.");
  }

  const title = value.title;
  const filePath = value.filePath;
  const startLine = value.startLine;
  const endLine = value.endLine;
  const responsibilities = value.responsibilities;
  const recommendation = value.recommendation;
  const followUpPrompt = value.followUpPrompt;

  if (typeof title !== "string" || title.length === 0) {
    throw new Error("Each finding must include a title.");
  }

  if (typeof filePath !== "string" || filePath.length === 0) {
    throw new Error("Each finding must include a filePath.");
  }

  if (!isAbsolute(filePath)) {
    throw new Error(`Each finding filePath must be an absolute file path: ${filePath}`);
  }

  if (typeof startLine !== "number" || !Number.isInteger(startLine) || startLine < 1) {
    throw new Error("Each finding must include a valid startLine.");
  }

  if (typeof endLine !== "number" || !Number.isInteger(endLine) || endLine < startLine) {
    throw new Error("Each finding must include a valid endLine.");
  }

  const normalizedStartLine = startLine;
  const normalizedEndLine = endLine;

  if (
    !Array.isArray(responsibilities) ||
    responsibilities.length < 2 ||
    responsibilities.some(
      (responsibility) =>
        typeof responsibility !== "string" || responsibility.length === 0
    )
  ) {
    throw new Error(
      "Each finding must include responsibilities with at least two non-empty entries."
    );
  }

  if (typeof recommendation !== "string" || recommendation.length === 0) {
    throw new Error("Each finding must include a recommendation.");
  }

  if (typeof followUpPrompt !== "string" || followUpPrompt.length === 0) {
    throw new Error("Each finding must include a followUpPrompt.");
  }

  return {
    title,
    filePath,
    startLine: normalizedStartLine,
    endLine: normalizedEndLine,
    responsibilities,
    recommendation,
    followUpPrompt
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
