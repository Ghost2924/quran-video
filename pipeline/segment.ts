// Stage 3 — rule-based phrase segmentation (the deterministic fallback; segments.json can be
// hand-edited or refined by Claude afterwards, and every later stage re-checks integrity).
//
//   npm run segment -- [input/job.json]
//
// Arabic: split where the reciter paused (> 350ms) and at waqf marks (weighted by the kind of
// mark: ۘ must stop … ۙ must not); merge fragments < 3 words; split anything longer than 9 words
// (or whose English would exceed ~2 lines) at its best pause.
// English: cut the translation into the same number of chunks. Where word-by-word glosses are
// cached, each cut goes where the English words best match the glosses of each Arabic chunk;
// otherwise proportionally, snapped to punctuation. Words are only grouped — never changed,
// added or dropped. Glosses are never displayed.
import { readFile, writeFile } from "node:fs/promises";
import type { Segment } from "../src/remotion/types.ts";
import type { AlignedWord, AlignmentMeta } from "./align.ts";
import { checkAllSegments } from "./lib/integrity.ts";
import { loadJob, progress, workFile, type JobContext } from "./lib/job.ts";
import { cachePath, displayEdition, getAyah, GLOSS_EDITION, loadSurahText, splitWords, type CachedSurahText } from "./lib/quran.ts";
import { existsSync } from "node:fs";

export const RULES = {
  pauseSec: 0.35,
  minWords: 3,
  maxWords: 9,
  maxEnglishChars: 110,
};

// Quranic pause (waqf) marks → how strongly they call for a phrase break.
const WAQF_WEIGHT: Record<string, number> = {
  "\u06D8": 4, // small high meem: stop is required (lazim)
  "\u06D7": 3, // qaf-lam-alef: stopping is better
  "\u06DA": 2.5, // jeem: stopping is permitted
  "\u06D6": 2, // sad-lam-alef: continuing is better
  "\u06DB": 1, // three dots (mu'anaqah): stop at one of the pair
  "\u06D9": -3, // lam-alef: do not stop
};
const WAQF = /[\u06D6-\u06DB]/;
const waqfWeight = (word: string) => Math.max(0, ...[...word].map((c) => WAQF_WEIGHT[c] ?? 0)) + Math.min(0, ...[...word].map((c) => WAQF_WEIGHT[c] ?? 0));
const LETTER = /[\u0621-\u064A\u0671]/;
const arabicLen = (w: string) => [...w].filter((c) => LETTER.test(c)).length;

export interface Tok extends AlignedWord {
  spoken: boolean;
}

/** Strength of a break after token i (0 = none). */
function breakAfter(toks: Tok[], i: number): number {
  if (i >= toks.length - 1) return 0;
  const next = toks.slice(i + 1).find((t) => t.spoken);
  if (!next) return 0; // only marks follow — they stay with this chunk
  if (toks[i + 1] && !toks[i + 1].spoken) return 0; // keep a waqf mark with the word before it
  // Waqf marks are separate tokens in the Tanzil text and attached to the word in QPC text.
  let score = waqfWeight(toks[i].text);
  const gap = next.start - toks[i].end;
  if (gap > RULES.pauseSec) score += 2 + gap;
  return score >= 2 ? score : 0;
}

export const spokenCount = (toks: Tok[]) => toks.filter((t) => t.spoken).length;
export const chars = (toks: Tok[]) => toks.reduce((n, t) => n + arabicLen(t.text), 0);

/** Split one ayah's tokens (or one existing phrase's) into phrase chunks. */
export function chunkAyah(toks: Tok[], englishChars: number, rules: typeof RULES = RULES): Tok[][] {
  const total = Math.max(1, chars(toks));
  const tooBig = (c: Tok[]) => spokenCount(c) > rules.maxWords || (englishChars * chars(c)) / total > rules.maxEnglishChars;

  // 1. Split at every strong boundary.
  let chunks: Tok[][] = [[]];
  toks.forEach((t, i) => {
    chunks[chunks.length - 1].push(t);
    if (breakAfter(toks, i) > 0) chunks.push([]);
  });
  chunks = chunks.filter((c) => c.length);

  // 2. Merge fragments into the neighbour across the weakest boundary.
  for (let changed = true; changed && chunks.length > 1; ) {
    changed = false;
    for (let i = 0; i < chunks.length; i++) {
      if (spokenCount(chunks[i]) >= rules.minWords) continue;
      const strength = (a: Tok[]) => breakAfter(toks, toks.indexOf(a[a.length - 1]));
      const left = i > 0 ? strength(chunks[i - 1]) : Infinity;
      const right = i < chunks.length - 1 ? strength(chunks[i]) : Infinity;
      const j = left <= right ? i - 1 : i;
      // Merge even if the result is too long: step 3 re-splits it at a better point than a lone word.
      chunks.splice(j, 2, [...chunks[j], ...chunks[j + 1]]);
      changed = true;
      break;
    }
  }

  // 3. Split anything too long at its best internal point (pause strength + balance).
  const split = (c: Tok[]): Tok[][] => {
    if (!tooBig(c) || spokenCount(c) < 2) return [c];
    let best = -1;
    let bestScore = -Infinity;
    for (let i = 0; i < c.length - 1; i++) {
      if (!c[i].spoken || (c[i + 1] && !c[i + 1].spoken)) continue;
      const left = spokenCount(c.slice(0, i + 1));
      const right = spokenCount(c.slice(i + 1));
      if (left === 0 || right === 0) continue;
      const balance = 1 - Math.abs(left - right) / (left + right);
      const next = c.slice(i + 1).find((t) => t.spoken)!;
      const gap = Math.max(0, next.start - c[i].end);
      const score = balance * 2 + gap * 3 + waqfWeight(c[i].text) + (left >= rules.minWords && right >= rules.minWords ? 1.5 : 0);
      if (score > bestScore) {
        bestScore = score;
        best = i;
      }
    }
    if (best < 0) return [c];
    return [...split(c.slice(0, best + 1)), ...split(c.slice(best + 1))];
  };
  return chunks.flatMap(split);
}

const ENGLISH_BREAK_AFTER = /[,;:.!?)\]]$|^-$/;

/** Split the translation into `shares.length` chunks proportionally, snapping to punctuation. */
export function splitEnglish(text: string, shares: number[]): string[] {
  const words = splitWords(text);
  const n = shares.length;
  if (n === 1) return [text];
  const sum = shares.reduce((a, b) => a + b, 0);
  const cuts: number[] = []; // cut after word index
  let acc = 0;
  for (let k = 0; k < n - 1; k++) {
    acc += shares[k];
    const target = (acc / sum) * words.length - 1;
    const prev = cuts.length ? cuts[cuts.length - 1] : -1;
    const remaining = n - 1 - k; // cuts still needed after this one
    const lo = prev + 1;
    const hi = words.length - 1 - remaining - 1;
    const window = Math.max(2, Math.round(words.length / n / 3));
    let best = Math.min(hi, Math.max(lo, Math.round(target)));
    let bestDist = Infinity;
    for (let i = Math.max(lo, Math.round(target) - window); i <= Math.min(hi, Math.round(target) + window); i++) {
      if (ENGLISH_BREAK_AFTER.test(words[i]) && Math.abs(i - target) < bestDist) {
        best = i;
        bestDist = Math.abs(i - target);
      }
    }
    // Don't start a chunk with a lone dash: move it to the end of the previous chunk.
    if (words[best + 1] === "-" && best + 1 <= hi) best++;
    cuts.push(best);
  }
  const out: string[] = [];
  let from = 0;
  for (const c of [...cuts, words.length - 1]) {
    out.push(words.slice(from, c + 1).join(" "));
    from = c + 1;
  }
  return out;
}

const stem = (w: string) => {
  const c = w.toLowerCase().replace(/[^a-z']/g, "").replace(/'s$/, "");
  return c.length > 4 ? c.replace(/(ies|es|ed|ing|ly|s)$/, "") : c;
};
const glossTokens = (gloss: string) => gloss.split(/[\s\-\/]+/).map(stem).filter(Boolean);

/** How well an English word matches a set of gloss tokens: 1 content match, 0.25 for a function word. */
function affinity(word: string, gloss: Set<string>): number {
  const s = stem(word);
  if (!s) return 0;
  const weight = STOP.has(s) ? 0.25 : 1;
  if (gloss.has(s)) return weight;
  if (s.length >= 5) for (const g of gloss) if (g.length >= 5 && (g.startsWith(s.slice(0, 5)) || s.startsWith(g.slice(0, 5)))) return 0.8 * weight;
  return 0;
}

/**
 * Cut the translation into one chunk per Arabic chunk, choosing the cuts (by dynamic programming)
 * so that each English chunk holds the words that match its Arabic chunk's word-by-word glosses.
 * Ties are settled by punctuation and by staying near the proportional split; never cuts inside
 * [brackets] or (parentheses). Returns null when the glosses give no signal.
 */
export function splitEnglishByGloss(text: string, glosses: string[][], shares: number[]): string[] | null {
  const words = splitWords(text);
  const K = glosses.length;
  const M = words.length;
  if (K === 1) return [text];
  if (M < K) return null;
  const sets = glosses.map((g) => new Set(g.flatMap(glossTokens)));
  const aff = words.map((w) => sets.map((g) => affinity(w, g)));
  if (aff.every((row) => row.every((a) => a === 0))) return null;

  // Bracket depth after each word, and the bonus for cutting after it.
  let depth = 0;
  const cutBonus = words.map((w, m) => {
    for (const c of w) depth += c === "[" || c === "(" ? 1 : c === "]" || c === ")" ? -1 : 0;
    if (depth > 0) return -3;
    if (/[.;:!?]["')\]]*$/.test(w)) return 0.8;
    if (/,["')\]]*$/.test(w)) return 0.6;
    if (words[m + 1] === "-") return -1;
    if (ENDS_BADLY.has(w.toLowerCase())) return -0.8; // "…of their | sin": a chunk shouldn't end on a function word
    return 0;
  });
  const sum = shares.reduce((a, b) => a + b, 0);
  const target = shares.map((_, k) => (shares.slice(0, k + 1).reduce((a, b) => a + b, 0) / sum) * M); // cut k after word target-1
  const prior = (k: number, wordsSoFar: number) => -0.07 * Math.abs(wordsSoFar - target[k]);

  const NEG = -Infinity;
  const f = Array.from({ length: K }, () => new Array<number>(M).fill(NEG));
  const from = Array.from({ length: K }, () => new Array<number>(M).fill(0)); // 0 = same chunk, 1 = new chunk
  f[0][0] = aff[0][0];
  for (let m = 1; m < M; m++) {
    for (let k = 0; k < K && k <= m; k++) {
      const stay = f[k][m - 1];
      const open = k > 0 ? f[k - 1][m - 1] + cutBonus[m - 1] + prior(k - 1, m) : NEG;
      if (stay === NEG && open === NEG) continue;
      f[k][m] = aff[m][k] + Math.max(stay, open);
      from[k][m] = open > stay ? 1 : 0;
    }
  }
  if (f[K - 1][M - 1] === NEG) return null;
  const chunkOf = new Array<number>(M);
  for (let m = M - 1, k = K - 1; m >= 0; m--) {
    chunkOf[m] = k;
    if (from[k][m] === 1) k--;
  }
  const out: string[][] = Array.from({ length: K }, () => []);
  words.forEach((w, m) => out[chunkOf[m]].push(w));
  return out.some((c) => !c.length) ? null : out.map((c) => c.join(" "));
}

const ENDS_BADLY = new Set(
  "a an the of to in on at by for from with into upon and or but nor so that which who whom whose their his her its our your my is are was were be has have had will would shall not no than as if when".split(" "),
);

const STOP = new Set(
  ("a an the and or but nor so yet for of to in on at by with from into upon about over under than then that this these those " +
    "which who whom whose what when where while as if not no is are was were be been being have has had do does did will would " +
    "shall should can could may might must it its they them their he him his she her we us our you your i me my there here " +
    "indeed also even very all any some such only those because before after said say says through against among " +
    "having within without between until unless whether there their every each other another").split(" "),
);
const DIVINE = /^(allah|lord|god|most|merciful|forgiving|knowing|wise|exalted|mighty|hearing|seeing)$/i;

/** Rule-based keyword bolding: names of Allah first, then capitalised nouns, then long content words. */
export function boldKeywords(chunk: string): string {
  const words = splitWords(chunk);
  const clean = (w: string) => w.replace(/^[\["'(]+|[\]"'),;:.!?]+$/g, "");
  const scored = words.map((w, i) => {
    const c = clean(w);
    if (!c || /[\[\]]/.test(w) || STOP.has(c.toLowerCase()) || !/^[A-Za-z']+$/.test(c)) return { i, s: 0 };
    if (/^allah$/i.test(c)) return { i, s: 10 };
    if (DIVINE.test(c) && /^[A-Z]/.test(c)) return { i, s: 8 };
    if (/^[A-Z]/.test(c) && i > 0) return { i, s: 6 };
    return { i, s: c.length >= 6 ? c.length / 2 : 0 };
  });
  const limit = Math.max(1, Math.round(words.length * 0.25));
  const chosen = new Set(scored.filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, limit).map((x) => x.i));
  return words.map((w, i) => (chosen.has(i) ? `**${w}**` : w)).join(" ");
}

/**
 * Split phrases again under tighter limits (vertical formats show less text per screen). Phrases
 * already within the limits — including hand-edited ones — are kept as they are. Each new phrase
 * starts at its first word (with the usual lead-in); only the last keeps the ayah-end marker.
 */
export function refineSegments(segments: Segment[], words: AlignedWord[], limits: { maxWords: number; maxEnglishChars: number }): Segment[] {
  const rules = { ...RULES, ...limits, minWords: 2 };
  const glossCache = new Map<number, CachedSurahText | undefined>();
  const glossOf = (surah: number) => {
    if (!glossCache.has(surah)) glossCache.set(surah, existsSync(cachePath(surah, GLOSS_EDITION)) ? loadSurahText(surah, GLOSS_EDITION) : undefined);
    return glossCache.get(surah);
  };
  const cursor = new Map<string, number>();
  return segments.flatMap((s) => {
    const n = splitWords(s.arabic).length;
    const key = `${s.passage ?? 0}:${s.surah}:${s.ayah}`;
    const from = cursor.get(key) ?? 0;
    cursor.set(key, from + n);
    const ayahToks = words.filter((w) => (w.passage ?? 0) === (s.passage ?? 0) && w.surah === s.surah && w.ayah === s.ayah && !w.hidden).map((w) => ({ ...w, spoken: !w.mark }));
    const toks = ayahToks.slice(from, from + n);
    const plain = s.english.replace(/\*\*/g, "");
    const fits = spokenCount(toks) <= rules.maxWords && plain.length <= rules.maxEnglishChars;
    if (fits || toks.length !== n || toks.map((t) => t.text).join(" ") !== s.arabic) return [s];

    const chunks = chunkAyah(toks, plain.length, rules);
    // A lone word looks empty on screen: join it to its shorter neighbour when that still fits.
    for (let i = 0; i < chunks.length && chunks.length > 1; i++) {
      if (spokenCount(chunks[i]) > 1) continue;
      const left = i > 0 ? spokenCount(chunks[i - 1]) : Infinity;
      const right = i < chunks.length - 1 ? spokenCount(chunks[i + 1]) : Infinity;
      if (Math.min(left, right) + 1 > rules.maxWords) continue;
      const j = left <= right ? i - 1 : i;
      chunks.splice(j, 2, [...chunks[j], ...chunks[j + 1]]);
      i = -1;
    }
    const enWords = splitWords(s.english);
    while (chunks.length > enWords.length) chunks.splice(chunks.length - 2, 2, [...chunks[chunks.length - 2], ...chunks[chunks.length - 1]]);
    if (chunks.length < 2) return [s];
    const shares = chunks.map((c) => Math.max(1, chars(c)));
    const g = glossesFor(glossOf(s.surah), s.ayah, spokenCount(ayahToks));
    let en: string[] | null = null;
    if (g) {
      let at = spokenCount(ayahToks.slice(0, from));
      en = splitEnglishByGloss(plain, chunks.map((c) => g.slice(at, (at += spokenCount(c)))), shares);
    }
    en ??= splitEnglish(plain, shares);
    // Keep the phrase's own **bold** words: cut the marked-up words at the same word counts.
    let at = 0;
    const marked = en.map((chunk) => {
      const part = enWords.slice(at, (at += splitWords(chunk).length)).join(" ");
      return (part.match(/\*\*/g)?.length ?? 0) % 2 === 0 ? part : boldKeywords(chunk);
    });
    return chunks.map((c, k) => {
      const first = c.find((t) => t.spoken) ?? c[0];
      const prevEnd = k > 0 ? chunks[k - 1][chunks[k - 1].length - 1].end : s.start;
      const start = k === 0 ? s.start : Math.max(prevEnd, Math.min(first.start, first.firstTake ?? Infinity) - LEAD_SEC);
      const { ayahEnd, ...rest } = s;
      return { ...rest, arabic: c.map((t) => t.text).join(" "), english: marked[k], ...(ayahEnd && k === chunks.length - 1 ? { ayahEnd } : {}), start, end: s.end };
    }).map((seg, k, all) => ({ ...seg, end: k < all.length - 1 ? all[k + 1].start : s.end }));
  });
}

/** How long the last phrase of a surah stays up before the next surah (and its basmala) begins. */
const SURAH_END_HOLD_SEC = 1.0;
/** A phrase starts fading in this long before its first word, so it is fully visible as the word begins. */
const LEAD_SEC = 0.15;

/** Glosses for each spoken word of an ayah, or undefined (not cached / word count differs). */
function glossesFor(gloss: CachedSurahText | undefined, ayah: number, spoken: number): string[] | undefined {
  const words = gloss?.ayahs.find((a) => a.ayah === ayah)?.words;
  return words && words.length === spoken ? words : undefined;
}

export async function segment(ctx: JobContext): Promise<Segment[]> {
  const { job } = ctx;
  const words: AlignedWord[] = JSON.parse(await readFile(workFile(ctx, "alignment.json"), "utf8"));
  const meta: AlignmentMeta = JSON.parse(await readFile(workFile(ctx, "alignment.meta.json"), "utf8"));

  const segments: Segment[] = [];
  const lastWordEnd: number[] = [];
  const edition = displayEdition(job);
  for (const [passage, p] of ctx.passages.entries()) {
    const arabic = loadSurahText(p.surah, edition);
    const english = loadSurahText(p.surah, job.translation);
    const gloss = existsSync(cachePath(p.surah, GLOSS_EDITION)) ? loadSurahText(p.surah, GLOSS_EDITION) : undefined;
    for (let ayah = p.ayahStart; ayah <= p.ayahEnd; ayah++) {
      const toks: Tok[] = words.filter((w) => (w.passage ?? 0) === passage && w.surah === p.surah && w.ayah === ayah && !w.hidden).map((w) => ({ ...w, spoken: !w.mark }));
      if (toks.map((t) => t.text).join(" ") !== getAyah(arabic, ayah)) {
        throw new Error(`alignment.json words for ${p.surah}:${ayah} don't match the source text — re-run the align stage`);
      }
      const enText = getAyah(english, ayah);

      const chunks = chunkAyah(toks, enText.length);
      // Never more chunks than English words.
      while (chunks.length > splitWords(enText).length) chunks.splice(chunks.length - 2, 2, [...chunks[chunks.length - 2], ...chunks[chunks.length - 1]]);
      const shares = chunks.map((c) => Math.max(1, chars(c)));
      const g = glossesFor(gloss, ayah, toks.filter((t) => t.spoken).length);
      let en: string[] | null = null;
      if (g) {
        let at = 0;
        const perChunk = chunks.map((c) => {
          const n = spokenCount(c);
          at += n;
          return g.slice(at - n, at);
        });
        en = splitEnglishByGloss(enText, perChunk, shares);
      }
      en ??= splitEnglish(enText, shares);
      const end = arabic.ayahs.find((a) => a.ayah === ayah)?.end;

      chunks.forEach((c, k) => {
        const first = c.find((t) => t.spoken) ?? c[0];
        segments.push({
          passage,
          surah: p.surah,
          ayah,
          arabic: c.map((t) => t.text).join(" "),
          english: boldKeywords(en[k]),
          ...(end && k === chunks.length - 1 ? { ayahEnd: end } : {}),
          start: Math.min(first.start, first.firstTake ?? Infinity),
          end: 0,
        });
        lastWordEnd.push(c[c.length - 1].end);
      });
    }
  }
  // A phrase stays up until the next one starts — except between passages (a new surah, a new rak'ah),
  // where it clears during the basmala / pause.
  // Lead-in: start fading in just before the first word (never before the previous phrase's last word ends).
  segments.forEach((s, i) => {
    const prevEnd = i > 0 && segments[i - 1].passage === s.passage ? lastWordEnd[i - 1] : 0;
    s.start = Math.max(0, Math.min(s.start, Math.max(prevEnd, s.start - LEAD_SEC)));
  });
  segments.forEach((s, i) => {
    const next = segments[i + 1];
    if (!next) s.end = meta.duration;
    else if (next.passage !== s.passage) s.end = Math.min(next.start, Math.max(s.start + 0.5, lastWordEnd[i] + SURAH_END_HOLD_SEC));
    else s.end = next.start;
  });

  const problems = checkAllSegments(segments, job.translation, { requireComplete: true }, edition);
  if (problems.length) throw new Error(`Segment integrity check failed:\n${problems.join("\n")}`);

  await writeFile(workFile(ctx, "segments.json"), JSON.stringify(segments, null, 1));
  const ayahCount = ctx.passages.reduce((n, p) => n + p.ayahEnd - p.ayahStart + 1, 0);
  progress("segment", `done: ${segments.length} phrases for ${ayahCount} ayahs`);
  return segments;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  segment(loadJob()).catch((err) => {
    console.error(err.message ?? err);
    process.exit(1);
  });
}
