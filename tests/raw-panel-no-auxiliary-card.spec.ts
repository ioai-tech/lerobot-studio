import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TooltipProvider } from '@/ui';
import { RawPanel } from '../src/react/components/panels/RawPanel/RawPanel';
import { I18nProvider } from '../src/react/i18n/core';
import {
  LeRobotDataContext,
  LeRobotPlaybackContext,
  LeRobotSelectionContext,
  type LeRobotDataContextValue,
  type LeRobotPlaybackContextValue,
  type LeRobotSelectionContextValue,
} from '../src/react/contexts/LeRobotContext';

describe('RawPanel layout without auxiliary IMU readout card', () => {
  it('renders only the Raw Message JSON inspector with min-h-0 scroll container and no IMU readout card', () => {
    const dataValue = {
      info: {
        fps: 30,
        features: {
          episode_index: { dtype: 'int64', shape: [1] },
          frame_index: { dtype: 'int64', shape: [1] },
          timestamp: { dtype: 'float32', shape: [1] },
        },
      },
      featureData: {
        episode_index: [0],
        frame_index: [0],
        timestamp: [0.002],
      },
      subscribeFeature: () => {},
      unsubscribeFeature: () => {},
      subscribeFrameIndex: () => () => {},
      getFrameIndex: () => 0,
      dataLoader: null,
      imageService: null,
      episodes: [{ episode_index: 0, tasks: ['fold'], length: 1 }],
    } as unknown as LeRobotDataContextValue;

    const selectionValue = {
      selectedEpisodeIndex: 0,
    } as unknown as LeRobotSelectionContextValue;

    const playbackValue = {
      currentFrames: [{ frame_index: 0, timestamp: 0.002 }],
    } as unknown as LeRobotPlaybackContextValue;

    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { language: 'en' },
        React.createElement(
          TooltipProvider,
          null,
          React.createElement(
            LeRobotDataContext.Provider,
            { value: dataValue },
            React.createElement(
              LeRobotSelectionContext.Provider,
              { value: selectionValue },
              React.createElement(
                LeRobotPlaybackContext.Provider,
                { value: playbackValue },
                React.createElement(RawPanel, {}),
              ),
            ),
          ),
        ),
      ),
    );

    expect(html).not.toContain('raw-auxiliary-samples');
    expect(html).toContain('min-h-0');
    expect(html).toContain('episode_index');
  });
});
