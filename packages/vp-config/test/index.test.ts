import type { OxlintOverride } from "oxlint";
import { describe, expect, it } from "vitest";
import { photon } from "../src/index.ts";

const maxLinesOn = (overrides: OxlintOverride[] = []) =>
  overrides.some((override) => Array.isArray(override.rules?.["max-lines"]));

describe(photon, () => {
  it("merges the user config over Photon's", async () => {
    const config = await photon(
      { type: "service" },
      {
        fmt: { printWidth: 100 },
        lint: { name: "repo/local", rules: { "no-console": "off" } },
        test: { include: ["src/**/*.test.ts"] },
      }
    );

    expect(config.fmt).toMatchObject({
      printWidth: 100,
      semi: true,
      sortImports: { newlinesBetween: false },
    });
    expect(config.test).toStrictEqual({
      environment: "node",
      include: ["src/**/*.test.ts"],
    });
    expect(config.staged).toStrictEqual({ "*": "vp check --fix" });
    expect(config.lint?.overrides?.at(-1)?.rules).toStrictEqual({
      "no-console": "off",
    });
  });

  it("changes lint objects by name", async () => {
    const config = await photon({ type: "service" });
    expect(maxLinesOn(config.lint?.overrides)).toBe(true);

    const changed = await photon({ type: "service" }).remove(
      "photon/max-lines"
    );

    expect(maxLinesOn(changed.lint?.overrides)).toBe(false);
  });

  it("scopes photon-jsdoc across lib root and service packages", async () => {
    const config = await photon({
      packages: { "apps/api": "service" },
      type: "lib",
    });

    const overrides = config.lint?.overrides ?? [];
    expect(
      overrides.flatMap((override) =>
        Array.isArray(override.jsPlugins) ? override.jsPlugins : []
      )
    ).toContainEqual(expect.objectContaining({ name: "photon-jsdoc" }));
    expect(
      overrides
        .filter(
          (override) =>
            override.rules?.["photon-jsdoc/require-public-description"] !==
            undefined
        )
        .map((override) => ({
          files: override.files,
          rule: override.rules?.["photon-jsdoc/require-public-description"],
        }))
    ).toStrictEqual([
      { files: ["**/*"], rule: "off" },
      { files: ["**/*"], rule: "off" },
      { files: ["apps/api/**"], rule: "error" },
    ]);
  });
});
