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

const normalizeWorkspaceKey = (dir: string): string =>
  dir.replace(/^\.\/+/, "").replace(/\/+$/, "") || ".";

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

const buildWorkspaces = (
  packages: Record<string, ProjectType> | undefined,
  overrides: KnipConfiguration
): Workspaces => {
  const workspaces: Workspaces = {};

  for (const [dir, pkgType] of Object.entries(packages ?? {}).toSorted(
    ([a], [b]) => a.split("/").length - b.split("/").length
  )) {
    workspaces[normalizeWorkspaceKey(dir)] = {
      includeEntryExports: pkgType !== "lib",
    };
  }

  for (const [dir, wsConfig] of Object.entries(overrides.workspaces ?? {})) {
    const key = normalizeWorkspaceKey(dir);
    workspaces[key] = { ...workspaces[key], ...wsConfig };
  }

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
  const workspaces = buildWorkspaces(options.packages, overrides);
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
    drizzle: {
      config: [],
      entry: [`drizzle{,.*}.config.{${sourceExtensions},json}`],
    },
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
