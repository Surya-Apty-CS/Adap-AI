/** Balloon text names the field as the user sees it, never "this field". */
import { describe, expect, it } from "vitest";
import { relabelInstruction } from "../src/relabel.js";

describe("relabelInstruction", () => {
  it("replaces stand-in names with the live label", () => {
    expect(relabelInstruction("Choose a value for **this field**.", "Contact Type")).toBe("Choose a value for **Contact Type**.");
    expect(relabelInstruction("Click **this**.", "Save")).toBe("Click **Save**.");
    expect(relabelInstruction("Choose a value for **Select One**.", "Stage *")).toBe("Choose a value for **Stage**.");
    expect(relabelInstruction("Pick a date for this field.", "Start Date")).toBe("Pick a date for **Start Date**.");
  });

  it("leaves real names and unusable labels alone", () => {
    expect(relabelInstruction("Enter **Opportunity Name**.", "Name")).toBe("Enter **Opportunity Name**.");
    expect(relabelInstruction("Choose a value for **this field**.", null)).toBe("Choose a value for **this field**.");
    expect(relabelInstruction("Choose a value for **this field**.", "Select One")).toBe("Choose a value for **this field**.");
  });
});
