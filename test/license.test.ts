import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("LICENSE", () => {
  it("contains the MIT license for Jonas Aschenbrenner", () => {
    const licenseText = readFileSync(resolve(process.cwd(), "LICENSE"), "utf8");

    expect(licenseText).toContain("MIT License");
    expect(licenseText).toContain("Jonas Aschenbrenner");
    expect(licenseText).toContain(
      "Permission is hereby granted, free of charge, to any person obtaining a copy"
    );
  });
});
