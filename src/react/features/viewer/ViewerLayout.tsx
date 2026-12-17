import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from '@/ui';
import { firstVisualAspectRatio, stackedCameraPanelHeight } from '@/core';
import { ResizableSidebar } from '../../components/Sidebar/ResizableSidebar';
import { PlaybackBar } from '../../components/Playback/PlaybackBar';
import { Toaster } from '../../components/ui/toaster';
import { useLeRobotData, useLeRobotSegments } from '../../contexts/LeRobotContext';
import { useLoading } from '../../contexts/LoadingContext';
import { ErrorState } from '../../components/Commons/ErrorState';
import { LoadFailureLine } from '../../components/Commons/LoadFailureLine';
import { useBrowserOnline } from '../../hooks/useBrowserOnline';
import {
  EDITING_MIN_WIDTH_PX,
  useElementSize,
  useNarrowerThan,
  useStackedLayout,
} from '../../hooks/useStackedLayout';
import { StackedDockContext } from '../../contexts/StackedDockContext';
import { LazySegmentDialogs } from '../../components/Segments/lazySegments';
import { lazyChunk } from '../../components/Commons/lazyChunk';

import { loadDockviewLayout } from '../../lazyChunks';

function DockviewLoading() {
  const { t } = useTranslation();
  return (
    <div
      className="w-full h-full flex items-center justify-center text-muted-foreground bg-background/50 backdrop-blur-sm z-50"
      role="status"
      aria-live="polite"
    >
      <div className="flex flex-col items-center gap-4">
        <div className="flex items-center gap-3">
          <div
            className="h-5 w-5 border-2 border-primary border-t-transparent rounded-full animate-spin motion-reduce:animate-none"
            aria-hidden
          />
          <span className="text-sm font-medium">{t('common.loadingLayout')}</span>
        </div>
        <p className="text-xs text-muted-foreground">{t('common.firstLoadNote')}</p>
      </div>
    </div>
  );
}

const LazyDockviewLayout = lazyChunk(
  async () => (await loadDockviewLayout()).DockviewLayout,
  <DockviewLoading />,
);

export type ViewerLayoutProps = {
  showSidebar?: boolean;
  /** Allow collapsing and expanding the left sidebar to 0px in horizontal layout. @defaultValue false */
  collapsibleSidebar?: boolean;
  showPlaybackBar?: boolean;
  className?: string;
  /** Sidebar content when data is loaded. Defaults to EpisodeSidebar via caller. */
  sidebar?: ReactNode;
  /** Main empty/welcome content when no dataset is loaded and no active task/error. */
  emptyState?: ReactNode;
  /**
   * Shown instead of the loading progress while no dataset is shown: a state
   * that outranks a running open (offline, where reads may never settle).
   */
  blockingState?: ReactNode;
  /** Optional chrome above the sidebar (back/export buttons, etc.). */
  sidebarHeader?: ReactNode;
  /**
   * Host toolbar and notices: at the top of the sidebar, or above the
   * playback bar when there is no sidebar.
   */
  hostChrome?: ReactNode;
  /** When true, show Toaster inside the layout. */
  showToaster?: boolean;
  onRetry?: () => void;
  /**
   * Stacked (narrow) viewer: `fit` shares the box's height; `scroll` gives the
   * panels the first camera's full-width height and scrolls. @defaultValue 'fit'
   */
  stackedLayout?: 'fit' | 'scroll';
};

/** Initial share of the viewer's height for the stacked episode list (as `ResizableSidebar`). */
const STACKED_LIST_SHARE = 0.38;
/** The stacked episode list is at least this tall when the viewer scrolls. */
const SCROLL_STACKED_LIST_MIN_PX = 240;

/**
 * Shared viewer shell: optional sidebar + dockview panels + playback bar.
 * Used by the embedded library viewer and the standalone web app.
 */
export function ViewerLayout({
  showSidebar = true,
  collapsibleSidebar = false,
  showPlaybackBar = true,
  className,
  sidebar,
  emptyState,
  blockingState,
  sidebarHeader,
  hostChrome,
  showToaster = true,
  onRetry,
  stackedLayout = 'fit',
}: ViewerLayoutProps) {
  const { t } = useTranslation();
  const { episodes, info, clearError, error, failedEpisode, retryEpisode } = useLeRobotData();
  const online = useBrowserOnline();
  const { tasks } = useLoading();
  const layoutRef = useRef<HTMLDivElement>(null);
  const stacked = useStackedLayout(layoutRef);
  // Segment editing needs room for its controls; narrower, the viewer plays and lists only.
  const narrow = useNarrowerThan(layoutRef, EDITING_MIN_WIDTH_PX);
  const { setNarrow, active: segmentsActive } = useLeRobotSegments();
  useEffect(() => setNarrow(narrow), [narrow, setNarrow]);
  // Only the scroll layout sizes from the box: the default never re-renders on resize for it.
  const layoutBox = useElementSize(layoutRef, stackedLayout === 'scroll');
  /**
   * `stackedLayout="scroll"` on a stacked viewer showing a dataset: the panels
   * are as tall as the first camera at the full width (plus its title), the
   * playback bar and the episode list follow at their own height, and the
   * viewer scrolls. Loading and error states fill the box as before.
   */
  const scrollStacked = stacked && stackedLayout === 'scroll' && info !== null;
  const firstAspect = useMemo(() => firstVisualAspectRatio(info?.features), [info]);
  const dockPanelHeight = scrollStacked
    ? stackedCameraPanelHeight(layoutBox.width, firstAspect)
    : 0;
  const scrollDock = useMemo(
    () => (scrollStacked && dockPanelHeight > 0 ? { panelHeight: dockPanelHeight } : null),
    [dockPanelHeight, scrollStacked],
  );

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const hasData = info !== null && episodes.length > 0;
  const shouldShowSidebar = hasData && showSidebar && Boolean(sidebar);
  const canCollapseSidebar = shouldShowSidebar && collapsibleSidebar && !stacked;
  const isSidebarCollapsed = canCollapseSidebar && sidebarCollapsed;

  const activeTask = tasks.find(
    (task) => task.phase !== 'ready' && task.phase !== 'idle' && task.phase !== 'error',
  );
  const errorTask = tasks.find((task) => task.phase === 'error');

  // Fetch the panel layout (cameras, charts) while the dataset metadata loads,
  // not after it: it is on the critical path to the first frame.
  const loadingSomething = Boolean(activeTask) || info !== null;
  useEffect(() => {
    if (loadingSomething) void loadDockviewLayout().catch(() => undefined);
  }, [loadingSomething]);

  const handleRetry =
    onRetry ??
    (() => {
      if (!retryEpisode()) clearError();
    });

  const sidebarElement = shouldShowSidebar ? (
    <ResizableSidebar
      key="sidebar"
      orientation={stacked ? 'vertical' : 'horizontal'}
      collapsed={isSidebarCollapsed}
      defaultWidth={256}
      minWidth={200}
      maxWidth={600}
      handleLabel={t('sidebar.resizeHandle')}
      className="min-w-0 overflow-hidden"
      defaultStackedHeight={
        scrollDock
          ? Math.max(SCROLL_STACKED_LIST_MIN_PX, Math.round(layoutBox.height * STACKED_LIST_SHARE))
          : undefined
      }
    >
      {sidebarHeader}
      {hostChrome ? <div className="shrink-0 border-b border-border/50">{hostChrome}</div> : null}
      <div className="flex flex-1 min-h-0 flex-col overflow-hidden">{sidebar}</div>
    </ResizableSidebar>
  ) : null;

  const mainElement = (
    <div
      key="main"
      className={cn('relative flex flex-col min-w-0', scrollDock ? 'flex-none' : 'flex-1 min-h-0')}
    >
      {canCollapseSidebar ? (
        <button
          type="button"
          onClick={() => setSidebarCollapsed((prev) => !prev)}
          aria-label={isSidebarCollapsed ? t('sidebar.expand') : t('sidebar.collapse')}
          aria-expanded={!isSidebarCollapsed}
          title={isSidebarCollapsed ? t('sidebar.expand') : t('sidebar.collapse')}
          data-testid="lerobot-sidebar-toggle"
          style={{ borderLeftWidth: 0 }}
          className={cn(
            'absolute top-1/2 left-0 z-30 flex h-7 w-4 -translate-y-1/2 items-center justify-center rounded-r-sm border border-border text-muted-foreground shadow-xs transition-opacity hover:bg-background hover:text-foreground hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
            isSidebarCollapsed ? 'bg-background/95 opacity-90' : 'bg-background/60 opacity-40',
          )}
        >
          {isSidebarCollapsed ? (
            <ChevronRight className="h-3 w-3" aria-hidden />
          ) : (
            <ChevronLeft className="h-3 w-3" aria-hidden />
          )}
        </button>
      ) : null}
      <div
        className={cn(
          'min-w-0 overflow-hidden relative',
          scrollDock ? 'flex-none' : 'flex-1 min-h-0',
        )}
      >
        {info ? (
          <div className={cn('flex w-full flex-col', !scrollDock && 'h-full')}>
            {error ? (
              <LoadFailureLine
                offline={!online}
                episode={failedEpisode !== null}
                detail={error}
                onRetry={handleRetry}
              />
            ) : null}
            <div
              className={cn('relative', !scrollDock && 'min-h-0 flex-1')}
              style={scrollDock ? { height: scrollDock.panelHeight } : undefined}
              data-testid="lerobot-panel-dock"
            >
              <StackedDockContext.Provider value={scrollDock}>
                <LazyDockviewLayout />
              </StackedDockContext.Provider>
            </div>
          </div>
        ) : blockingState ? (
          blockingState
        ) : activeTask ? (
          <div
            className="w-full h-full flex items-center justify-center text-muted-foreground"
            role="status"
            aria-live="polite"
          >
            <div className="flex flex-col items-center gap-4 max-w-md text-center px-6">
              <div
                className="h-10 w-10 border-4 border-primary border-t-transparent rounded-full animate-spin motion-reduce:animate-none"
                aria-hidden
              />
              <div className="space-y-2">
                <h3 className="text-lg font-semibold text-foreground">
                  {t(`loading.phase.${activeTask.phase}`)}
                </h3>
                <p className="text-sm text-muted-foreground animate-pulse motion-reduce:animate-none">
                  {activeTask.message || t('common.loading')}
                </p>
              </div>
            </div>
          </div>
        ) : errorTask ? (
          <ErrorState
            title={t('common.error')}
            message={t('errors.loadFailed')}
            errorDetail={errorTask.error || undefined}
            onRetry={handleRetry}
          />
        ) : (
          (emptyState ?? (
            <div
              className="w-full h-full flex items-center justify-center text-muted-foreground"
              role="status"
              aria-live="polite"
            >
              <div className="text-center">
                <p>{t('common.loading')}</p>
              </div>
            </div>
          ))
        )}
      </div>
      {hostChrome && hasData && !shouldShowSidebar ? (
        <div className="shrink-0 border-t border-border/50">{hostChrome}</div>
      ) : null}
      {showPlaybackBar && hasData && <PlaybackBar hasSidebar={shouldShowSidebar} />}
    </div>
  );

  return (
    <div
      ref={layoutRef}
      className={cn(
        '@container/viewer flex flex-col h-full w-full min-h-0',
        scrollDock ? 'overflow-x-hidden overflow-y-auto' : 'overflow-hidden',
        className,
      )}
      data-testid="lerobot-viewer-layout"
      data-layout={stacked ? 'stacked' : 'split'}
      data-stacked-layout={scrollDock ? 'scroll' : undefined}
    >
      {/*
       * Below 640px of container width the episode sidebar stacks under the
       * player so the video, timeline and transport keep the full width. The
       * keyed children are reordered (not remounted), so DOM and focus order
       * always match the visual order.
       */}
      <div
        className={cn(
          'flex',
          scrollDock ? 'flex-none' : 'flex-1 min-h-0 overflow-hidden',
          stacked && 'flex-col',
        )}
      >
        {stacked ? [mainElement, sidebarElement] : [sidebarElement, mainElement]}
      </div>

      {hasData && segmentsActive ? <LazySegmentDialogs /> : null}
      {showToaster ? <Toaster /> : null}
    </div>
  );
}
