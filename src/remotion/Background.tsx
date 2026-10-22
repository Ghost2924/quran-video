import React from "react";
import { AbsoluteFill, Img, interpolate, OffthreadVideo, Sequence, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import type { Theme } from "../theme";
import type { FootageClip } from "./types";

// Shown when no footage has been fetched yet (Stage 4 not run).
const Placeholder: React.FC = () => (
  <AbsoluteFill style={{ background: "radial-gradient(ellipse at 50% 40%, #2c4a45 0%, #14231f 55%, #070b0a 100%)" }} />
);

const KenBurnsClip: React.FC<{ clip: FootageClip; theme: Theme }> = ({ clip, theme }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const len = Math.max(1, (clip.end - clip.start) * fps);
  const fade = (theme.motion.footageCrossfadeMs / 1000) * fps;
  const scale = interpolate(frame, [0, len], [theme.motion.kenBurns.from, theme.motion.kenBurns.to], {
    extrapolateRight: "clamp",
  });
  const opacity = interpolate(frame, [0, fade], [0, 1], { extrapolateRight: "clamp" });
  return (
    <AbsoluteFill style={{ opacity, transform: `scale(${scale})` }}>
      <OffthreadVideo src={staticFile(clip.src)} muted playbackRate={clip.playbackRate ?? 1} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
    </AbsoluteFill>
  );
};

/** One still picture for the whole video, with a slow Ken Burns zoom so it doesn't look frozen. */
const StillImage: React.FC<{ src: string; theme: Theme }> = ({ src, theme }) => {
  const frame = useCurrentFrame();
  const { durationInFrames } = useVideoConfig();
  const scale = interpolate(frame, [0, durationInFrames], [theme.motion.kenBurns.from, theme.motion.kenBurns.to + 0.04]);
  return (
    <AbsoluteFill style={{ transform: `scale(${scale})` }}>
      <Img src={staticFile(src)} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
    </AbsoluteFill>
  );
};

export const Background: React.FC<{ footage: FootageClip[]; image?: string; theme: Theme; grade?: Partial<Theme["grade"]> }> = ({ footage, image, theme, grade: override }) => {
  const { fps } = useVideoConfig();
  const grade = { ...theme.grade, ...override };
  const fade = theme.motion.footageCrossfadeMs / 1000;
  return (
    <AbsoluteFill style={{ backgroundColor: theme.colors.background, overflow: "hidden" }}>
      <AbsoluteFill style={{ filter: `saturate(${grade.saturate})` }}>
        {image ? (
          <StillImage src={image} theme={theme} />
        ) : footage.length === 0 ? (
          <Placeholder />
        ) : (
          // Each clip starts `fade` seconds before the previous one ends, so they crossfade.
          footage.map((clip, i) => (
            <Sequence
              key={clip.src + i}
              from={Math.round(clip.start * fps)}
              durationInFrames={Math.round((clip.end - clip.start + (i < footage.length - 1 ? fade : 0)) * fps)}
            >
              <KenBurnsClip clip={clip} theme={theme} />
            </Sequence>
          ))
        )}
      </AbsoluteFill>
      <AbsoluteFill style={{ backgroundColor: `rgba(0,0,0,${grade.overlayOpacity})` }} />
      <AbsoluteFill style={{ background: grade.vignette }} />
    </AbsoluteFill>
  );
};
