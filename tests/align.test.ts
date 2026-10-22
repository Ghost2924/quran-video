import { describe, expect, it } from "vitest";
import { coverageProblem, type AlignedWord, type AlignmentMeta } from "../pipeline/align.ts";
import { syntheticAlignment } from "./helpers.ts";

const meta = (duration: number, speech: Array<[number, number]> | null): AlignmentMeta => ({ prefix: [], warnings: [], duration, speech });

describe("coverageProblem", () => {
  const words = syntheticAlignment(2, 89, 92); // ~0.5s → 64.5s

  it("accepts a recording that matches the passage", () => {
    expect(coverageProblem(words, meta(66, [[0.4, 64.6]]), "Al-Baqarah 89–92")).toBeNull();
  });

  it("flags a 5-minute recording when only ayah 1:1 was selected", () => {
    const four: AlignedWord[] = words.slice(0, 4);
    const msg = coverageProblem(four, meta(308, [[0.5, 300]]), "Al-Fatihah 1–1");
    expect(msg).toContain("5:08");
    expect(msg).toContain("From/To");
  });

  it("flags a few words smeared across a long file", () => {
    const smeared = words.slice(0, 4).map((w, i) => ({ ...w, start: i * 80, end: i * 80 + 1 }));
    expect(coverageProblem(smeared, meta(308, [[0, 300]]), "Al-Fatihah 1–1")).toContain("spread over");
  });

  it("works without VAD data", () => {
    expect(coverageProblem(words.slice(0, 4), meta(308, null), "x")).not.toBeNull();
    expect(coverageProblem(words, meta(70, null), "x")).toBeNull();
  });
});
