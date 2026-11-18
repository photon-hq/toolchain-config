import path from "node:path";
import { parseSync, Visitor } from "oxc-parser";
import type { Comment } from "oxc-parser";
import { biomeToOxlint } from "./biome-rules.ts";

export interface Directive {
  /** 1-based line of the directive in the rewritten text. */
  line: number;
  /** Text before the comment: indentation, or code for a trailing comment. */
  prefix: string;
  opener: "//" | "/*" | "{/*";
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

const kinds = new Map<string, Directive["kind"]>([
  ["-all", "disable"],
  ["-end", "enable"],
  ["-start", "disable"],
]);

type Edit = Omit<Directive, "line">;

interface Parsed extends Edit {
  /** A biome-ignore-all: off for the whole file. */
  all: boolean;
  /** Where code after the comment can start: past the `}` of a JSX comment. */
  end: number;
  outcomes: Outcome[];
  unhandled: boolean;
}

interface MappedRule {
  rules: string[];
  outcome: Outcome;
}

const mapRule = (token: string): MappedRule => {
  const name = token.replace(/\(.*\)$/, "");
  const parts = name.split("/");
  const rule = parts.at(-1) ?? name;

  if (parts.length < 3 || !(parts[0] === "lint" || parts[0] === "assist")) {
    return { outcome: { biomeRule: name, result: "unhandled" }, rules: [] };
  }

  const mapped = biomeToOxlint.get(rule);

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
): Pick<Parsed, "unhandled" | "outcomes" | "rules"> => {
  const mapped = tokens.split(/\s+/).map(mapRule);

  const unhandled =
    unclosed ||
    mapped.some(
      (m) => m.outcome.result === "unknown" || m.outcome.result === "unhandled"
    );

  return {
    outcomes: mapped.map((m) =>
      unhandled && m.outcome.result !== "unknown"
        ? { ...m.outcome, result: "unhandled" as const }
        : m.outcome
    ),
    rules: [...new Set(mapped.flatMap((m) => m.rules))],
    unhandled,
  };
};

/** Reads a biome-ignore suppression from a comment token. `jsx` holds the spans of JSX braces with no expression in them. */
const read = (
  c: Comment,
  source: string,
  jsx: [number, number][]
): Parsed | undefined => {
  const match = BIOME.exec(c.value);
  const rest = match?.groups?.rest ?? "";
  const colon = rest.indexOf(":");
  const tokens = rest.slice(0, colon).trim();

  if (match === null || colon === -1 || tokens === "") {
    return undefined;
  }

  // A JSX comment, `{/* … */}`: the braces belong to the comment when they hold nothing else.
  const box =
    c.type === "Block"
      ? jsx.find(
          ([s, e]) =>
            s < c.start &&
            c.end < e &&
            source.slice(s + 1, e - 1).trim() === source.slice(c.start, c.end)
        )
      : undefined;

  const [from, to] = box ?? [c.start, c.end];

  const [open, close] =
    box === undefined ? (["/*", " */"] as const) : (["{/*", " */}"] as const);

  const before = source.slice(source.lastIndexOf("\n", from) + 1, from);
  const eol = source.indexOf("\n", to);
  const after = source.slice(to, eol === -1 ? source.length : eol).trim();
  const closed = !c.value.includes("\n") && after === "";
  const kind = match.groups?.kind ?? "";

  return {
    ...mapTokens(tokens, !closed),
    all: kind === "-all",
    closer: c.type === "Block" ? close : "",
    end: to,
    kind: kinds.get(kind) ?? "disable-next-line",
    opener: c.type === "Block" ? open : "//",
    prefix: before,
    reason: rest.slice(colon + 1).trim(),
  };
};

export const render = (d: Omit<Directive, "line">): string =>
  `${d.prefix}${d.opener} oxlint-${d.kind} ${d.rules.join(", ")}${d.reason === "" || d.kind === "enable" ? "" : ` -- ${d.reason}`}${d.closer}`;

interface RewriteResult {
  text: string;
  directives: Directive[];
  outcomes: Outcome[];
  error?: string;
}

/** Applies the edits by line: replacement lines (an empty list deletes the line), and a directive above a code line. */
const apply = (
  lines: string[],
  replaced: Map<number, Edit | string[]>,
  above: Map<number, Edit>
): Pick<RewriteResult, "text" | "directives"> => {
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

    const replacement = replaced.get(i);

    if (Array.isArray(replacement)) {
      out.push(...replacement);
    } else if (replacement !== undefined) {
      emit(replacement);
    } else if (line !== undefined) {
      out.push(line);
    }
  }

  return { directives, text: out.join("\n") };
};

/** Rewrites every biome-ignore comment in a file into an Oxlint directive. A file oxc-parser can't parse comes back unchanged, with the error. */
export const rewrite = (source: string, filename: string): RewriteResult => {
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

  const { comments, errors, program } = parseSync(filename, source);
  const [error] = errors;

  if (error !== undefined) {
    const line = lineOf(error.labels[0]?.start ?? 0) + 1;

    return unchanged(`${error.message} (line ${line})`);
  }

  const jsx: [number, number][] = [];
  new Visitor({
    JSXExpressionContainer: (node) => {
      if (node.expression.type === "JSXEmptyExpression") {
        jsx.push([node.start, node.end]);
      }
    },
  }).visit(program);

  // Spans that hold no code: comment tokens, and JSX braces with only comments in them.
  const spans = new Map<number, number>([
    ...comments.map((c): [number, number] => [c.start, c.end]),
    ...jsx,
  ]);

  // The first code token after a position. Skipping only whitespace and those spans means literal text never counts.
  const codeAfter = (from: number): number => {
    let at = from;

    while (spans.has(at) || /\s/u.test(source.charAt(at))) {
      at = spans.get(at) ?? at + 1;
    }

    return at;
  };

  const lines = source.split("\n");
  const outcomes: Outcome[] = [];
  const replaced = new Map<number, Edit | string[]>();
  const above = new Map<number, Edit>();
  // Rules a biome-ignore-all turns off for the whole file, so a range end must not turn them back on.
  const fileWide = new Set<string>();

  for (const comment of comments) {
    const d = read(comment, source, jsx);

    if (d === undefined) {
      continue;
    }

    const ownLine = d.prefix.trim() === "";
    const nextLine = d.kind === "disable-next-line" && ownLine;
    const code = codeAfter(d.end);
    const line = code < source.length ? lineOf(code) : lines.length;
    const lineStart = lineStarts[line] ?? source.length;

    // Placement isn't safe when a next-line directive is in the way, or a comment ends on the code line.
    const blocked =
      nextLine &&
      (comments.some(
        (c) => c.start >= d.end && c.start < code && NEXT_LINE.test(c.value)
      ) ||
        [...spans].some(([s, e]) => s < lineStart && e > lineStart));

    outcomes.push(
      ...d.outcomes.map((o) =>
        blocked && o.result !== "unknown"
          ? { ...o, result: "unhandled" as const }
          : o
      )
    );

    if (d.unhandled || blocked) {
      continue;
    }

    if (!nextLine) {
      const rules = d.rules.filter(
        (r) => d.kind !== "enable" || !fileWide.has(r)
      );

      for (const r of d.all ? d.rules : []) {
        fileWide.add(r);
      }

      const empty = ownLine ? [] : [d.prefix.trimEnd()];
      replaced.set(
        lineOf(comment.start),
        rules.length > 0 ? { ...d, rules } : empty
      );
      continue;
    }

    replaced.set(lineOf(comment.start), []);
    const merged = above.get(line);
    above.set(
      line,
      merged === undefined
        ? d
        : {
            ...merged,
            reason: [merged.reason, d.reason]
              .filter((r) => r !== "")
              .join("; "),
            rules: [...new Set([...merged.rules, ...d.rules])],
          }
    );
  }

  return { ...apply(lines, replaced, above), outcomes };
};
