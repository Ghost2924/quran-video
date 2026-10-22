import React from "react";
import { interpolate, useCurrentFrame, useVideoConfig } from "remotion";
import type { LayoutSpec, Theme } from "../theme";
import { ArabicLine } from "./ArabicLine";
import { EnglishLine } from "./EnglishLine";
import type { Segment } from "./types";

/** Arabic + English for one segment. Rendered inside a Sequence spanning the segment. */
export const Phrase: React.FC<{ segment: Segment; theme: Theme; layout: LayoutSpec; animate: boolean; highlight?: boolean }> = ({
  segment,
  theme,
  layout,
  animate,
  highlight,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const len = (segment.end - segment.start) * fps;
  const fadeIn = (theme.motion.phraseFadeInMs / 1000) * fps;
  const fadeOut = (theme.motion.phraseFadeOutMs / 1000) * fps;

  const opacity = animate
    ? interpolate(frame, [0, fadeIn, len - fadeOut, len], [0, 1, 1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" })
    : 1;
  const drift = animate
    ? interpolate(frame, [0, fadeIn], [theme.motion.phraseDriftPx, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" })
    : 0;

  const width = layout.width * Math.max(layout.arabic.maxWidth, layout.english.maxWidth);
  return (
    <div
      style={{
        position: "absolute",
        top: layout.height * layout.arabic.centerY,
        left: (layout.width - width) / 2,
        width,
        opacity,
        transform: `translateY(${drift}px)`,
      }}
    >
      {/* Arabic is centred on centerY; English hangs below it without moving it. */}
      <div style={{ position: "relative", transform: "translateY(-50%)" }}>
        <div style={{ width: layout.width * layout.arabic.maxWidth, margin: "0 auto" }}>
          <ArabicLine
            text={segment.arabic}
            ayahEnd={segment.ayahEnd}
            theme={theme}
            layout={layout}
            highlight={highlight && segment.words ? { t: segment.start + frame / fps, words: segment.words } : undefined}
          />
        </div>
        <div
          style={{
            position: "absolute",
            top: `calc(100% + ${layout.english.gap}px)`,
            left: (width - layout.width * layout.english.maxWidth) / 2,
            width: layout.width * layout.english.maxWidth,
          }}
        >
          <EnglishLine markup={segment.english} theme={theme} layout={layout} />
        </div>
      </div>
    </div>
  );
};
