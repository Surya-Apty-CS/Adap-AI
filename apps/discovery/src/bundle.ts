/** Bundles packages/dom-engine/src/browser-entry.ts into one IIFE string with esbuild (once per process). */
import { build } from "esbuild";
import { BROWSER_ENTRY } from "@adap/dom-engine/node";

let cached: Promise<string> | null = null;
export function analyzerBundle(): Promise<string> {
  cached ??= build({ entryPoints: [BROWSER_ENTRY], bundle: true, format: "iife", write: false, target: "chrome120", minify: false })
    .then((r) => r.outputFiles[0]!.text);
  return cached;
}
