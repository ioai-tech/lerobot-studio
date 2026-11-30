import React, { createContext, useContext, useEffect, useState } from 'react';
import { CameraSchedule } from '../services/cameraSchedule';
import { useAuxiliarySeries } from './AuxiliarySeriesContext';
import { useLeRobotData, useLeRobotPlayback, useLeRobotSelection } from './LeRobotContext';

/** The viewer's camera schedule; null outside a viewer layout (a camera then loads at once). */
const CameraScheduleContext = createContext<CameraSchedule | null>(null);

// eslint-disable-next-line react-refresh/only-export-components -- the hook belongs with its provider
export const useCameraSchedule = () => useContext(CameraScheduleContext);

/**
 * Orders the cameras' first reads behind the episode's timeline and the lead
 * camera (`CameraSchedule`). The state is applied during render, so a camera
 * that starts loading for a new episode in the same commit already sees that
 * episode's state; waiting cameras are re-checked after the commit.
 */
export function CameraScheduleProvider({ children }: { children: React.ReactNode }) {
  const [schedule] = useState(() => new CameraSchedule());
  const { isLoading, loadAttempt } = useLeRobotData();
  const { selectedEpisodeIndex } = useLeRobotSelection();
  const { currentFrames, pendingChartColumns, isPlaying } = useLeRobotPlayback();
  const { settled: auxiliarySettled } = useAuxiliarySeries();
  const timelineReady = currentFrames.length > 0 || !isLoading;
  const state = {
    generation: `${selectedEpisodeIndex ?? '-'}:${loadAttempt}`,
    timelineReady,
    chartsSettled: timelineReady && pendingChartColumns.length === 0 && auxiliarySettled,
    playing: isPlaying,
  };
  schedule.apply(state);
  useEffect(() => {
    schedule.notify();
  });
  return (
    <CameraScheduleContext.Provider value={schedule}>{children}</CameraScheduleContext.Provider>
  );
}
