import fs from "node:fs";
import path from "node:path";

import { expect, it } from "vitest";

import type { InputError } from "../lib/errors.js";
import { runLint } from "../lint.js";
import { temporary } from "./helpers.js";

const NESTED_CARD_PLUGIN = `
import type { CodeRuleSpec, MechanicalHit, Unit } from "../../types.js";

const nestedCard = (unit: Unit): MechanicalHit => {
  const depth = unit.text.indexOf("<Card");
  const fired = depth !== -1 && unit.text.indexOf("<Card", depth + 1) !== -1;
  return { evidence: fired ? "a Card inside a Card" : "", fired };
};

const rules: CodeRuleSpec[] = [
  {
    categoryId: "visual-hierarchy",
    check: nestedCard,
    hint: "Use space or a heading inside the outer card.",
    id: "house-nested-card",
    scope: { include: ["**/*.tsx"] },
    source: { line: 1, path: "TASTE.md", repo: "example/house" },
    title: "A card inside a card",
    unit: ["source"],
  },
];

export default rules;
`;

const project = (files: Record<string, string>): string => {
  const root = temporary();
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  }
  return root;
};

const lint = (root: string, targets: string[], only: string[]) =>
  runLint(
    { dryRun: true, only, resultsDir: temporary(), root, targets },
    { stderr: () => {}, stdout: () => {} }
  );

const lintError = async (root: string, only: string[]): Promise<InputError> => {
  try {
    await lint(root, ["."], only);
  } catch (error) {
    return error as InputError;
  }
  throw new Error("expected runLint to throw");
};

it("runs a project's own code rule from a plugin and fails the run on a hit", async () => {
  const root = project({
    "clean.tsx": "export const A = () => <Card><p>One</p></Card>;\n",
    "nested.tsx":
      "export const B = () => <Card><Card><p>Two</p></Card></Card>;\n",
    "taste-lint.config.json": JSON.stringify({
      plugins: ["taste/house.ts"],
    }),
    "taste/house.ts": NESTED_CARD_PLUGIN,
  });
  const failing = await lint(root, ["nested.tsx"], ["house-nested-card"]);
  expect(failing.exitCode).toBe(1);
  expect(failing.findings.map((f) => [f.ruleId, f.file, f.band])).toEqual([
    ["house-nested-card", "nested.tsx", "act"],
  ]);
  const passing = await lint(root, ["clean.tsx"], ["house-nested-card"]);
  expect(passing.exitCode).toBe(0);
  expect(passing.findings).toEqual([]);
});

it("rejects a plugin that does not export code rules", async () => {
  const root = project({
    "taste-lint.config.json": JSON.stringify({ plugins: ["taste/house.ts"] }),
    "taste/house.ts": "export const rules = [];\n",
  });
  const error = await lintError(root, ["engineering-type-bypass"]);
  expect(error.code).toBe("INVALID_CONFIG");
  expect(error.message).toContain("default-export");
});

it("rejects a plugin rule that reuses a packaged rule id", async () => {
  const root = project({
    "taste-lint.config.json": JSON.stringify({ plugins: ["taste/house.ts"] }),
    "taste/house.ts": NESTED_CARD_PLUGIN.replace(
      "house-nested-card",
      "engineering-type-bypass"
    ),
  });
  const error = await lintError(root, ["engineering-type-bypass"]);
  expect(error.code).toBe("DUPLICATE_RULE");
  expect(error.details.files).toEqual([
    "code:src/rules/code/engineering.ts",
    "code:taste/house.ts",
  ]);
});

it("lets ruleStatus make a review-only rule fail a run", async () => {
  const files = {
    "cast.ts": "export const x = (y as any).z;\n",
    "typed.ts": "export const x = (y as Shape).z;\n",
  };
  const only = ["engineering-type-bypass"];
  const reviewOnly = await lint(project(files), ["cast.ts"], only);
  expect(reviewOnly.exitCode).toBe(0);
  expect(reviewOnly.findings.map((f) => f.band)).toEqual(["review"]);

  const root = project({
    ...files,
    "taste-lint.config.json": JSON.stringify({
      ruleStatus: { "engineering-type-bypass": "active" },
    }),
  });
  const failing = await lint(root, ["cast.ts"], only);
  expect(failing.exitCode).toBe(1);
  expect(failing.findings.map((f) => [f.ruleId, f.band])).toEqual([
    ["engineering-type-bypass", "act"],
  ]);
  const passing = await lint(root, ["typed.ts"], only);
  expect(passing.exitCode).toBe(0);
  expect(passing.findings).toEqual([]);
});

it("lets ruleStatus demote an active rule so it no longer fails a run", async () => {
  const root = project({
    "copy.md": '# Hi\n\nIt\'s "quoted" here.\n',
    "taste-lint.config.json": JSON.stringify({
      ruleStatus: { "typography-straight-quotes": "review-only" },
    }),
  });
  const run = await lint(root, ["copy.md"], ["typography-straight-quotes"]);
  expect(run.exitCode).toBe(0);
  expect(run.findings.map((f) => f.band)).toContain("review");
});

it("rejects ruleStatus for an unknown rule or an invalid status", async () => {
  const unknown = await lintError(
    project({
      "taste-lint.config.json": JSON.stringify({
        ruleStatus: { "engineering-typo": "active" },
      }),
    }),
    ["engineering-type-bypass"]
  );
  expect(unknown.code).toBe("INVALID_CONFIG");
  expect(unknown.message).toContain("engineering-typo");
  const invalid = await lintError(
    project({
      "taste-lint.config.json": JSON.stringify({
        ruleStatus: { "engineering-type-bypass": "error" },
      }),
    }),
    ["engineering-type-bypass"]
  );
  expect(invalid.code).toBe("INVALID_CONFIG");
  expect(invalid.message).toContain("active or review-only");
});
