import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  buildLibraryCodexCommandArguments,
  buildLibraryReviewPrompt,
  parseLibraryReviewerArguments,
  readStructuredLibraryReport,
  runLibraryReview
} from "../src/library-reviewer.js";

describe("parseLibraryReviewerArguments", () => {
  it("uses the current working directory and default report path", () => {
    const options = parseLibraryReviewerArguments([], "/workspace/project");

    expect(options).toEqual({
      projectPath: "/workspace/project",
      reportPath: "/workspace/project/library-review-report.json",
      model: undefined
    });
  });

  it("ignores a standalone separator passed through by pnpm", () => {
    const options = parseLibraryReviewerArguments(
      ["--", "--project", "/tmp/example", "--report", "/tmp/libraries.json"],
      "/workspace/project"
    );

    expect(options).toEqual({
      projectPath: "/tmp/example",
      reportPath: "/tmp/libraries.json",
      model: undefined
    });
  });
});

describe("buildLibraryCodexCommandArguments", () => {
  it("builds a schema-driven Codex CLI invocation", () => {
    const command = buildLibraryCodexCommandArguments({
      projectPath: "/workspace/project",
      schemaPath: "/workspace/project/tmp/library-schema.json",
      responsePath: "/workspace/project/tmp/library-response.json",
      model: "gpt-5"
    });

    expect(command).toEqual(
      expect.arrayContaining([
        "exec",
        "--skip-git-repo-check",
        "--cd",
        "/workspace/project",
        "--output-schema",
        "/workspace/project/tmp/library-schema.json",
        "--output-last-message",
        "/workspace/project/tmp/library-response.json",
        "--model",
        "gpt-5",
        "-"
      ])
    );
  });
});

describe("buildLibraryReviewPrompt", () => {
  it("asks Codex for actionable library replacement findings", () => {
    const prompt = buildLibraryReviewPrompt("/workspace/project");

    expect(prompt).toContain("popular third-party library");
    expect(prompt).toContain("packageName");
    expect(prompt).toContain("absolute file path");
    expect(prompt).toContain("/workspace/project");
  });
});

describe("readStructuredLibraryReport", () => {
  it("reads a valid structured library review report", () => {
    const report = readStructuredLibraryReport(
      JSON.stringify({
        summary: "Two custom utilities should be replaced with established libraries.",
        findings: [
          {
            title: "Custom schema validation helper",
            filePath: "/workspace/project/src/validate.ts",
            startLine: 3,
            endLine: 44,
            currentImplementation: "Hand-written object and string validation.",
            candidateLibrary: "Zod",
            packageName: "zod",
            recommendation: "Replace the custom validation logic with Zod schemas.",
            followUpPrompt:
              "Refactor /workspace/project/src/validate.ts to use the zod package instead of the custom validation helpers."
          }
        ]
      })
    );

    expect(report).toEqual(
      expect.objectContaining({
        findings: [
          expect.objectContaining({
            packageName: "zod",
            candidateLibrary: "Zod",
            followUpPrompt: expect.stringContaining("zod")
          })
        ]
      })
    );
  });

  it("throws when the migration fields are incomplete", () => {
    expect(() =>
      readStructuredLibraryReport(
        JSON.stringify({
          summary: "Missing package name",
          findings: [
            {
              title: "Example",
              filePath: "/workspace/project/src/example.ts",
              startLine: 2,
              endLine: 9,
              currentImplementation: "Custom parser",
              candidateLibrary: "date-fns",
              recommendation: "Use a library.",
              followUpPrompt:
                "Refactor /workspace/project/src/example.ts to use date-fns."
            }
          ]
        })
      )
    ).toThrow(/packageName/);
  });
});

describe("runLibraryReview", () => {
  it("writes an enriched report that Codex can use for a migration pass", async () => {
    const workspacePath = mkdtempSync(join(tmpdir(), "codex-library-reviewer-"));
    const reportPath = join(workspacePath, "library-findings.json");

    const report = await runLibraryReview(
      {
        projectPath: workspacePath,
        reportPath,
        model: "gpt-5"
      },
      {
        executeCodexReview({ argumentsList }) {
          expect(argumentsList).toEqual(
            expect.arrayContaining([
              "exec",
              "--cd",
              workspacePath,
              "--model",
              "gpt-5"
            ])
          );

          return {
            exitCode: 0,
            responseBody: JSON.stringify({
              summary: "One custom validator should be replaced.",
              findings: [
                {
                  title: "Custom request validation",
                  filePath: join(workspacePath, "src", "request-validation.ts"),
                  startLine: 5,
                  endLine: 61,
                  currentImplementation:
                    "Custom parsing, coercion, and validation helpers for request payloads.",
                  candidateLibrary: "Zod",
                  packageName: "zod",
                  recommendation: "Use Zod schemas instead of the custom validator helpers.",
                  followUpPrompt:
                    `Refactor ${join(workspacePath, "src", "request-validation.ts")} to use the zod package instead of the current custom validation code.`
                }
              ]
            })
          };
        }
      }
    );

    expect(report.findings[0]).toEqual(
      expect.objectContaining({
        packageName: "zod",
        candidateLibrary: "Zod",
        suggestedFixCommand: expect.stringContaining("zod")
      })
    );

    const savedReport = JSON.parse(readFileSync(reportPath, "utf8"));

    expect(savedReport.findings[0]).toEqual(
      expect.objectContaining({
        currentImplementation: expect.stringContaining("validation"),
        suggestedFixCommand: expect.stringContaining("request-validation.ts")
      })
    );
  });
});
