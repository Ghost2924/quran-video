import React from "react";
import { interpolate, useCurrentFrame, useVideoConfig } from "remotion";
import type { LayoutSpec, Theme } from "../theme";

/** "Ayah 89" (or "AYAH 89" in caps style) — crossfades from the previous number when the ayah changes at `changedAt` (s). */
export const AyahLabel: React.FC<{
  ayah: number;
  previous?: number;
  changedAt: number;
  theme: Theme;
  layout: LayoutSpec;
}> = ({ ayah, previous, changedAt, theme, layout }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const fade = (theme.motion.ayahCrossfadeMs / 1000) * fps;
  const t = interpolate(frame, [changedAt * fps, changedAt * fps + fade], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  const label = (n: number, opacity: number) => (
    <div
      style={{
        position: "absolute",
        top: layout.height * layout.ayahLabel.centerY,
        left: 0,
        right: 0,
        transform: "translateY(-50%)",
        display: "flex",
        justifyContent: "center",
        alignItems: "baseline",
        gap: layout.ayahLabel.numberSize * 0.3,
        opacity,
        textShadow: theme.textShadow,
      }}
    >
      {layout.ayahLabel.style === "caps" ? (
        <span
          style={{
            fontFamily: theme.englishFamily,
            fontWeight: theme.englishWeights.bold,
            fontSize: layout.ayahLabel.numberSize,
            letterSpacing: "0.3em",
            // Letter-spacing trails the last letter; pad the left to stay optically centred.
            paddingLeft: "0.3em",
            color: theme.colors.gold,
          }}
        >
          AYAH {n}
        </span>
      ) : (
        <>
          <span style={{ fontFamily: theme.ayahWordFamily, fontSize: layout.ayahLabel.wordSize, color: theme.colors.text }}>Ayah</span>
          <span
            style={{
              fontFamily: theme.ayahNumberFamily,
              fontWeight: 300,
              fontSize: layout.ayahLabel.numberSize,
              color: theme.colors.gold,
            }}
          >
            {n}
          </span>
        </>
      )}
    </div>
  );

  return (
    <>
      {previous !== undefined && t < 1 && label(previous, 1 - t)}
      {label(ayah, previous === undefined ? 1 : t)}
    </>
  );
};
