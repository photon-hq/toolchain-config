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

const BIOME =
  /(?<opener>\/\/|\/\*\*?)\s*biome-ignore(?<kind>-all|-start|-end)?\s(?<rest>.*)$/;
// A line that holds only comments: a line comment, or block comment text with no code after its `*/`.
const COMMENT_ONLY =
  /^\s*(?:\/\/.*|(?:\{?\/\*|\*(?!\/))(?:(?!\*\/).)*(?:\*\/\}?\s*)?|\*\/\}?\s*)$/;
// shortcut: finds only strings that open on the same line, not multi-line template literals or regex literals; parse the file if a repository needs those.
const STRINGS = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g;
const QUOTE = /["'`]/;

const kinds: Record<string, Directive["kind"]> = {
  "": "disable-next-line",
  "-all": "disable",
  "-end": "enable",
  "-start": "disable",
};

interface Parsed extends Omit<Directive, "line"> {
  /** A biome-ignore-all: off for the whole file. */
  all: boolean;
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

const parse = (line: string): Parsed | undefined => {
  const match = BIOME.exec(line);
  const rest = match?.groups?.rest ?? "";
  const colon = rest.indexOf(":");
  const tokens = rest.slice(0, colon).trim();
  if (match === null || colon === -1 || tokens === "") {
    return undefined;
  }
  const prefix = line.slice(0, match.index);
  if (QUOTE.test(prefix.replaceAll(STRINGS, ""))) {
    return undefined;
  }
  const kind = match.groups?.kind ?? "";
  const isBlock = match.groups?.opener !== "//";
  const text = rest.slice(colon + 1).trim();
  const end = text.indexOf("*/");
  const closer =
    isBlock && end !== -1 ? text.slice(end).replaceAll(/\s+/g, "") : "";
  const closed = closer === "*/" || closer === "*/}";
  const { keep, outcomes, rules } = mapTokens(tokens, isBlock && !closed);
  return {
    all: kind === "-all",
    closer: closed ? ` ${closer}` : "",
    kind: kinds[kind] ?? "disable-next-line",
    opener: isBlock ? "/*" : "//",
    outcomes,
    ownLine: prefix.trim() === "" || prefix.trim() === "{",
    prefix,
    reason: closed ? text.slice(0, end).trim() : text,
    rules,
    unhandled: keep,
  };
};

export const render = (d: Omit<Directive, "line">): string =>
  `${d.prefix}${d.opener} oxlint-${d.kind} ${d.rules.join(", ")}${d.reason === "" || d.kind === "enable" ? "" : ` -- ${d.reason}`}${d.closer}`;

// An Oxlint or ESLint next-line directive already in the file. A new directive above it would suppress it, not the code.
const NEXT_LINE = /\b(?:oxlint|eslint)-disable-next-line\b/;

const isCommentLine = (line: string, parsed: Parsed | undefined): boolean =>
  line.trim() === "" ||
  ((parsed === undefined || parsed.unhandled) && COMMENT_ONLY.test(line));

const opensBlock = (line: string): boolean =>
  !line.trim().startsWith("//") &&
  line.lastIndexOf("/*") > line.lastIndexOf("*/");

// A line inside a multi-line block comment keeps it open, closes it, or closes it with code after the comment.
const blockEnd = (line: string): "closed" | "code" | "open" => {
  const close = line.indexOf("*/");
  if (close === -1) {
    return "open";
  }
  return line
    .slice(close + 2)
    .replace(/^\}/, "")
    .trim() === ""
    ? "closed"
    : "code";
};

/**
 * Biome suppresses the next node, Oxlint the next line. Moves past blank and
 * comment lines to the code line, merging biome-ignore comments and keeping
 * range comments in place on the way. blocked: the directive can't go right
 * above the code, because a comment ends on the code line or a next-line
 * directive is already in the way.
 */
const mergeUntilCode = (
  lines: string[],
  start: number,
  first: Parsed
): {
  between: (Parsed | string)[];
  blocked: boolean;
  end: number;
  outcomes: Outcome[];
  reason: string;
  rules: string[];
} => {
  const rules = new Set(first.rules);
  const reasons = first.reason === "" ? [] : [first.reason];
  const between: (Parsed | string)[] = [];
  const outcomes: Outcome[] = [];
  let inBlock = false;
  let blocked = false;
  let i = start;
  while (i < lines.length && !blocked) {
    const next = lines[i] ?? "";
    const parsed = inBlock ? undefined : parse(next);
    const handled = parsed !== undefined && parsed.ownLine && !parsed.unhandled;
    if (inBlock) {
      const end = blockEnd(next);
      inBlock = end === "open";
      blocked = end === "code";
      between.push(next);
    } else if (handled && parsed.kind === "disable-next-line") {
      outcomes.push(...parsed.outcomes);
      for (const r of parsed.rules) {
        rules.add(r);
      }
      if (parsed.reason !== "") {
        reasons.push(parsed.reason);
      }
    } else if (handled) {
      outcomes.push(...parsed.outcomes);
      between.push(parsed);
    } else if (isCommentLine(next, parsed)) {
      blocked = parsed === undefined && NEXT_LINE.test(next);
      outcomes.push(...(parsed?.outcomes ?? []));
      between.push(next);
      inBlock = opensBlock(next);
    } else {
      break;
    }
    i += 1;
  }
  return {
    between,
    blocked,
    end: i,
    outcomes,
    reason: reasons.join("; "),
    rules: [...rules],
  };
};

/** Rewrites every biome-ignore comment in a file into an Oxlint directive. */
export const rewrite = (
  source: string
): { text: string; directives: Directive[]; outcomes: Outcome[] } => {
  const lines = source.split("\n");
  const out: string[] = [];
  const directives: Directive[] = [];
  const outcomes: Outcome[] = [];
  // Rules a biome-ignore-all turns off for the whole file, so a range end must not turn them back on.
  const fileWide = new Set<string>();
  const emit = (d: Parsed): void => {
    const rules =
      d.kind === "enable" ? d.rules.filter((r) => !fileWide.has(r)) : d.rules;
    if (d.all) {
      for (const r of d.rules) {
        fileWide.add(r);
      }
    }
    if (rules.length === 0) {
      if (!d.ownLine) {
        out.push(d.prefix.trimEnd());
      }
      return;
    }
    const { closer, kind, opener, prefix, reason } = d;
    const directive = { closer, kind, opener, prefix, reason, rules };
    directives.push({ ...directive, line: out.length + 1 });
    out.push(render(directive));
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    const parsed = parse(line);
    i += 1;
    if (parsed === undefined || parsed.unhandled) {
      outcomes.push(...(parsed?.outcomes ?? []));
      out.push(line);
      continue;
    }
    if (!(parsed.kind === "disable-next-line" && parsed.ownLine)) {
      outcomes.push(...parsed.outcomes);
      emit(parsed);
      continue;
    }
    const merged = mergeUntilCode(lines, i, parsed);
    if (merged.blocked) {
      outcomes.push(
        ...parsed.outcomes.map((o) => ({ ...o, result: "unhandled" as const }))
      );
      out.push(line);
      continue;
    }
    outcomes.push(...parsed.outcomes, ...merged.outcomes);
    i = merged.end;
    for (const item of merged.between) {
      if (typeof item === "string") {
        out.push(item);
      } else {
        emit(item);
      }
    }
    emit({ ...parsed, reason: merged.reason, rules: merged.rules });
  }
  return { directives, outcomes, text: out.join("\n") };
};
