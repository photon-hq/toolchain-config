import { photon } from "./packages/vp-config/src/lint.ts";

// isolatedDeclarations needs the type of a default export.
const config: ReturnType<typeof photon> = photon({ type: "lib" });

export default config;
