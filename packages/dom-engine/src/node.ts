/** Node-only helpers (kept out of index.ts so the analyzer stays browser/jsdom-safe). */
import { fileURLToPath } from "node:url";
/** Path of the browser entry file, for bundling with esbuild. */
export const BROWSER_ENTRY = fileURLToPath(new URL("./browser-entry.ts", import.meta.url));
