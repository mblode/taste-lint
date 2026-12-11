import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "taste-lint-package-"));
const run = (command, args, cwd = root, env = process.env) =>
  execFileSync(command, args, {
    cwd,
    encoding: "utf-8",
    env,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 180_000,
  });
try {
  // npm runs `prepare` even with --ignore-scripts, and lefthook's hook sync
  // prints to stdout ahead of the JSON, so parse from the first bracket.
  const packOutput = run("npm", [
    "pack",
    "--workspace",
    "taste-lint",
    "--json",
    "--ignore-scripts",
    "--pack-destination",
    temporary,
  ]);
  // npm 12 prints `pack --json --workspace` as an object keyed by workspace.
  const start = packOutput.search(/[[{]/u);
  const parsed = JSON.parse(packOutput.slice(start));
  const [packed] = Array.isArray(parsed)
    ? parsed
    : Object.values(parsed).flat();
  assert.ok(
    packed.files.some(
      (file) =>
        file.path.startsWith("data/rules/") && file.path.endsWith(".yaml")
    )
  );
  assert.ok(
    packed.files.some(
      (file) => file.path === "data/rules/schema/rule.schema.json"
    )
  );
  assert.ok(!packed.files.some((file) => file.path.startsWith("src/")));
  assert.ok(!packed.files.some((file) => file.path.startsWith("apps/")));
  const consumer = path.join(temporary, "consumer");
  fs.mkdirSync(consumer);
  const manifest = JSON.parse(
    fs.readFileSync(path.join(root, "packages/cli/package.json"), "utf-8")
  );
  const lock = JSON.parse(
    fs.readFileSync(path.join(root, "package-lock.json"), "utf-8")
  );
  const tarball = `file:${path.join(temporary, packed.filename)}`;
  const consumerManifest = {
    dependencies: { "taste-lint": tarball },
    name: "package-smoke-consumer",
    version: "1.0.0",
  };
  const packages = Object.fromEntries(
    Object.entries(lock.packages).filter(
      ([name, metadata]) =>
        name.startsWith("node_modules/") && !metadata.dev && !metadata.link
    )
  );
  packages[""] = consumerManifest;
  packages["node_modules/taste-lint"] = {
    bin: manifest.bin,
    dependencies: manifest.dependencies,
    engines: manifest.engines,
    integrity: packed.integrity,
    resolved: tarball,
    version: manifest.version,
  };
  fs.writeFileSync(
    path.join(consumer, "package.json"),
    JSON.stringify(consumerManifest)
  );
  fs.writeFileSync(
    path.join(consumer, "package-lock.json"),
    JSON.stringify({
      ...consumerManifest,
      lockfileVersion: 3,
      packages,
      requires: true,
    })
  );
  run(
    "npm",
    ["ci", "--offline", "--ignore-scripts", "--no-audit", "--no-fund"],
    consumer
  );
  const installed = path.join(consumer, "node_modules/taste-lint");
  const cli = path.join(installed, "dist/cli.js");
  assert.equal(
    run(process.execPath, [cli, "--version"], consumer).trim(),
    manifest.version
  );
  assert.match(
    run(process.execPath, [cli, "rules", "check"], consumer),
    /PASS:/
  );
  const project = path.join(temporary, "project");
  fs.mkdirSync(project);
  fs.writeFileSync(
    path.join(project, "copy.md"),
    "# Hi\n\nA powerful tool for teams.\n"
  );
  const env = { ...process.env };
  delete env.TYPESAFE_API_KEY;
  delete env.AI_GATEWAY_API_KEY;
  const dry = run(
    process.execPath,
    [
      cli,
      "lint",
      ".",
      "--dry-run",
      "--root",
      project,
      "--results-dir",
      path.join(temporary, "results"),
    ],
    consumer,
    env
  );
  assert.match(dry, /No calls were made/);
  // One question set for the paragraph; a first mention never asks idea-repetition.
  assert.match(dry, /1 request would be sent/);
  const profiled = JSON.parse(
    run(
      process.execPath,
      [
        cli,
        "lint",
        "--profile",
        "writing",
        "--root",
        project,
        "--dry-run",
        "--output",
        "json",
        "--results-dir",
        path.join(temporary, "results"),
      ],
      consumer,
      env
    )
  );
  assert.equal(profiled.status, "dry-run");
  assert.equal(profiled.scope.files, 1);
  assert.match(profiled.scope.diagnostics.join(" "), /Profile writing/);
  let failed;
  try {
    execFileSync(
      process.execPath,
      [
        cli,
        "lint",
        ".",
        "--root",
        project,
        "--results-dir",
        path.join(temporary, "results"),
      ],
      {
        cwd: consumer,
        encoding: "utf-8",
        env,
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 60_000,
      }
    );
  } catch (error) {
    failed = error;
  }
  assert.equal(failed?.status, 1, "A Jev run without a key must exit nonzero");
  assert.match(String(failed.stderr), /AI_GATEWAY_API_KEY/);
  fs.writeFileSync(
    path.join(project, "scale.tsx"),
    'export const X = () => <p className="text-[15px] max-w-[900px]">Body</p>;'
  );
  const scaleScan = () =>
    JSON.parse(
      run(
        process.execPath,
        [
          cli,
          "lint",
          "scale.tsx",
          "--root",
          project,
          "--only",
          "craft-near-duplicate-scale",
          "--output",
          "json",
          "--results-dir",
          path.join(temporary, "results"),
        ],
        consumer,
        env
      )
    );
  const missingScale = scaleScan();
  assert.equal(missingScale.findings.length, 0);
  assert.equal(missingScale.unknowns.length, 1);
  assert.match(
    missingScale.unknowns[0].reason,
    /no explicitly declared font scale/
  );
  fs.writeFileSync(
    path.join(project, "taste-lint.config.json"),
    JSON.stringify({
      tailwind: { theme: { body: "16px" } },
    })
  );
  const declaredScale = scaleScan();
  assert.equal(declaredScale.unknowns.length, 0);
  assert.equal(declaredScale.findings.length, 1);
  assert.match(declaredScale.findings[0].evidence, /text-body \(16px\)/);
  assert.doesNotMatch(declaredScale.findings[0].evidence, /900px/);
  fs.writeFileSync(
    path.join(project, "policy.tsx"),
    `export const X = () => <p className="h-[var(--height)] pb-[calc(1rem+env(safe-area-inset-bottom))] text-sm leading-6">It's a longer piece of running text that should stay readable...</p>;`
  );
  // Mechanical typography rules block on product UI; no key is needed and the
  // arbitrary-value question is never scheduled for var() or calc() values.
  let policyRun;
  try {
    execFileSync(
      process.execPath,
      [
        cli,
        "lint",
        "policy.tsx",
        "--root",
        project,
        "--output",
        "json",
        "--only",
        "craft-arbitrary-value-class,typography-straight-quotes,typography-ellipsis,typography-line-height-out-of-band",
        "--results-dir",
        path.join(temporary, "results"),
      ],
      {
        cwd: consumer,
        encoding: "utf-8",
        env,
        stdio: ["ignore", "pipe", "pipe"],
      }
    );
  } catch (error) {
    policyRun = error;
  }
  assert.equal(
    policyRun?.status,
    1,
    "Straight quotes and ellipses must fail the run"
  );
  const policy = JSON.parse(policyRun.stdout);
  assert.equal(policy.status, "complete");
  assert.equal(policy.summary.failing, 3);
  assert.equal(policy.summary.review, 0);
  assert.ok(
    policy.ruleFindings.every((f) => f.ruleId !== "craft-arbitrary-value-class")
  );
  fs.writeFileSync(
    path.join(project, "style.tsx"),
    '<span className="text-[13px]">Pending</span>'
  );
  const stylePreview = JSON.parse(
    run(
      process.execPath,
      [
        cli,
        "lint",
        "style.tsx",
        "--root",
        project,
        "--only",
        "craft-arbitrary-value-class",
        "--dry-run",
        "--output",
        "json",
        "--results-dir",
        path.join(temporary, "results"),
      ],
      consumer,
      env
    )
  );
  assert.equal(stylePreview.status, "dry-run");
  assert.equal(stylePreview.findings.length, 0);
  assert.equal(stylePreview.estimated.requests, 1);
  // A consumer's own code rule, written in TypeScript against the package's
  // public exports, loads through `plugins` and fails the run on a hit.
  fs.mkdirSync(path.join(consumer, "taste"));
  fs.writeFileSync(
    path.join(consumer, "taste/house.ts"),
    `import { hit, none } from "taste-lint";
import type { CodeRuleSpec, Unit } from "taste-lint";

const rules: CodeRuleSpec[] = [
  {
    categoryId: "visual-hierarchy",
    check: (unit: Unit) => (unit.text.includes("<Card><Card>") ? hit("<Card><Card>") : none),
    hint: "Use space or a heading inside the outer card.",
    id: "house-nested-card",
    scope: { include: ["**/*.tsx"] },
    source: { line: 1, path: "TASTE.md", repo: "example/house" },
    title: "A card inside a card",
    unit: ["source"],
  },
];

export default rules;
`
  );
  fs.writeFileSync(
    path.join(consumer, "nested.tsx"),
    "export const B = () => <Card><Card>Two</Card></Card>;\n"
  );
  fs.writeFileSync(
    path.join(consumer, "taste-lint.config.json"),
    JSON.stringify({ plugins: ["taste/house.ts"] })
  );
  let pluginRun;
  try {
    execFileSync(
      process.execPath,
      [
        cli,
        "lint",
        "nested.tsx",
        "--root",
        consumer,
        "--only",
        "house-nested-card",
        "--output",
        "json",
        "--results-dir",
        path.join(temporary, "results"),
      ],
      {
        cwd: consumer,
        encoding: "utf-8",
        env,
        stdio: ["ignore", "pipe", "pipe"],
      }
    );
  } catch (error) {
    pluginRun = error;
  }
  assert.equal(pluginRun?.status, 1, "A plugin rule hit must fail the run");
  assert.deepEqual(
    JSON.parse(pluginRun.stdout).ruleFindings.map((f) => f.ruleId),
    ["house-nested-card"]
  );
  console.log(
    "Packed artifact passed: rules, dry-run lint, profile scope, key guard, scale evidence, semantic style planning and a TypeScript plugin verified offline."
  );
} finally {
  fs.rmSync(temporary, { force: true, recursive: true });
}
