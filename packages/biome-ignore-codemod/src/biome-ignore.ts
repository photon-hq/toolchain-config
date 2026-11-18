import path from "node:path";
import { parseSync } from "oxc-parser";
import type { Comment } from "oxc-parser";
import { biomeToOxlint } from "./biome-rules.ts";

export interface Directive {
  /** 1-based line of the directive in the rewritten text. */
  line: number;
  /** Text before the comment: indentation, or code for a trailing comment. */
  prefix: string;
  opener: "//" | "/*";
  closer: string;
  kind: "disable" | "disable-next-line" | "enable";
  rules: string[];
  reason: string;
}

export interface Outcome {
  biomeRule: string;
  /** converted: became an Oxlint directive. dropped: Oxlint has no equivalent. unknown: not in the rule map, left as is. unhandled: left as is. */
  result: "converted" | "dropped" | "unhandled" | "unknown";
}

const BIOME = /^\*?\s*biome-ignore(?<kind>-all|-start|-end)?\s(?<rest>.*)$/su;
// An Oxlint or ESLint next-line directive already in the file. A new directive above it would suppress it, not the code.
const NEXT_LINE = /^\s*(?:oxlint|eslint)-disable-next-line\b/u;
// oxc-parser picks the language from the extension, and reads any other file as JavaScript.
const PARSED = /\.(?:[cm]?[jt]s|[jt]sx)$/u;

const kinds: Record<string, Directive["kind"]> = {
  "": "disable-next-line",
  "-all": "disable",
  "-end": "enable",
  "-start": "disable",
};

type Edit = Omit<Directive, "line">;

interface Parsed extends Edit {
  /** A biome-ignore-all: off for the whole file. */
  all: boolean;
  /** Where code after the comment can start: past the `}` of a JSX comment. */
  end: number;
  ownLine: boolean;
  outcomes: Outcome[];
  unhandled: boolean;
}

const mapRule = (token: string): { rules: string[]; outcome: Outcome } => {
  const name = token.replace(/\(.*\)$/, "");
  const parts = name.split("/");
  const rule = parts.at(-1) ?? name;
  if (parts.length < 3 || !(parts[0] === "lint" || parts[0] === "assist")) {
    return { outcome: { biomeRule: name, result: "unhandled" }, rules: [] };
  }
  const mapped = biomeToOxlint[rule];
  if (mapped === undefined) {
    return { outcome: { biomeRule: name, result: "unknown" }, rules: [] };
  }
  return {
    outcome: {
      biomeRule: name,
      result: mapped.length > 0 ? "converted" : "dropped",
    },
    rules: mapped,
  };
};

// A block comment that doesn't close on its line, or one naming a rule the codemod can't convert, stays as it is.
const mapTokens = (
  tokens: string,
  unclosed: boolean
): { keep: boolean; outcomes: Outcome[]; rules: string[] } => {
  const mapped = tokens.split(/\s+/).map(mapRule);
  const keep =
    unclosed ||
    mapped.some(
      (m) => m.outcome.result === "unknown" || m.outcome.result === "unhandled"
    );
  return {
    keep,
    outcomes: mapped.map((m) =>
      keep && m.outcome.result !== "unknown"
        ? { ...m.outcome, result: "unhandled" as const }
        : m.outcome
    ),
    rules: [...new Set(mapped.flatMap((m) => m.rules))],
  };
};

/** Reads a biome-ignore suppression from a comment token. */
const read = (c: Comment, source: string): Parsed | undefined => {
  const match = BIOME.exec(c.value);
  const rest = match?.groups?.rest ?? "";
  const colon = rest.indexOf(":");
  const tokens = rest.slice(0, colon).trim();
  if (match === null || colon === -1 || tokens === "") {
    return undefined;
  }
  const before = source.slice(source.lastIndexOf("\n", c.start) + 1, c.start);
  const eol = source.indexOf("\n", c.end);
  const after = source.slice(c.end, eol === -1 ? source.length : eol).trim();
  const closed = !c.value.includes("\n") && (after === "" || after === "}");
  const kind = match.groups?.kind ?? "";
  const { keep, outcomes, rules } = mapTokens(tokens, !closed);
  return {
    all: kind === "-all",
    closer: c.type === "Block" ? ` */${after}` : "",
    end: c.end + (after === "}" ? source.indexOf("}", c.end) - c.end + 1 : 0),
    kind: kinds[kind] ?? "disable-next-line",
    opener: c.type === "Block" ? "/*" : "//",
    outcomes,
    ownLine: before.trim() === "" || before.trim() === "{",
    prefix: before,
    reason: rest.slice(colon + 1).trim(),
    rules,
    unhandled: keep,
  };
};

export const render = (d: Omit<Directive, "line">): string =>
  `${d.prefix}${d.opener} oxlint-${d.kind} ${d.rules.join(", ")}${d.reason === "" || d.kind === "enable" ? "" : ` -- ${d.reason}`}${d.closer}`;

/** Applies the edits by line: a replacement (null deletes the line), and a directive above a code line. */
const apply = (
  lines: string[],
  replaced: Map<number, Edit | string | null>,
  above: Map<number, Edit>
): { text: string; directives: Directive[] } => {
  const out: string[] = [];
  const directives: Directive[] = [];
  const emit = (d: Edit): void => {
    directives.push({ ...d, line: out.length + 1 });
    out.push(render(d));
  };
  for (const [i, line] of [...lines, undefined].entries()) {
    const merged = above.get(i);
    if (merged !== undefined && merged.rules.length > 0) {
      emit(merged);
    }
    const replacement = replaced.has(i) ? replaced.get(i) : line;
    if (typeof replacement === "string") {
      out.push(replacement);
    } else if (replacement !== null && replacement !== undefined) {
      emit(replacement);
    }
  }
  return { directives, text: out.join("\n") };
};

/** Rewrites every biome-ignore comment in a file into an Oxlint directive. A file oxc-parser can't parse comes back unchanged, with the error. */
export const rewrite = (
  source: string,
  filename: string
): {
  text: string;
  directives: Directive[];
  outcomes: Outcome[];
  error?: string;
} => {
  const lineStarts = [
    0,
    ...[...source.matchAll(/\n/gu)].map((m) => m.index + 1),
  ];
  const lineOf = (offset: number): number =>
    lineStarts.findLastIndex((start) => start <= offset);
  const unchanged = (error: string): ReturnType<typeof rewrite> => ({
    directives: [],
    error,
    outcomes: [],
    text: source,
  });
  if (!PARSED.test(filename)) {
    return unchanged(
      `oxc-parser has no parser for ${path.extname(filename)} files`
    );
  }
  const { comments, errors } = parseSync(filename, source);
  const [error] = errors;
  if (error !== undefined) {
    const at = error.labels[0]?.start ?? 0;
    return unchanged(`${error.message} (line ${lineOf(at) + 1})`);
  }
  const commentAt = new Map(comments.map((c) => [c.start, c]));
  // The first code token after a position. Skipping only whitespace and comment tokens means literal text never counts.
  const codeAfter = (from: number): number => {
    let at = from;
    while (at < source.length) {
      const comment = commentAt.get(at);
      if (comment === undefined && !/\s/u.test(source.charAt(at))) {
        break;
      }
      at = comment?.end ?? at + 1;
    }
    return at;
  };
  const lines = source.split("\n");
  const outcomes: Outcome[] = [];
  const replaced = new Map<number, Edit | string | null>();
  const above = new Map<number, Edit>();
  // Rules a biome-ignore-all turns off for the whole file, so a range end must not turn them back on.
  const fileWide = new Set<string>();
  for (const comment of comments) {
    const d = read(comment, source);
    if (d === undefined || d.unhandled) {
      outcomes.push(...(d?.outcomes ?? []));
      continue;
    }
    const { closer, kind, opener, prefix, reason } = d;
    if (kind !== "disable-next-line" || !d.ownLine) {
      outcomes.push(...d.outcomes);
      const rules = d.rules.filter(
        (r) => kind !== "enable" || !fileWide.has(r)
      );
      for (const r of d.all ? d.rules : []) {
        fileWide.add(r);
      }
      const empty = d.ownLine ? null : prefix.trimEnd();
      replaced.set(
        lineOf(comment.start),
        rules.length > 0
          ? { closer, kind, opener, prefix, reason, rules }
          : empty
      );
      continue;
    }
    const code = codeAfter(d.end);
    const line = code < source.length ? lineOf(code) : lines.length;
    const lineStart = lineStarts[line] ?? source.length;
    // Placement isn't safe when a next-line directive is in the way, or a comment ends on the code line.
    const blocked = comments.some(
      (c) =>
        (c.start >= d.end && c.start < code && NEXT_LINE.test(c.value)) ||
        (c.start < lineStart && c.end > lineStart)
    );
    outcomes.push(
      ...d.outcomes.map((o) =>
        blocked ? { ...o, result: "unhandled" as const } : o
      )
    );
    if (blocked) {
      continue;
    }
    replaced.set(lineOf(comment.start), null);
    const merged = above.get(line);
    above.set(
      line,
      merged === undefined
        ? { closer, kind, opener, prefix, reason, rules: d.rules }
        : {
            ...merged,
            reason: [merged.reason, reason].filter((r) => r !== "").join("; "),
            rules: [...new Set([...merged.rules, ...d.rules])],
          }
    );
  }
  return { ...apply(lines, replaced, above), outcomes };
};
