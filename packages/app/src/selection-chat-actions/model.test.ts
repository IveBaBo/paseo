import { describe, expect, it } from "vitest";
import { buildExplainPrompt, quoteSelection } from "./model";

describe("quoteSelection", () => {
  it("quotes each selected line and leaves room to type", () => {
    expect(quoteSelection("one\ntwo")).toBe("> one\n> two\n\n");
  });

  it("does not trail spaces onto empty lines", () => {
    expect(quoteSelection("para\n\nbreak")).toBe("> para\n>\n> break\n\n");
  });
});

describe("buildExplainPrompt", () => {
  it("carries the source and the quoted selection", () => {
    const prompt = buildExplainPrompt("selected text", "notes.md");
    expect(prompt).toContain("notes.md");
    expect(prompt.endsWith("> selected text")).toBe(true);
  });
});
