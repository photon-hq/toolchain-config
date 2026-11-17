import { photon } from "@photon-hq/oxlint-config";

// isolatedDeclarations needs the type of a default export.
const config: ReturnType<typeof photon> = photon({ type: "lib" });

export default config;
