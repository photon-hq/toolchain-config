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
  const isBlock = match.groups?.opener !== "//";
  const text = rest.slice(colon + 1).trim();
  const end = text.indexOf("*/");
  const closer =
    isBlock && end !== -1 ? text.slice(end).replaceAll(/\s+/g, "") : "";
  const closed = closer === "*/" || closer === "*/}";
  const { keep, outcomes, rules } = mapTokens(tokens, isBlock && !closed);
  return {
    closer: closed ? ` ${closer}` : "",
    kind: kinds[match.groups?.kind ?? ""] ?? "disable-next-line",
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

/**
 * Biome suppresses the next node, Oxlint the next line. Moves past blank and
 * comment lines to the code line, merging biome-ignore comments on the way.
 */
const mergeUntilCode = (
  lines: string[],
  start: number,
  first: Parsed,
  outcomes: Outcome[]
): { between: string[]; end: number; reason: string; rules: string[] } => {
  const rules = new Set(first.rules);
  const reasons = first.reason === "" ? [] : [first.reason];
  const between: string[] = [];
  let i = start;
  while (i < lines.length) {
    const next = lines[i] ?? "";
    const parsed = parse(next);
    if (
      parsed?.kind === "disable-next-line" &&
      parsed.ownLine &&
      !parsed.unhandled
    ) {
      outcomes.push(...parsed.outcomes);
      for (const r of parsed.rules) {
        rules.add(r);
      }
      if (parsed.reason !== "") {
        reasons.push(parsed.reason);
      }
    } else if (
      next.trim() === "" ||
      ((parsed === undefined || parsed.unhandled) && COMMENT_ONLY.test(next))
    ) {
      outcomes.push(...(parsed?.outcomes ?? []));
      between.push(next);
    } else {
      break;
    }
    i += 1;
  }
  return { between, end: i, reason: reasons.join("; "), rules: [...rules] };
};

/** Rewrites every biome-ignore comment in a file into an Oxlint directive. */
export const rewrite = (
  source: string
): { text: string; directives: Directive[]; outcomes: Outcome[] } => {
  const lines = source.split("\n");
  const out: string[] = [];
  const directives: Directive[] = [];
  const outcomes: Outcome[] = [];
  const emit = (d: Parsed): void => {
    const { closer, kind, opener, prefix, reason, rules } = d;
    const directive = { closer, kind, opener, prefix, reason, rules };
    directives.push({ ...directive, line: out.length + 1 });
    out.push(render(directive));
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    const parsed = parse(line);
    i += 1;
    outcomes.push(...(parsed?.outcomes ?? []));
    if (parsed === undefined || parsed.unhandled) {
      out.push(line);
      continue;
    }
    if (!(parsed.kind === "disable-next-line" && parsed.ownLine)) {
      if (parsed.rules.length > 0) {
        emit(parsed);
      } else if (!parsed.ownLine) {
        out.push(parsed.prefix.trimEnd());
      }
      continue;
    }
    const merged = mergeUntilCode(lines, i, parsed, outcomes);
    i = merged.end;
    out.push(...merged.between);
    if (merged.rules.length > 0) {
      emit({ ...parsed, reason: merged.reason, rules: merged.rules });
    }
  }
  return { directives, outcomes, text: out.join("\n") };
};
