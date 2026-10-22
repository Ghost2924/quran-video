import React from "react";
import { AbsoluteFill, Audio, interpolate, Sequence, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import { getTheme } from "../theme";
import { AyahLabel } from "./AyahLabel";
import { Background } from "./Background";
import { Logo } from "./Logo";
import { Watermark } from "./Watermark";
import { Phrase } from "./Phrase";
import { SurahBadge } from "./SurahBadge";
import type { RecitationProps, Segment } from "./types";

const clamp = { extrapolateLeft: "clamp", extrapolateRight: "clamp" } as const;

/** Which ayah is on screen at time t, the one before it, and when it took over. */
function ayahAt(segments: Segment[], t: number) {
  if (segments.length === 0) return undefined;
  let i = segments.findLastIndex((s) => s.start <= t);
  if (i < 0) i = 0;
  const { surah, ayah } = segments[i];
  let first = i;
  const passage = segments[i].passage;
  while (first > 0 && segments[first - 1].ayah === ayah && segments[first - 1].surah === surah && segments[first - 1].passage === passage) first--;
  return { ayah, previous: first > 0 ? segments[first - 1].ayah : undefined, changedAt: segments[first].start };
}

/**
 * Which surah the badge shows at time t. It switches as soon as the previous surah's last phrase
 * clears (i.e. during the next surah's basmala), not when the first new phrase appears.
 */
function surahAt(segments: Segment[], t: number, fallback: number) {
  if (segments.length === 0) return { surah: fallback, previous: undefined, changedAt: 0, betweenSurahs: false };
  let i = segments.findLastIndex((s) => s.start <= t);
  if (i < 0) i = 0;
  const next = segments[i + 1];
  // Between passages (new surah or new rak'ah), once the last phrase has cleared.
  const betweenSurahs = Boolean(next && next.passage !== segments[i].passage && t >= segments[i].end);
  const idx = betweenSurahs ? i + 1 : i;
  const surah = segments[idx].surah;
  let first = idx;
  const passage = segments[idx].passage;
  while (first > 0 && segments[first - 1].passage === passage) first--;
  const previous = first > 0 ? segments[first - 1] : undefined;
  return { surah, previous: previous?.surah, changedAt: previous ? previous.end : 0, betweenSurahs };
}

export const Recitation: React.FC<RecitationProps> = (props) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();
  const base = getTheme(props.theme);
  const amiri = props.arabicFont === "amiri";
  const theme = amiri ? { ...base, arabicFamily: base.tanzilArabicFamily, arabicMonochrome: true } : base;
  const layout = theme.layouts[props.format];
  const t = frame / fps;

  // Short intro: quick fade from black, surah name already in place.
  const introS = props.skipIntro ? 0 : layout.intro ? layout.intro.fadeMs / 1000 : theme.motion.introMs / 1000;
  const moveS = props.skipIntro || layout.intro ? 0 : 0.8;
  const fromBlack = props.skipIntro ? 0 : interpolate(t, [0, introS], [1, 0], clamp);
  const toBlack = interpolate(frame, [durationInFrames - (theme.motion.outroMs / 1000) * fps, durationInFrames], [0, 1], clamp);

  // Surah badge: fixed box, starts centred and large, then settles into its corner.
  const badgeW = layout.surah.glyphSize * 3.4;
  const badgeH = layout.surah.glyphSize + layout.surah.labelSize * 2;
  const finalLeft = layout.surah.align === "right" ? layout.width - layout.surah.margin - badgeW : (layout.width - badgeW) / 2;
  const finalTop = layout.surah.top ?? layout.surah.margin;
  const p = moveS ? interpolate(t, [introS, introS + moveS], [0, 1], { ...clamp, easing: (x) => 1 - (1 - x) ** 3 }) : 1;
  const introScale = 1.8;
  const dx = (layout.width - badgeW) / 2 - finalLeft;
  const dy = (layout.height - badgeH) / 2 - finalTop;
  const chromeOpacity = moveS ? interpolate(t, [introS, introS + moveS], [0, 1], clamp) : 1;
  // Thumbnail: badge large, centred horizontally, in the upper part of the frame.
  const badgeTransform = props.thumbnail
    ? `translate(${(layout.width - badgeW) / 2 - finalLeft}px, ${layout.height * 0.13}px) scale(1.6)`
    : `translate(${dx * (1 - p)}px, ${dy * (1 - p)}px) scale(${1 + (introScale - 1) * (1 - p)})`;

  const current = ayahAt(props.segments, t);
  const badge = surahAt(props.segments, t, props.surah.number);
  const nameOf = (n: number) => props.surahs?.[n]?.transliteration ?? props.surah.transliteration;
  const badgeFade = (theme.motion.ayahCrossfadeMs * 1.5) / 1000;
  const badgeT = badge.previous === undefined ? 1 : interpolate(t, [badge.changedAt, badge.changedAt + badgeFade], [0, 1], clamp);
  // The ayah number hides while the next surah's basmala is recited.
  const labelOpacity = badge.betweenSurahs ? interpolate(t, [badge.changedAt, badge.changedAt + 0.3], [1, 0], clamp) : 1;

  return (
    <AbsoluteFill style={{ backgroundColor: theme.colors.background }}>
      {theme.arabicMonochrome && (
        <style>{`@font-palette-values --quran-mono { font-family: "Amiri Quran"; override-colors: 0 ${theme.colors.text}, 1 ${theme.colors.text}, 2 ${theme.colors.text}, 3 ${theme.colors.text}; }`}</style>
      )}
      <Background footage={props.footage} image={props.backgroundImage} theme={theme} grade={layout.grade} />
      {layout.textBand && <AbsoluteFill style={{ background: layout.textBand }} />}

      {props.segments.map((seg, i) => (
        <Sequence key={i} from={Math.round(seg.start * fps)} durationInFrames={Math.max(1, Math.round((seg.end - seg.start) * fps))} layout="none">
          <Phrase segment={seg} theme={theme} layout={layout} animate={!props.skipIntro} highlight={props.highlightWords} />
        </Sequence>
      ))}

      <AbsoluteFill style={{ opacity: chromeOpacity }}>
        <Logo src={props.logo} theme={theme} layout={layout} />
        {props.watermark && <Watermark text={props.watermark} theme={theme} layout={layout} />}
        {current && (
          <AbsoluteFill style={{ opacity: labelOpacity }}>
            <AyahLabel {...current} theme={theme} layout={layout} />
          </AbsoluteFill>
        )}
      </AbsoluteFill>

      <div
        style={{
          position: "absolute",
          left: finalLeft,
          top: finalTop,
          width: badgeW,
          height: badgeH,
          transform: badgeTransform,
        }}
      >
        {badge.previous !== undefined && badgeT < 1 && (
          <SurahBadge surah={badge.previous} transliteration={nameOf(badge.previous)} theme={theme} layout={layout} style={{ position: "absolute", inset: 0, opacity: 1 - badgeT }} />
        )}
        <SurahBadge surah={badge.surah} transliteration={nameOf(badge.surah)} theme={theme} layout={layout} style={{ position: "absolute", inset: 0, opacity: badgeT }} />
      </div>

      {props.audio && (
        <Sequence from={Math.round((props.audioStartSec ?? 0) * fps)} layout="none">
          <Audio src={staticFile(props.audio)} />
        </Sequence>
      )}
      <AbsoluteFill style={{ backgroundColor: "black", opacity: Math.max(fromBlack, toBlack), pointerEvents: "none" }} />
    </AbsoluteFill>
  );
};
