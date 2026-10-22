import React from "react";
import { CalculateMetadataFunction, Composition, continueRender, delayRender } from "remotion";
import { getTheme, type AspectRatio } from "./theme";
import { loadThemeFonts } from "./remotion/fonts";
import { Recitation } from "./remotion/Recitation";
import { emptyProps, type RecitationProps } from "./remotion/types";

const handle = delayRender("Loading theme fonts");
loadThemeFonts(getTheme("default")).then(() => continueRender(handle));

const metadata =
  (format: AspectRatio): CalculateMetadataFunction<RecitationProps> =>
  async ({ props }) => {
    const theme = getTheme(props.theme);
    await loadThemeFonts(theme);
    const { width, height } = theme.layouts[format];
    return {
      width,
      height,
      fps: props.fps,
      durationInFrames: Math.max(1, Math.round(props.durationSec * props.fps)),
      props: { ...props, format },
    };
  };

export const Root: React.FC = () => (
  <>
    <Composition
      id="Recitation-16x9"
      component={Recitation}
      defaultProps={{ ...emptyProps, format: "16:9" }}
      calculateMetadata={metadata("16:9")}
      width={1920}
      height={1080}
      fps={30}
      durationInFrames={300}
    />
    <Composition
      id="Recitation-9x16"
      component={Recitation}
      defaultProps={{ ...emptyProps, format: "9:16" }}
      calculateMetadata={metadata("9:16")}
      width={1080}
      height={1920}
      fps={30}
      durationInFrames={300}
    />
  </>
);
