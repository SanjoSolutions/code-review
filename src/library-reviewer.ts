import { dirname, isAbsolute, join, resolve } from "node:path";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";

export type LibraryReviewerOptions = {
  projectPath: string;
  reportPath: string;
  model?: string;
};

export type StructuredLibraryFinding = {
  title: string;
  filePath: string;
  startLine: number;
  endLine: number;
  currentImplementation: string;
  candidateLibrary: string;
  packageName: string;
  recommendation: string;
  followUpPrompt: string;
};

export type StructuredLibraryReport = {
  summary: string;
  findings: StructuredLibraryFinding[];
};

export type PersistedLibraryFinding = StructuredLibraryFinding & {
  suggestedFixCommand: string;
};

export type PersistedLibraryReport = {
  summary: string;
  findings: PersistedLibraryFinding[];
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

type RunLibraryReviewDependencies = {
  executeCodexReview?: (
    input: ExecuteCodexReviewInput
  ) => ExecuteCodexReviewResult | Promise<ExecuteCodexReviewResult>;
};

const structuredLibraryReviewSchema = {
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
          "currentImplementation",
          "candidateLibrary",
          "packageName",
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
          currentImplementation: {
            type: "string",
            minLength: 1
          },
          candidateLibrary: {
            type: "string",
            minLength: 1
          },
          packageName: {
            type: "string",
            minLength: 1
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

export function parseLibraryReviewerArguments(
  argumentsList: string[],
  currentWorkingDirectory: string
): LibraryReviewerOptions {
  let projectPath = currentWorkingDirectory;
  let reportPath = join(currentWorkingDirectory, "library-review-report.json");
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

export function buildLibraryReviewPrompt(projectPath: string): string {
  return [
    `Review the project at ${projectPath} for places where a popular third-party library should replace a custom implementation.`,
    "Inspect the codebase and report only concrete, worthwhile replacements.",
    "A finding should represent custom code that is better handled by a well-established library with clear ecosystem adoption.",
    "Do not recommend a library when the custom implementation is tiny, domain-specific, or already appropriate.",
    "Return JSON only and match the supplied schema exactly.",
    "For each finding include:",
    "- an absolute file path",
    "- a precise line range",
    "- a short description of the currentImplementation",
    "- the candidateLibrary name",
    "- the packageName that should be installed or used",
    "- a concise recommendation",
    "- a followUpPrompt that a later Codex CLI run can use directly to make the migration",
    "The followUpPrompt must mention the same absolute file path and the packageName.",
    "If you are unsure about popularity, maintenance, or migration value, omit the finding.",
    "If there are no strong candidates, return an empty findings array and explain that in the summary."
  ].join("\n");
}

export function buildLibraryCodexCommandArguments(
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

export function readStructuredLibraryReport(
  responseBody: string
): StructuredLibraryReport {
  const parsed = JSON.parse(responseBody) as unknown;

  if (!isRecord(parsed)) {
    throw new Error("The structured library report must be an object.");
  }

  const summary = parsed.summary;
  const findings = parsed.findings;

  if (typeof summary !== "string" || summary.length === 0) {
    throw new Error("The structured library report must include a summary.");
  }

  if (!Array.isArray(findings)) {
    throw new Error("The structured library report must include a findings array.");
  }

  return {
    summary,
    findings: findings.map((finding) => readStructuredLibraryFinding(finding))
  };
}

export async function runLibraryReview(
  options: LibraryReviewerOptions,
  dependencies: RunLibraryReviewDependencies = {}
): Promise<PersistedLibraryReport> {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "codex-library-review-"));
  const schemaPath = join(temporaryDirectory, "library-review-schema.json");
  const responsePath = join(temporaryDirectory, "library-review-response.json");

  mkdirSync(dirname(options.reportPath), { recursive: true });
  writeFileSync(
    schemaPath,
    JSON.stringify(structuredLibraryReviewSchema, null, 2),
    "utf8"
  );

  const executeCodexReview =
    dependencies.executeCodexReview ?? defaultExecuteCodexReview;
  const executionResult = await executeCodexReview({
    argumentsList: buildLibraryCodexCommandArguments({
      projectPath: options.projectPath,
      schemaPath,
      responsePath,
      model: options.model
    }),
    prompt: buildLibraryReviewPrompt(options.projectPath)
  });

  try {
    if (executionResult.exitCode !== 0) {
      throw new Error(
        executionResult.standardError ||
          `Codex library review failed with exit code ${executionResult.exitCode}.`
      );
    }

    const responseBody =
      executionResult.responseBody ?? readFileSync(responsePath, "utf8");
    const report = readStructuredLibraryReport(responseBody);
    const persistedReport = createPersistedLibraryReport(report, options);

    writeFileSync(options.reportPath, JSON.stringify(persistedReport, null, 2), "utf8");

    return persistedReport;
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

function createPersistedLibraryReport(
  report: StructuredLibraryReport,
  options: LibraryReviewerOptions
): PersistedLibraryReport {
  return {
    summary: report.summary,
    findings: report.findings.map((finding) => ({
      ...finding,
      suggestedFixCommand: buildSuggestedFixCommand(finding, options)
    }))
  };
}

function buildSuggestedFixCommand(
  finding: StructuredLibraryFinding,
  options: LibraryReviewerOptions
): string {
  const commandParts = ["codex", "exec", "--skip-git-repo-check", "--cd"];
  const followUpPrompt = [
    finding.followUpPrompt,
    `Focus on ${finding.filePath}:${finding.startLine}-${finding.endLine}.`,
    `Use ${finding.packageName} (${finding.candidateLibrary}) instead of the current custom implementation when appropriate.`
  ].join(" ");

  commandParts.push(shellQuote(options.projectPath));

  if (options.model) {
    commandParts.push("--model", shellQuote(options.model));
  }

  commandParts.push(shellQuote(followUpPrompt));

  return commandParts.join(" ");
}

function readStructuredLibraryFinding(value: unknown): StructuredLibraryFinding {
  if (!isRecord(value)) {
    throw new Error("Each library finding must be an object.");
  }

  const title = value.title;
  const filePath = value.filePath;
  const startLine = value.startLine;
  const endLine = value.endLine;
  const currentImplementation = value.currentImplementation;
  const candidateLibrary = value.candidateLibrary;
  const packageName = value.packageName;
  const recommendation = value.recommendation;
  const followUpPrompt = value.followUpPrompt;

  if (typeof title !== "string" || title.length === 0) {
    throw new Error("Each library finding must include a title.");
  }

  if (typeof filePath !== "string" || filePath.length === 0) {
    throw new Error("Each library finding must include a filePath.");
  }

  if (!isAbsolute(filePath)) {
    throw new Error(
      `Each library finding filePath must be an absolute file path: ${filePath}`
    );
  }

  if (typeof currentImplementation !== "string" || currentImplementation.length === 0) {
    throw new Error("Each library finding must include currentImplementation.");
  }

  if (typeof candidateLibrary !== "string" || candidateLibrary.length === 0) {
    throw new Error("Each library finding must include candidateLibrary.");
  }

  if (typeof packageName !== "string" || packageName.length === 0) {
    throw new Error("Each library finding must include packageName.");
  }

  if (typeof recommendation !== "string" || recommendation.length === 0) {
    throw new Error("Each library finding must include a recommendation.");
  }

  if (typeof followUpPrompt !== "string" || followUpPrompt.length === 0) {
    throw new Error("Each library finding must include a followUpPrompt.");
  }

  if (!isPositiveInteger(startLine)) {
    throw new Error("Each library finding must include a valid startLine.");
  }

  if (!isPositiveInteger(endLine) || endLine < startLine) {
    throw new Error("Each library finding must include a valid endLine.");
  }

  return {
    title,
    filePath,
    startLine,
    endLine,
    currentImplementation,
    candidateLibrary,
    packageName,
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

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1;
}
