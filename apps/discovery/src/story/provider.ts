/**
 * Story generation is behind a small interface so the LLM vendor is replaceable
 * (Claude today; a local model or another API tomorrow) and testable with a fake.
 */
import type { DiscoveryRun, StorySection } from "@adap/shared";
import type { Scenario } from "../config.js";

export interface StoryInput {
  run: DiscoveryRun;
  scenarios: Pick<Scenario, "id" | "title" | "approved" | "startPath" | "purpose">[];
}

export interface AiStoryProvider {
  readonly name: string;
  readonly model: string;
  /** Returns AI suggestions only. The caller marks them unverified and validates them. */
  suggest(input: StoryInput, baseline: StorySection): Promise<StorySection>;
}
