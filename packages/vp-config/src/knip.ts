import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type {
  IssueType,
  KnipConfig,
  KnipConfiguration,
  WorkspaceProjectConfig,
} from "knip";
import type { ProjectType } from "./types.ts";

export type { KnipConfig, KnipConfiguration, WorkspaceProjectConfig };

export type { ProjectType } from "./types.ts";

export interface KnipOptions {
  /** What the repository, or its root package, builds. */
  type: ProjectType;
  /** Types for monorepo packages that differ from `type`, by directory or workspace glob: `{ "packages/schema": "lib" }`. */
  packages?: Record<string, ProjectType>;
  /** Globs to ignore on top of the shared generated-code list. Like `photon()`, `vendor` matches at any depth. */
  ignorePatterns?: string[];
}

const sourceExtensions = "ts,tsx,mts,cts,js,jsx,mjs,cjs";

const baseDrizzleEntry = `drizzle{,.*}.config.{${sourceExtensions},json}`;

const drizzleConfigNameRe = /^drizzle(?:\..+)?\.config\.(?:[cm]?[jt]sx?|json)$/;

const stringOrCommentRe =
  /(?<quoted>["'`])(?:\\.|(?!\k<quoted>)[\s\S])*?\k<quoted>|\/\*[\s\S]*?\*\/|\/\/.*$/gm;

const schemaPropRe =
  /(?:["']schema["']|\bschema)\s*:\s*(?:\[(?<list>[\s\S]*?)\]|(?<quote>["'`])(?<single>(?:\\.|(?!\k<quote>)[^\\\r\n])+)\k<quote>)/g;

const schemaArrayItemRe =
  /(?:^|,)\s*(?<quote>["'`])(?<item>(?:\\.|(?!\k<quote>)[^\\\r\n])+)\k<quote>/g;

const stackFramePathRe = /(?:file:\/\/|[( ])(?<file>\/[^):\n]+?):\d+:\d+/;

const braceGroupRe = /\{(?<bodyPath>[^{}]+)\}/;

const globTokenRe = /\/\*\*|\*\*\/|\*\*|\*|\?|[\\^$+.()|[\]{}]/g;

const globTokenReplacements = new Map<string, string>([
  ["/**", "(?:/.*)?"],
  ["**/", "(?:.+/)?"],
  ["**", ".*"],
  ["*", "[^/]*"],
  ["?", "[^/]"],
]);

const skippedScanDirs = new Set([
  ".git",
  ".next",
  ".output",
  ".turbo",
  "build",
  "coverage",
  "dist",
  "node_modules",
]);

const generatedGlobs = [
  "**/gen/**",
  "**/generated/**",
  "**/__generated__/**",
  "**/*.gen.*",
  "**/*.generated.*",
];

const generatedIssueTypes: IssueType[] = [
  "duplicates",
  "enumMembers",
  "exports",
  "files",
  "namespaceMembers",
  "nsExports",
  "nsTypes",
  "types",
];

type IgnoreIssues = NonNullable<KnipConfiguration["ignoreIssues"]>;

type Workspaces = NonNullable<KnipConfiguration["workspaces"]>;

const toPosix = (filePath: string): string => filePath.replaceAll("\\", "/");

const normalizeWorkspaceKey = (dir: string): string =>
  toPosix(dir)
    .replace(/^\.\/+/, "")
    .replace(/\/+$/, "") || ".";

const isWildcardKey = (key: string): boolean =>
  key.includes("*") || key.includes("?") || key.includes("{");

const byPathDepth = (a: string, b: string): number => {
  const depthA = a.split("/").length;
  const depthB = b.split("/").length;

  if (depthA !== depthB) {
    return depthA - depthB;
  }

  const wildcardA = isWildcardKey(a);
  const wildcardB = isWildcardKey(b);

  if (wildcardA !== wildcardB) {
    return wildcardA ? -1 : 1;
  }

  return a.length - b.length;
};

const expandBraces = (pattern: string): string[] => {
  const match = braceGroupRe.exec(pattern);
  const body = match?.groups?.bodyPath;

  if (!match || body === undefined) {
    return [pattern];
  }

  return body
    .split(",")
    .flatMap((part) =>
      expandBraces(
        `${pattern.slice(0, match.index)}${part}${pattern.slice(match.index + match[0].length)}`
      )
    );
};

const singleGlobToRegExp = (pattern: string): RegExp => {
  const source = pattern.replaceAll(
    globTokenRe,
    (token) => globTokenReplacements.get(token) ?? `\\${token}`
  );

  return new RegExp(`^${source}$`);
};

const standaloneStarRe = /(?<=^|\/)\*(?=$|\/)/g;

const matchesConcretePath = (target: string, pattern: string): boolean =>
  expandBraces(pattern).some((item) => singleGlobToRegExp(item).test(target));

const matchesWildcardBranch = (branch: string, pattern: string): boolean => {
  if (branch.includes("**") && !pattern.includes("**")) {
    return false;
  }

  const starPad = "\uE000".repeat(pattern.length + 2);

  const deepPad = Array.from(
    { length: pattern.split("/").length + 2 },
    () => starPad
  ).join("/");

  const minSample = branch
    .replaceAll("/**", "")
    .replaceAll("**/", "")
    .replaceAll("**", "")
    .replaceAll(standaloneStarRe, "\uE002")
    .replaceAll("*", "")
    .replaceAll("?", "\uE001");

  const maxSample = branch
    .replaceAll("**", deepPad)
    .replaceAll("*", starPad)
    .replaceAll("?", "\uE001");

  return (
    matchesConcretePath(minSample, pattern) &&
    matchesConcretePath(maxSample, pattern)
  );
};

const matchesWorkspacePattern = (target: string, pattern: string): boolean => {
  if (target === pattern) {
    return true;
  }

  if (!isWildcardKey(pattern)) {
    return false;
  }

  if (isWildcardKey(target)) {
    return expandBraces(target).every((branch) =>
      matchesWildcardBranch(branch, pattern)
    );
  }

  return matchesConcretePath(target, pattern);
};

const expandIgnorePattern = (pattern: string): string => {
  const negated = pattern.startsWith("!");
  const raw = (negated ? pattern.slice(1) : pattern).replace(/\/$/, "");
  const anchored = raw.includes("/") ? raw : `**/${raw}`;
  const expanded = anchored.endsWith("/**") ? anchored : `${anchored}{,/**}`;

  return `${negated ? "!" : ""}${expanded}`;
};

const toArray = (value: string | string[] | undefined): string[] => {
  if (value === undefined) {
    return [];
  }

  return Array.isArray(value) ? value : [value];
};

const stripComments = (source: string): string =>
  source.replaceAll(stringOrCommentRe, (match, quoted: string | undefined) =>
    quoted === undefined ? "" : match
  );

const resolveCallerRootDir = (): string => {
  const selfPath = import.meta.filename;

  for (const line of (new Error("caller").stack ?? "").split("\n")) {
    const rawPath = stackFramePathRe.exec(line)?.groups?.file;

    if (
      rawPath !== undefined &&
      rawPath !== selfPath &&
      !rawPath.includes("/node_modules/")
    ) {
      return path.dirname(rawPath);
    }
  }

  return process.cwd();
};

const findDrizzleConfigFiles = (
  dir: string,
  found: string[] = []
): string[] => {
  let entries;

  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return found;
  }

  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (!skippedScanDirs.has(entry.name)) {
        findDrizzleConfigFiles(path.join(dir, entry.name), found);
      }
    } else if (entry.isFile() && drizzleConfigNameRe.test(entry.name)) {
      found.push(path.join(dir, entry.name));
    }
  }

  return found;
};

const extractSchemaLiterals = (source: string): string[] => {
  const cleaned = stripComments(source);
  const literals: string[] = [];

  for (const match of cleaned.matchAll(schemaPropRe)) {
    const single = match.groups?.single;

    if (single !== undefined) {
      literals.push(single);
      continue;
    }

    for (const item of (match.groups?.list ?? "").matchAll(schemaArrayItemRe)) {
      const value = item.groups?.item;

      if (value !== undefined) {
        literals.push(value);
      }
    }
  }

  return literals;
};

const findOwningWorkspaceDir = (startDir: string, rootDir: string): string => {
  let current = startDir;

  while (current.startsWith(rootDir) && current !== rootDir) {
    if (existsSync(path.join(current, "package.json"))) {
      return current;
    }

    const parent = path.dirname(current);

    if (parent === current) {
      break;
    }

    current = parent;
  }

  return rootDir;
};

interface DiscoveredDrizzleSchemas {
  root: string[];
  workspaces: Map<string, string[]>;
}

const resolveSchemaPattern = (
  literal: string,
  configDir: string,
  wsDir: string
): string | undefined => {
  if (literal.includes("node_modules")) {
    return undefined;
  }

  const resolved = path.resolve(configDir, literal);
  const relToWs = toPosix(path.relative(wsDir, resolved));

  if (relToWs.startsWith("..")) {
    return undefined;
  }

  if (isWildcardKey(literal)) {
    return relToWs;
  }

  const stat = statSync(resolved, { throwIfNoEntry: false });

  if (stat === undefined) {
    return undefined;
  }

  if (stat.isDirectory()) {
    return `${relToWs}/**/*.{${sourceExtensions}}`;
  }

  return stat.isFile() ? relToWs : undefined;
};

const discoverDrizzleSchemas = (rootDir: string): DiscoveredDrizzleSchemas => {
  const rootSchemas = new Set<string>();
  const workspaceSchemas = new Map<string, Set<string>>();

  for (const configFile of findDrizzleConfigFiles(rootDir)) {
    let source = "";

    try {
      source = readFileSync(configFile, "utf-8");
    } catch {
      continue;
    }

    const configDir = path.dirname(configFile);
    const wsDir = findOwningWorkspaceDir(configDir, rootDir);
    const wsKey = normalizeWorkspaceKey(path.relative(rootDir, wsDir));

    for (const literal of extractSchemaLiterals(source)) {
      const pattern = resolveSchemaPattern(literal, configDir, wsDir);

      if (!pattern) {
        continue;
      }

      if (wsKey === ".") {
        rootSchemas.add(pattern);
      } else {
        const set = workspaceSchemas.get(wsKey) ?? new Set<string>();
        set.add(pattern);
        workspaceSchemas.set(wsKey, set);
      }
    }
  }

  return {
    root: [...rootSchemas],
    workspaces: new Map(
      [...workspaceSchemas.entries()].map(([k, v]) => [k, [...v]])
    ),
  };
};

interface DrizzlePluginEntryConfig {
  config: string[];
  entry: string[];
}

const buildDrizzlePluginConfig = (
  schemaEntries: string[]
): DrizzlePluginEntryConfig => ({
  config: [],
  entry: [baseDrizzleEntry, ...schemaEntries],
});

const buildIgnoreIssues = (extra?: IgnoreIssues): IgnoreIssues => {
  const ignoreIssues: IgnoreIssues = {};

  for (const glob of generatedGlobs) {
    ignoreIssues[glob] = generatedIssueTypes;
  }

  for (const [glob, types] of Object.entries(extra ?? {})) {
    ignoreIssues[glob] = [
      ...new Set([...(ignoreIssues[glob] ?? []), ...types]),
    ];
  }

  return ignoreIssues;
};

const applyRootWorkspaceFields = (
  workspaces: Workspaces,
  overrides: KnipConfiguration
): void => {
  const rootFields: WorkspaceProjectConfig = {
    ...(overrides.entry !== undefined && { entry: overrides.entry }),
    ...(overrides.project !== undefined && { project: overrides.project }),
    ...(overrides.paths !== undefined && { paths: overrides.paths }),
  };

  if (
    Object.keys(workspaces).length > 0 &&
    Object.keys(rootFields).length > 0
  ) {
    workspaces["."] = { ...rootFields, ...workspaces["."] };
  }
};

const buildWorkspaces = (
  packages: Record<string, ProjectType> | undefined,
  overrides: KnipConfiguration,
  workspaceDrizzleSchemas: Map<string, string[]>
): Workspaces => {
  const workspaces: Workspaces = {};

  const sortedPackages = Object.entries(packages ?? {})
    .map(([dir, pkgType]) => [normalizeWorkspaceKey(dir), pkgType] as const)
    .toSorted(([a], [b]) => byPathDepth(b, a));

  const sortedOverrides = Object.entries(overrides.workspaces ?? {})
    .map(([dir, wsConfig]) => [normalizeWorkspaceKey(dir), wsConfig] as const)
    .toSorted(([a], [b]) => byPathDepth(a, b));

  const exactOverrides = new Map<string, WorkspaceProjectConfig>();

  for (const [key, wsConfig] of sortedOverrides) {
    const prev = exactOverrides.get(key);
    exactOverrides.set(key, prev ? { ...prev, ...wsConfig } : { ...wsConfig });
  }

  const allKeys = new Set<string>([
    ...sortedPackages.map(([key]) => key).toReversed(),
    ...sortedOverrides.map(([key]) => key),
    ...(overrides.drizzle === false ? [] : workspaceDrizzleSchemas.keys()),
  ]);

  for (const key of allKeys) {
    const matchedPkg = sortedPackages.find(([pattern]) =>
      matchesWorkspacePattern(key, pattern)
    );

    const inheritedOverrides: WorkspaceProjectConfig = {};

    for (const [pattern, wsConfig] of sortedOverrides) {
      if (pattern !== key && matchesWorkspacePattern(key, pattern)) {
        Object.assign(inheritedOverrides, wsConfig);
      }
    }

    const directOverride = exactOverrides.get(key);
    const schemaEntries = workspaceDrizzleSchemas.get(key);

    const canAttachDrizzle =
      schemaEntries !== undefined &&
      overrides.drizzle !== false &&
      inheritedOverrides.drizzle === undefined &&
      directOverride?.drizzle === undefined;

    workspaces[key] = {
      ...(matchedPkg !== undefined && {
        includeEntryExports: matchedPkg[1] !== "lib",
      }),
      ...inheritedOverrides,
      ...directOverride,
      ...(canAttachDrizzle && {
        drizzle: buildDrizzlePluginConfig(schemaEntries),
      }),
    };
  }

  applyRootWorkspaceFields(workspaces, overrides);

  return workspaces;
};

/**
 * Photon's shared Knip config: `export default knip({ type: "service" })` in knip.ts.
 * `overrides` merges on top: `workspaces` and `ignoreIssues` merge by key, `ignore` appends
 * after `options.ignorePatterns`, and root `entry`/`project`/`paths` move into `workspaces["."]`
 * when `workspaces` is present so Knip still applies them to the root workspace.
 */
export const knip = (
  options: KnipOptions,
  overrides: KnipConfiguration = {}
): KnipConfiguration => {
  const drizzleSchemas = discoverDrizzleSchemas(resolveCallerRootDir());

  const workspaces = buildWorkspaces(
    options.packages,
    overrides,
    drizzleSchemas.workspaces
  );

  const hasWorkspaces = Object.keys(workspaces).length > 0;

  const {
    entry,
    ignore: overrideIgnore,
    ignoreIssues: overrideIgnoreIssues,
    paths,
    project,
    workspaces: _workspaces,
    ...restOverrides
  } = overrides;

  const ignore = [
    ...(options.ignorePatterns ?? []).map(expandIgnorePattern),
    ...toArray(overrideIgnore),
  ];

  return {
    drizzle: buildDrizzlePluginConfig(drizzleSchemas.root),
    ignoreExportsUsedInFile: true,
    includeEntryExports: options.type !== "lib",
    node: {
      entry: [
        `src/{bin,*-index}.{${sourceExtensions}}`,
        `{scripts,bin}/**/*.{${sourceExtensions}}`,
        `**/*.{test,spec,test-d,spec-d,e2e}.{${sourceExtensions}}`,
        `**/__mocks__/**/*.{${sourceExtensions}}`,
      ],
    },
    oxfmt: true,
    oxlint: true,
    vitest: {
      config: [
        `vitest{,.*}.config.{${sourceExtensions}}`,
        `vitest.{workspace,projects}.{${sourceExtensions},json}`,
      ],
    },
    ...(ignore.length > 0 && { ignore }),
    ...(!hasWorkspaces && entry !== undefined && { entry }),
    ...(!hasWorkspaces && project !== undefined && { project }),
    ...(!hasWorkspaces && paths !== undefined && { paths }),
    ...restOverrides,
    ignoreIssues: buildIgnoreIssues(overrideIgnoreIssues),
    ...(hasWorkspaces && { workspaces }),
  };
};
