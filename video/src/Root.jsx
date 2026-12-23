import React from 'react';
import { Composition } from 'remotion';
import { Demo } from './Demo';

// Size and length always come from the props JSON (lib/pr-demo/props.js).
export const Root = () => (
  <Composition
    id="Demo" component={Demo} width={1920} height={1080} fps={30} durationInFrames={900}
    defaultProps={{}}
    calculateMetadata={({ props }) => ({ durationInFrames: props.durationInFrames, fps: props.fps, width: props.width, height: props.height })}
  />
);
