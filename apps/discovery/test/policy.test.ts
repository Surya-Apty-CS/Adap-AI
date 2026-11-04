/** Safety policy: what discovery may execute, per environment, risk and record ownership. */
import { describe, expect, it } from "vitest";
import { policy } from "../src/observe.js";

const owned = (opened: boolean) => ({ required: true, opened, prefix: "Adap Test" });

describe("execution policy", () => {
  it("never lets automatic probes do more than safe actions", () => {
    expect(policy("demo", "mutating", "safe-probe", false).run).toBe(false);
    expect(policy("sandbox", "destructive", "safe-probe", true, owned(true)).run).toBe(false);
  });

  it("requires approval for anything that changes data", () => {
    expect(policy("sandbox", "mutating", "approved-scenario", false).run).toBe(false);
    expect(policy("sandbox", "mutating", "approved-scenario", true).run).toBe(true);
  });

  it("never runs changing actions in production", () => {
    expect(policy("production", "mutating", "approved-scenario", true).run).toBe(false);
    expect(policy("production", "destructive", "approved-scenario", true, owned(true)).run).toBe(false);
  });

  it("sandbox deletes only records the scenario opened by the test-data prefix", () => {
    expect(policy("sandbox", "destructive", "approved-scenario", true, owned(true))).toMatchObject({ run: true });
    expect(policy("sandbox", "destructive", "approved-scenario", true, owned(false))).toMatchObject({ run: false, decision: "skipped-environment" });
    expect(policy("sandbox", "destructive", "approved-scenario", true).run).toBe(false); // not marked ownedRecordsOnly
    expect(policy("sandbox", "external", "approved-scenario", true, owned(true)).run).toBe(false); // sending email etc.: never
  });
});
