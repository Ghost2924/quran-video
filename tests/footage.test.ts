import { describe, expect, it } from "vitest";
import { assign, isExcluded, planSlots, type Candidate } from "../pipeline/footage.ts";
import type { Segment } from "../src/remotion/types.ts";

const clip = (id: string, duration = 20): Candidate => ({
  source: "local", id, duration, width: 0, height: 0, downloadUrl: id, pageUrl: id, keyword: "",
});

describe("planSlots", () => {
  // 6 ayahs of 8s each, 2 phrases per ayah.
  const segments: Segment[] = Array.from({ length: 12 }, (_, i) => ({ surah: 1, ayah: 1 + Math.floor(i / 2), arabic: "", english: "", start: i * 4, end: i * 4 + 4 }));
  const slots = planSlots(segments, 2.3, 2.3 + 48 + 1);

  it("covers the whole timeline without gaps", () => {
    expect(slots[0].start).toBe(0);
    expect(slots[slots.length - 1].end).toBeCloseTo(51.3);
    slots.slice(1).forEach((s, i) => expect(s.start).toBe(slots[i].end));
  });

  it("changes clip every 1–3 ayahs and never exceeds 25s", () => {
    for (const s of slots) expect(s.end - s.start).toBeLessThanOrEqual(25.01);
    expect(slots.length).toBeGreaterThanOrEqual(2);
  });
});

describe("assign", () => {
  const slots = [0, 1, 2, 3].map((i) => ({ start: i * 15, end: (i + 1) * 15 }));

  it("rotates through every clip before reusing one", () => {
    const out = assign(slots, [clip("a"), clip("b"), clip("c")], 1, true);
    expect(out.map((o) => o.clip.id)).toEqual(["a", "b", "c", "a"]);
  });

  it("never repeats stock clips", () => {
    const out = assign(slots.slice(0, 3), [clip("a"), clip("b"), clip("c"), clip("d")], 1, false);
    expect(new Set(out.map((o) => o.clip.id)).size).toBe(3);
  });

  it("slows short clips down to at most 0.5x", () => {
    const [o] = assign([{ start: 0, end: 15 }], [clip("short", 10)], 1, false);
    expect(o.playbackRate).toBeCloseTo((10 - 0.1) / 16);
  });
});

describe("isExcluded", () => {
  it("rejects people, animals, text and cities", () => {
    expect(isExcluded("woman-walking-in-forest-123")).toBe(true);
    expect(isExcluded("birds, sky, sunset")).toBe(true);
    expect(isExcluded("city-skyline-at-night")).toBe(true);
    expect(isExcluded("waterfall-in-a-misty-forest-123")).toBe(false);
  });
});
