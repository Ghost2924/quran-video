import React from "react";
import type { LayoutSpec, Theme } from "../theme";

/** Small, faint handle (e.g. "@__mohammedamin__") so reposts still credit the account. */
export const Watermark: React.FC<{ text: string; theme: Theme; layout: LayoutSpec }> = ({ text, theme, layout }) => {
  const w = layout.watermark;
  return (
    <div
      style={{
        position: "absolute",
        top: layout.height * w.top,
        left: w.align === "center" ? 0 : undefined,
        right: w.margin,
        textAlign: w.align,
        transform: "translateY(-50%)",
        fontFamily: theme.watermarkFamily,
        fontWeight: 500,
        fontSize: w.size,
        letterSpacing: "0.12em",
        color: theme.colors.text,
        opacity: w.opacity,
        textShadow: theme.textShadow,
        whiteSpace: "nowrap",
      }}
    >
      {text}
    </div>
  );
};
