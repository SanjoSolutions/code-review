import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  buildDryCodexCommandArguments,
  buildDryReviewPrompt,
  parseDryReviewerArguments,
  readStructuredDryReport,
  runDryReview
} from "../src/dry-reviewer.js";

describe("parseDryReviewerArguments", () => {
  it("uses the current working directory and default report path", () => {
    const options = parseDryReviewerArguments([], "/workspace/project");

    expect(options).toEqual({
      projectPath: "/workspace/project",
      reportPath: "/workspace/project/dry-review-report.json",
      model: undefined
    });
  });

  it("ignores a standalone separator passed through by pnpm", () => {
    const options = parseDryReviewerArguments(
      ["--", "--project", "/tmp/example", "--report", "/tmp/dry.json"],
      "/workspace/project"
    );

    expect(options).toEqual({
      projectPath: "/tmp/example",
      reportPath: "/tmp/dry.json",
      model: undefined
    });
  });
});

describe("buildDryCodexCommandArguments", () => {
  it("builds a schema-driven Codex CLI invocation", () => {
    const command = buildDryCodexCommandArguments({
      projectPath: "/workspace/project",
      schemaPath: "/workspace/project/tmp/dry-schema.json",
      responsePath: "/workspace/project/tmp/dry-response.json",
      model: "gpt-5"
    });

    expect(command).toEqual(
      expect.arrayContaining([
        "exec",
        "--skip-git-repo-check",
        "--cd",
        "/workspace/project",
        "--output-schema",
        "/workspace/project/tmp/dry-schema.json",
        "--output-last-message",
        "/workspace/project/tmp/dry-response.json",
        "--model",
        "gpt-5",
        "-"
      ])
    );
  });
});

describe("buildDryReviewPrompt", () => {
  it("asks Codex for fix-ready DRY findings across multiple locations", () => {
    const prompt = buildDryReviewPrompt("/workspace/project");

    expect(prompt).toContain("Don't Repeat Yourself");
    expect(prompt).toContain("locations");
    expect(prompt).toContain("absolute file path");
    expect(prompt).toContain("/workspace/project");
  });
});

describe("readStructuredDryReport", () => {
  it("reads a valid structured DRY report", () => {
    const report = readStructuredDryReport(
      JSON.stringify({
        summary: "Two duplication hotspots were found.",
        findings: [
          {
            title: "Repeated request validation logic",
            duplicatedBehavior: "The same request body parsing and validation branches appear in multiple handlers.",
            locations: [
              {
                filePath: "/workspace/project/src/routes/create-user.ts",
                startLine: 11,
                endLine: 36
              },
              {
                filePath: "/workspace/project/src/routes/update-user.ts",
                startLine: 14,
                endLine: 40
              }
            ],
            recommendation: "Extract shared validation into a reusable helper or schema module.",
            followUpPrompt:
              "Refactor /workspace/project/src/routes/create-user.ts and /workspace/project/src/routes/update-user.ts to share one validation implementation instead of duplicating the request parsing logic."
          }
        ]
      })
    );

    expect(report).toEqual(
      expect.objectContaining({
        findings: [
          expect.objectContaining({
            duplicatedBehavior: expect.stringContaining("validation"),
            locations: [
              expect.objectContaining({
                filePath: "/workspace/project/src/routes/create-user.ts"
              }),
              expect.objectContaining({
                filePath: "/workspace/project/src/routes/update-user.ts"
              })
            ]
          })
        ]
      })
    );
  });

  it("throws when fewer than two duplicate locations are provided", () => {
    expect(() =>
      readStructuredDryReport(
        JSON.stringify({
          summary: "Missing duplicate pair",
          findings: [
            {
              title: "Example",
              duplicatedBehavior: "Repeated mapping logic",
              locations: [
                {
                  filePath: "/workspace/project/src/example.ts",
                  startLine: 4,
                  endLine: 10
                }
              ],
              recommendation: "Extract a shared mapper.",
              followUpPrompt:
                "Refactor /workspace/project/src/example.ts to remove duplicated mapping logic."
            }
          ]
        })
      )
    ).toThrow(/at least two locations/);
  });
});

describe("runDryReview", () => {
  it("writes an enriched report that Codex can use for a deduplication pass", async () => {
    const workspacePath = mkdtempSync(join(tmpdir(), "codex-dry-reviewer-"));
    const reportPath = join(workspacePath, "dry-findings.json");

    const report = await runDryReview(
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
              summary: "One duplication hotspot was found.",
              findings: [
                {
                  title: "Duplicated user payload mapper",
                  duplicatedBehavior:
                    "Two service modules build the same user payload shape from similar inputs.",
                  locations: [
                    {
                      filePath: join(workspacePath, "src", "services", "create-user.ts"),
                      startLine: 8,
                      endLine: 28
                    },
                    {
                      filePath: join(workspacePath, "src", "services", "invite-user.ts"),
                      startLine: 10,
                      endLine: 31
                    }
                  ],
                  recommendation: "Extract one shared payload mapper and reuse it from both services.",
                  followUpPrompt:
                    `Refactor ${join(workspacePath, "src", "services", "create-user.ts")} and ${join(workspacePath, "src", "services", "invite-user.ts")} to share one payload mapping helper instead of duplicating the mapper logic.`
                }
              ]
            })
          };
        }
      }
    );

    expect(report.findings[0]).toEqual(
      expect.objectContaining({
        duplicatedBehavior: expect.stringContaining("payload"),
        suggestedFixCommand: expect.stringContaining("create-user.ts")
      })
    );

    const savedReport = JSON.parse(readFileSync(reportPath, "utf8"));

    expect(savedReport.findings[0]).toEqual(
      expect.objectContaining({
        locations: [
          expect.objectContaining({
            filePath: expect.stringContaining("create-user.ts")
          }),
          expect.objectContaining({
            filePath: expect.stringContaining("invite-user.ts")
          })
        ],
        suggestedFixCommand: expect.stringContaining("invite-user.ts")
      })
    );
  });
});
