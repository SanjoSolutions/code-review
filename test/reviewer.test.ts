import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  buildCodexCommandArguments,
  buildReviewPrompt,
  parseReviewerArguments,
  readStructuredReport,
  runSrpReview
} from "../src/reviewer.js";

describe("parseReviewerArguments", () => {
  it("uses the current working directory and default report path", () => {
    const options = parseReviewerArguments([], "/workspace/project");

    expect(options).toEqual(
      expect.objectContaining({
        projectPath: "/workspace/project",
        reportPath: "/workspace/project/srp-review-report.json",
        model: undefined
      })
    );
  });

  it("accepts explicit project and report paths", () => {
    const options = parseReviewerArguments(
      ["--project", "/tmp/example", "--report", "/tmp/result.json", "--model", "gpt-5"],
      "/workspace/project"
    );

    expect(options).toEqual({
      projectPath: "/tmp/example",
      reportPath: "/tmp/result.json",
      model: "gpt-5"
    });
  });

  it("ignores a standalone separator passed through by pnpm", () => {
    const options = parseReviewerArguments(
      ["--", "--project", "/tmp/example", "--report", "/tmp/result.json"],
      "/workspace/project"
    );

    expect(options).toEqual({
      projectPath: "/tmp/example",
      reportPath: "/tmp/result.json",
      model: undefined
    });
  });
});

describe("buildCodexCommandArguments", () => {
  it("builds a schema-driven Codex CLI invocation", () => {
    const command = buildCodexCommandArguments({
      projectPath: "/workspace/project",
      schemaPath: "/workspace/project/tmp/srp-schema.json",
      responsePath: "/workspace/project/tmp/srp-response.json",
      model: "gpt-5"
    });

    expect(command).toEqual(
      expect.arrayContaining([
        "exec",
        "--skip-git-repo-check",
        "--cd",
        "/workspace/project",
        "--output-schema",
        "/workspace/project/tmp/srp-schema.json",
        "--output-last-message",
        "/workspace/project/tmp/srp-response.json",
        "--model",
        "gpt-5",
        "-"
      ])
    );
  });
});

describe("buildReviewPrompt", () => {
  it("asks Codex for fix-ready SRP findings", () => {
    const prompt = buildReviewPrompt("/workspace/project");

    expect(prompt).toContain("Single Responsibility Principle");
    expect(prompt).toContain("followUpPrompt");
    expect(prompt).toContain("absolute file path");
    expect(prompt).toContain("/workspace/project");
  });
});

describe("readStructuredReport", () => {
  it("reads a valid structured report and preserves fix-ready findings", () => {
    const report = readStructuredReport(
      JSON.stringify({
        summary: "Two files mix unrelated responsibilities.",
        findings: [
          {
            title: "Service builds HTML and sends email",
            filePath: "/workspace/project/src/EmailService.ts",
            startLine: 12,
            endLine: 57,
            responsibilities: ["rendering", "delivery"],
            recommendation: "Split rendering from email delivery.",
            followUpPrompt:
              "Refactor /workspace/project/src/EmailService.ts so rendering and delivery live in separate modules."
          }
        ]
      })
    );

    expect(report).toEqual(
      expect.objectContaining({
        summary: "Two files mix unrelated responsibilities.",
        findings: [
          expect.objectContaining({
            filePath: "/workspace/project/src/EmailService.ts",
            responsibilities: ["rendering", "delivery"],
            followUpPrompt: expect.stringContaining("Refactor")
          })
        ]
      })
    );
  });

  it("throws when the fix-ready fields are incomplete", () => {
    expect(() =>
      readStructuredReport(
        JSON.stringify({
          summary: "Missing follow-up prompt",
          findings: [
            {
              title: "Example",
              filePath: "/workspace/project/src/example.ts",
              startLine: 1,
              endLine: 4,
              responsibilities: ["transport", "domain logic"],
              recommendation: "Split the responsibilities."
            }
          ]
        })
      )
    ).toThrow(/followUpPrompt/);
  });
});

describe("runSrpReview", () => {
  it("writes an enriched report that can be used for a later Codex fix", async () => {
    const workspacePath = mkdtempSync(join(tmpdir(), "codex-srp-reviewer-"));
    const reportPath = join(workspacePath, "findings.json");

    const report = await runSrpReview(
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
              summary: "One file mixes API and persistence logic.",
              findings: [
                {
                  title: "Controller writes directly to storage",
                  filePath: join(workspacePath, "src", "UserController.ts"),
                  startLine: 8,
                  endLine: 42,
                  responsibilities: ["http handling", "data persistence"],
                  recommendation: "Move storage access into a repository or service module.",
                  followUpPrompt:
                    `Refactor ${join(workspacePath, "src", "UserController.ts")} so HTTP handling and persistence are separated into focused modules.`
                }
              ]
            })
          };
        }
      }
    );

    expect(report.findings[0]).toEqual(
      expect.objectContaining({
        filePath: join(workspacePath, "src", "UserController.ts"),
        suggestedFixCommand: expect.stringContaining("codex exec"),
        followUpPrompt: expect.stringContaining("Refactor")
      })
    );

    const savedReport = JSON.parse(readFileSync(reportPath, "utf8"));

    expect(savedReport.findings[0]).toEqual(
      expect.objectContaining({
        responsibilities: ["http handling", "data persistence"],
        suggestedFixCommand: expect.stringContaining("UserController.ts")
      })
    );
  });
});
