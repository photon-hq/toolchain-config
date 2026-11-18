#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { render, rewrite } from "./biome-ignore.ts";
import type { Directive, Outcome } from "./biome-ignore.ts";

const USAGE = `Usage: node <toolchain-config>/packages/biome-ignore-codemod/src/codemod.ts [--check] [--no-prune] [--oxlint <command>] [--json]

Rewrites biome-ignore comments in the git-tracked files of the current
directory into oxlint-disable comments, keeping the reason text. Rules Oxlint
has no equivalent for are dropped. Then it runs Oxlint with the repository's
config and drops the new directives Oxlint reports as unused, for example
for rules the preset turns off.

  --check            Report what would change, write nothing.
  --no-prune         Skip the Oxlint run.
  --oxlint <command> How to run Oxlint (default: "oxlint"; "vp lint" for Vite+).
  --json             Print the summary as JSON.`;

const { values } = parseArgs({
  options: {
    check: { type: "boolean" },
    help: { type: "boolean" },
    json: { type: "boolean" },
    "no-prune": { type: "boolean" },
    oxlint: { default: "oxlint", type: "string" },
  },
});

if (values.help === true) {
  console.log(USAGE);
  process.exit(0);
}

const SOURCE = /\.(?:[cm]?[jt]sx?|astro|svelte|vue)$/;

const files = execFileSync("git", ["ls-files", "-z", "--cached"], {
  encoding: "utf-8",
  maxBuffer: 256 * 1024 * 1024,
})
  .split("\0")
  // The index still lists a tracked file that was deleted from the working tree.
  .filter((file) => SOURCE.test(file) && existsSync(file));

const outcomes: Outcome[] = [];
const notParsed: Record<string, string> = {};

const written = new Map<
  string,
  { lines: string[]; directives: Directive[]; eol: string; source: string }
>();

for (const file of files) {
  const source = readFileSync(file, "utf-8");

  if (!source.includes("biome-ignore")) {
    continue;
  }

  // shortcut: the codemod works on LF and writes a file with any CRLF back as all CRLF, fine while no repository mixes line endings.
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const lf = source.replaceAll("\r\n", "\n");
  const result = rewrite(lf, file);
  outcomes.push(...result.outcomes);

  if (result.error !== undefined) {
    notParsed[file] = result.error;
  }

  if (result.text !== lf) {
    written.set(file, {
      directives: result.directives,
      eol,
      lines: result.text.split("\n"),
      source,
    });
  }
}

const writeAll = (): void => {
  for (const [file, { eol, lines }] of written) {
    writeFileSync(file, lines.join(eol));
  }
};

const UNUSED =
  /^Unused oxlint-disable directive \(no problems were reported(?: from (?<rule>.+))?\)/;

let pruned = 0;

if (values.check !== true) {
  writeAll();

  if (values["no-prune"] !== true && written.size > 0) {
    const [command = "oxlint", ...args] = values.oxlint.split(" ");

    const run = spawnSync(
      command,
      [
        ...args,
        "--report-unused-disable-directives-severity=error",
        "--format=json",
        ...written.keys(),
      ],
      { encoding: "utf-8", maxBuffer: 256 * 1024 * 1024 }
    );

    let report:
      | {
          diagnostics: {
            filename: string;
            message: string;
            labels: { span: { line: number } }[];
          }[];
        }
      | undefined;

    try {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- SAFETY: Oxlint's JSON reporter owns this format; a missing diagnostics array takes the restore path.
      report = JSON.parse(run.stdout) as typeof report;
    } catch {
      report = undefined;
    }

    if (run.error !== undefined || !Array.isArray(report?.diagnostics)) {
      // Restore the originals, so running the codemod again can finish the job.
      for (const [file, { source }] of written) {
        writeFileSync(file, source);
      }

      console.error(
        `Oxlint did not return a JSON report, so every file was restored:\n${run.error?.message ?? `${run.stdout}${run.stderr}`}`
      );
      process.exit(1);
    }

    for (const diagnostic of report.diagnostics) {
      const unused = UNUSED.exec(diagnostic.message);

      const entry =
        written.get(diagnostic.filename) ??
        written.get(path.join(".", diagnostic.filename));

      const line = diagnostic.labels[0]?.span.line;
      const directive = entry?.directives.find((d) => d.line === line);

      if (unused === null || entry === undefined || directive === undefined) {
        continue;
      }

      const before = directive.rules.length;
      // Oxlint names the rule only when some rules of the directive are used.
      const rule = unused.groups?.rule;
      directive.rules =
        rule === undefined ? [] : directive.rules.filter((r) => r !== rule);
      pruned += before - directive.rules.length;
    }

    for (const entry of written.values()) {
      const disabled = new Set(
        entry.directives
          .filter((d) => d.kind === "disable")
          .flatMap((d) => d.rules)
      );

      for (const directive of entry.directives) {
        if (directive.kind === "enable") {
          directive.rules = directive.rules.filter((r) => disabled.has(r));
        }
      }

      for (const directive of [...entry.directives].toSorted(
        (a, b) => b.line - a.line
      )) {
        if (directive.rules.length === 0) {
          if (directive.prefix.trim() === "") {
            entry.lines.splice(directive.line - 1, 1);
          } else {
            entry.lines[directive.line - 1] = directive.prefix.trimEnd();
          }
        } else {
          entry.lines[directive.line - 1] = render(directive);
        }
      }
    }

    writeAll();
  }
}

const byResult: Record<string, number> = {};
const unknown: Record<string, number> = {};

for (const outcome of outcomes) {
  byResult[outcome.result] = (byResult[outcome.result] ?? 0) + 1;

  if (outcome.result === "unknown" || outcome.result === "unhandled") {
    unknown[outcome.biomeRule] = (unknown[outcome.biomeRule] ?? 0) + 1;
  }
}

const kept = [...written.values()].reduce(
  (sum, entry) =>
    sum + entry.directives.reduce((n, d) => n + d.rules.length, 0),
  0
);

const summary = {
  biomeRules: outcomes.length,
  converted: byResult.converted ?? 0,
  dropped: byResult.dropped ?? 0,
  files: written.size,
  keptOxlintRules: kept,
  notConverted: unknown,
  notParsed,
  prunedAsUnused: pruned,
  unhandled: byResult.unhandled ?? 0,
  unknown: byResult.unknown ?? 0,
};

if (values.json === true) {
  console.log(JSON.stringify(summary, null, 2));
} else {
  console.log(
    `${values.check === true ? "Would rewrite" : "Rewrote"} ${summary.files} files: ${summary.biomeRules} biome-ignore rules, ${summary.converted} converted, ${summary.dropped} with no Oxlint equivalent dropped, ${summary.prunedAsUnused} pruned as unused, ${summary.unknown + summary.unhandled} left for review, ${Object.keys(notParsed).length} files not parsed.`
  );

  for (const [rule, count] of Object.entries(unknown)) {
    console.log(`  not converted: ${rule} (${count})`);
  }

  for (const [file, error] of Object.entries(notParsed)) {
    console.log(`  not parsed: ${file}: ${error}`);
  }
}
