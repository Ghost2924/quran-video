// Passage detection: find which surahs/ayahs a transcript recites, in order.
//
// Speech recognition output (plain Arabic spelling) differs from the Uthmani script in alefs,
// hamza seats, taa marbuta etc., so both sides are reduced to a loose "match key" per word.
// Word trigrams seed candidate positions in the Quran; a chaining DP picks the most consistent
// sequence of positions (allowing jumps between surahs), which becomes the passage list.

export interface CorpusAyah {
  surah: number;
  ayah: number;
  text: string;
}

export interface DetectedPassage {
  surah: number;
  ayahStart: number;
  ayahEnd: number;
  /** A basmala was recited right before this passage (not counted as an ayah). */
  basmala: boolean;
}

export interface Detection {
  istiadha: boolean;
  passages: DetectedPassage[];
  /** Fraction of transcript words explained by the passages (0-1); low = unreliable. */
  coverage: number;
}

// Arabic letters U+0621-U+064A plus wasla; everything else (tashkeel, Quranic marks, digits) dropped.
const STRIP = /[^\u0621-\u064A\u0671 ]/g;

/**
 * Loose per-word key: no alefs or hamzas, taa marbuta → haa, alef maksura → yaa, no final yaa,
 * doubled letters collapsed. Uthmani spelling ("ٱلَّيۡلِ", "ضُحَىٰهَا") and plain spelling
 * ("الليل", "ضحاها") then agree.
 */
export function matchKey(word: string): string {
  return word
    .normalize("NFC")
    .replace(/\u0649\u0670/g, "") // alef maksura + dagger alef = a long "aa" (plain spelling writes an alef)
    .replace(/\u0670/g, "") // dagger alef
    .replace(STRIP, "")
    .replace(/[\u0627\u0671\u0622\u0623\u0625\u0621\u0624\u0626]/g, "") // alef forms + hamza forms
    .replace(/\u0629/g, "\u0647")
    .replace(/\u0649/g, "\u064A")
    .replace(/\u0640/g, "")
    .replace(/(.)\1+/g, "$1")
    .replace(/(.)\u064A$/, "$1");
}

/** Keys that differ by at most one letter (speech recognition often garbles one letter). */
export function nearKey(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 3 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  let j = 0;
  while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  return Math.max(a.length, b.length) - i - j <= 1;
}

const keysOf = (text: string) => text.split(/\s+/).map(matchKey).filter(Boolean);

// "a'udhu billahi min ash-shaytan ir-rajim" and the basmala, as match keys.
const ISTIADHA = ["\u0639\u0648\u0630", "\u0628\u0644\u0644\u0647", "\u0645\u0646", "\u0644\u0634\u064A\u0637\u0646", "\u0644\u0631\u062C\u064A\u0645"];
const BASMALA = ["\u0628\u0633\u0645", "\u0644\u0644\u0647", "\u0644\u0631\u062D\u0645\u0646", "\u0644\u0631\u062D\u064A\u0645"];

/** Positions i where ≥3 of the 4 basmala words appear in order within T[i..i+5]. */
function basmalaSpans(T: string[]): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  for (let i = 0; i < T.length; i++) {
    if (T[i] !== BASMALA[0] && T[i] !== BASMALA[1]) continue;
    let k = 0;
    let j = i;
    let hits = 0;
    while (j < Math.min(T.length, i + 6) && k < BASMALA.length) {
      if (T[j] === BASMALA[k]) {
        hits++;
        k++;
        j++;
      } else if (T[j] === BASMALA[k + 1]) k++;
      else j++;
    }
    if (hits >= 3) {
      spans.push([i, j]);
      i = j - 1;
    }
  }
  return spans;
}

function istiadhaEnd(T: string[]): number {
  let k = 0;
  let hits = 0;
  let j = 0;
  for (; j < Math.min(T.length, 8) && k < ISTIADHA.length; j++) {
    const at = ISTIADHA.indexOf(T[j], k);
    if (at >= 0) {
      hits++;
      k = at + 1;
    }
  }
  return hits >= 3 ? j : 0;
}

interface Corpus {
  keys: string[];
  ref: Array<{ surah: number; ayah: number }>;
  trigrams: Map<string, number[]>;
}

export function buildCorpus(ayahs: CorpusAyah[]): Corpus {
  const keys: string[] = [];
  const ref: Corpus["ref"] = [];
  for (const a of ayahs) {
    for (const k of keysOf(a.text)) {
      keys.push(k);
      ref.push({ surah: a.surah, ayah: a.ayah });
    }
  }
  const trigrams = new Map<string, number[]>();
  for (let p = 0; p + 2 < keys.length; p++) {
    const g = `${keys[p]}|${keys[p + 1]}|${keys[p + 2]}`;
    const list = trigrams.get(g);
    if (list) list.push(p);
    else trigrams.set(g, [p]);
  }
  return { keys, ref, trigrams };
}

const MAX_TRIGRAM_FREQ = 40; // skip formulaic trigrams that occur all over the Quran
const JUMP_PENALTY = 2;
const MIN_RUN_ANCHORS = 3;

export function detectPassages(transcript: string, corpus: Corpus): Detection {
  const T = keysOf(transcript);
  const istEnd = istiadhaEnd(T);
  const basmalas = basmalaSpans(T);
  const inBasmala = (i: number) => basmalas.some(([a, b]) => i >= a && i < b);

  // 1. Anchors: (transcript index i, corpus index p) from shared trigrams.
  const anchors: Array<{ i: number; p: number }> = [];
  for (let i = istEnd; i + 2 < T.length; i++) {
    if (inBasmala(i) || inBasmala(i + 2)) continue;
    const list = corpus.trigrams.get(`${T[i]}|${T[i + 1]}|${T[i + 2]}`);
    if (!list || list.length > MAX_TRIGRAM_FREQ) continue;
    for (const p of list) anchors.push({ i, p });
  }
  if (!anchors.length) return { istiadha: istEnd > 0, passages: [], coverage: 0 };

  // 2. Chain anchors: continuing a run needs both indices to advance at a similar rate.
  const n = anchors.length;
  const score = new Float64Array(n);
  const prev = new Int32Array(n).fill(-1);
  const jump = new Uint8Array(n);
  for (let k = 0; k < n; k++) {
    score[k] = 1;
    for (let j = k - 1; j >= 0 && anchors[k].i - anchors[j].i <= 60; j--) {
      const di = anchors[k].i - anchors[j].i;
      if (di <= 0) continue;
      const dp = anchors[k].p - anchors[j].p;
      const sameRun = dp > 0 && dp <= di * 1.5 + 6 && di <= dp * 2 + 8;
      const s = score[j] + (sameRun ? 1 : 1 - JUMP_PENALTY);
      if (s > score[k]) {
        score[k] = s;
        prev[k] = j;
        jump[k] = sameRun ? 0 : 1;
      }
    }
  }
  let best = 0;
  for (let k = 1; k < n; k++) if (score[k] > score[best]) best = k;
  const chain: number[] = [];
  for (let k = best; k >= 0; k = prev[k]) chain.unshift(k);

  // 3. Split the chain into runs at jumps; drop runs too short to trust.
  const runs: Array<Array<{ i: number; p: number }>> = [];
  for (const k of chain) {
    if (!runs.length || jump[k]) runs.push([]);
    runs[runs.length - 1].push(anchors[k]);
  }
  const kept = runs.filter((r) => r.length >= MIN_RUN_ANCHORS);

  // 4. Grow each run over unmatched neighbouring words (short or garbled edge ayahs), then
  //    turn runs into passages (a run crossing a surah boundary becomes one passage per surah).
  const passages: Array<DetectedPassage & { firstI: number; lastI: number }> = [];
  let explained = 0;
  kept.forEach((run, r) => {
    const leftBound = r > 0 ? kept[r - 1][kept[r - 1].length - 1].i + 3 : istEnd;
    const rightBound = r < kept.length - 1 ? kept[r + 1][0].i : T.length;
    const left = extend(T, corpus, run[0].p, run[0].i, leftBound, -1, inBasmala);
    const right = extend(T, corpus, run[run.length - 1].p + 2, run[run.length - 1].i + 2, rightBound - 1, 1, inBasmala);
    const first = run[0];
    const last = run[run.length - 1];
    explained += last.i + 3 - first.i;
    const from = corpus.ref[left.p];
    const to = corpus.ref[right.p];
    for (let s = from.surah; s <= to.surah; s++) {
      const startAyah = s === from.surah ? from.ayah : 1;
      const endAyah = s === to.surah ? to.ayah : lastAyahOf(corpus, s);
      // Transcript index where this surah starts within the run (for basmala detection).
      const firstI = s === from.surah ? left.i : (run.find((a) => corpus.ref[a.p + 2].surah === s)?.i ?? -1);
      const lastI = s === to.surah ? right.i : -1;
      const prevP = passages[passages.length - 1];
      if (prevP && prevP.surah === s && startAyah <= prevP.ayahEnd + 1) {
        prevP.ayahEnd = Math.max(prevP.ayahEnd, endAyah); // repetition / overlap: merge
        prevP.lastI = Math.max(prevP.lastI, lastI);
        continue;
      }
      passages.push({ surah: s, ayahStart: startAyah, ayahEnd: endAyah, basmala: false, firstI, lastI });
    }
  });

  // 5. Edge ayahs too garbled for the exact matcher: if the unexplained words next to a passage
  //    loosely resemble the neighbouring ayahs, take them in.
  passages.forEach((p, k) => {
    const prevEnd = k > 0 ? passages[k - 1].lastI : istEnd - 1;
    const nextStart = k < passages.length - 1 ? passages[k + 1].firstI : T.length;
    if (p.firstI > 0 && !basmalas.some(([, b]) => p.firstI - b >= 0 && p.firstI - b <= 3)) {
      const gap = range(prevEnd + 1, p.firstI).filter((i) => !inBasmala(i)).map((i) => T[i]);
      p.ayahStart = growEdge(corpus, p.surah, p.ayahStart, -1, gap);
    }
    if (p.lastI >= 0) {
      const gap = range(p.lastI + 1, nextStart).filter((i) => !inBasmala(i)).map((i) => T[i]);
      p.ayahEnd = growEdge(corpus, p.surah, p.ayahEnd, 1, gap);
    }
  });

  // 6. Basmala recited before a passage: a separate unit, except in Al-Fatihah where it is ayah 1.
  for (const p of passages) {
    const before = basmalas.find(([, b]) => p.firstI >= 0 && p.firstI - b >= 0 && p.firstI - b <= 3);
    if (!before) continue;
    if (p.surah === 1) p.ayahStart = 1;
    else if (p.surah !== 9 && p.ayahStart <= 2) {
      // Nobody starts a surah at ayah 2 after its basmala: ayah 1 was too short / misheard (e.g. يس).
      p.ayahStart = 1;
      p.basmala = true;
    }
  }
  // Al-Fatihah recited from its start: whisper's basmala may have been consumed as anchors' context.
  const out = passages.map(({ firstI: _f, lastI: _l, ...rest }) => rest);
  return { istiadha: istEnd > 0, passages: out, coverage: Math.min(1, explained / Math.max(1, T.length - istEnd)) };
}

/**
 * Walk outward from corpus position `p` (aligned to transcript index `i`) while transcript words
 * up to `bound` keep matching corpus words in the same surah (tolerating dropped/garbled words).
 * Returns the furthest corpus position reached and the transcript index matched to it.
 */
function extend(T: string[], corpus: Corpus, p: number, i: number, bound: number, dir: 1 | -1, skip: (i: number) => boolean) {
  const surah = corpus.ref[p].surah;
  let best = p;
  let bestT = i;
  let q = p + dir;
  let misses = 0;
  for (let t = i + dir; dir < 0 ? t >= bound : t <= bound; t += dir) {
    if (skip(t)) break;
    if (q < 0 || q >= corpus.keys.length || corpus.ref[q].surah !== surah) break;
    if (nearKey(corpus.keys[q], T[t])) {
      best = q;
      bestT = t;
      q += dir;
      misses = 0;
    } else if (corpus.ref[q + dir]?.surah === surah && nearKey(corpus.keys[q + dir], T[t])) {
      best = q + dir; // recognizer dropped a word
      bestT = t;
      q += 2 * dir;
      misses = 0;
    } else if (++misses > 2) break; // garbled word: tolerate a couple, then stop
    else q += dir;
  }
  return { p: best, i: bestT };
}

const range = (a: number, b: number) => Array.from({ length: Math.max(0, b - a) }, (_, k) => a + k);

const bigrams = (k: string) => new Set(k.length < 2 ? [k] : range(0, k.length - 1).map((i) => k.slice(i, i + 2)));
/** Dice similarity of letter bigrams (0-1). */
function looseSim(a: string, b: string) {
  const A = bigrams(a);
  const B = bigrams(b);
  let n = 0;
  for (const g of A) if (B.has(g)) n++;
  return (2 * n) / (A.size + B.size);
}

/** In-order loose matches between corpus words and transcript words (LCS with similarity ≥ 0.5). */
function looseLcs(want: string[], have: string[]) {
  const dp = Array.from({ length: want.length + 1 }, () => new Array<number>(have.length + 1).fill(0));
  for (let i = 1; i <= want.length; i++)
    for (let j = 1; j <= have.length; j++)
      dp[i][j] = Math.max(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1] + (looseSim(want[i - 1], have[j - 1]) >= 0.5 ? 1 : 0));
  return dp[want.length][have.length];
}

/**
 * Extend a passage edge (dir -1: earlier ayahs, +1: later ayahs) over `gap`, the unexplained
 * transcript words beside it (nearest word last for dir -1, first for dir +1). Taking in the rest
 * of a surah's opening needs less evidence: reciters usually start at ayah 1.
 */
function growEdge(corpus: Corpus, surah: number, edge: number, dir: 1 | -1, gap: string[]): number {
  const last = lastAyahOf(corpus, surah);
  let best = edge;
  const keysFor = (from: number, to: number) => {
    const out: string[] = [];
    corpus.ref.forEach((r, p) => {
      if (r.surah === surah && r.ayah >= from && r.ayah <= to) out.push(corpus.keys[p]);
    });
    return out;
  };
  for (let step = 1; step <= 4; step++) {
    const a = edge + dir * step;
    if (a < 1 || a > last) break;
    const want = dir < 0 ? keysFor(a, edge - 1) : keysFor(edge + 1, a);
    const near = dir < 0 ? gap.slice(-Math.ceil(want.length * 1.6) - 2) : gap.slice(0, Math.ceil(want.length * 1.6) + 2);
    if (near.length < want.length * 0.6) break;
    const ratio = looseLcs(want, near) / want.length;
    const need = dir < 0 && a === 1 ? 0.15 : 0.4;
    if (ratio >= need) best = a;
  }
  return best;
}

function ayahWords(corpus: Corpus, surah: number, ayah: number): number {
  let n = 0;
  for (const r of corpus.ref) if (r.surah === surah && r.ayah === ayah) n++;
  return n;
}

function lastAyahOf(corpus: Corpus, surah: number): number {
  let last = 1;
  for (const r of corpus.ref) if (r.surah === surah) last = r.ayah;
  return last;
}
