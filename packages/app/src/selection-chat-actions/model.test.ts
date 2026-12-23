import { describe, expect, it } from "vitest";
import {
  BILINGUAL_EXPLAIN_INSTRUCTION,
  buildExplainPrompt,
  DEFAULT_EXPLAIN_LANGUAGE,
  mapExplainError,
  quoteSelection,
} from "./model";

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

  it("instructs the model to answer in English/Chinese paired paragraphs when asked bilingually", () => {
    const prompt = buildExplainPrompt("selected text", "notes.md", "zh-en");
    // The bilingual contract: English paragraph first, then its Chinese counterpart, no mixing.
    expect(prompt).toContain(BILINGUAL_EXPLAIN_INSTRUCTION);
    expect(prompt).toContain("English paragraph first");
    expect(prompt).toContain("Chinese paragraph");
    expect(prompt).toContain("never mix the two languages");
  });

  it("defaults to answering in Chinese", () => {
    expect(DEFAULT_EXPLAIN_LANGUAGE).toBe("zh");
    const prompt = buildExplainPrompt("selected text", "notes.md");
    expect(prompt).toContain("Write the explanation in Chinese.");
    expect(prompt).not.toContain(BILINGUAL_EXPLAIN_INSTRUCTION);
  });

  it("instructs the model to answer in Chinese only", () => {
    const prompt = buildExplainPrompt("selected text", "notes.md", "zh");
    expect(prompt).toContain("Write the explanation in Chinese.");
    expect(prompt).not.toContain(BILINGUAL_EXPLAIN_INSTRUCTION);
  });

  it("instructs the model to answer in English only", () => {
    const prompt = buildExplainPrompt("selected text", "notes.md", "en");
    expect(prompt).toContain("Write the explanation in English.");
    expect(prompt).not.toContain(BILINGUAL_EXPLAIN_INSTRUCTION);
  });
});

describe("mapExplainError", () => {
  it("maps the channel's own failure codes to their i18n keys", () => {
    expect(mapExplainError("explain.hostTooOld")).toBe("hostTooOld");
    expect(mapExplainError("explain.hostDisconnected")).toBe("hostDisconnected");
    expect(mapExplainError("explain.noChatConfig")).toBe("noChatConfig");
  });

  it("leaves host-worded errors and empty errors alone", () => {
    expect(mapExplainError("provider down")).toBeNull();
    expect(mapExplainError(null)).toBeNull();
  });
});
