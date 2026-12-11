import * as React from 'react';

export type PortalContainerTarget = HTMLElement | React.RefObject<HTMLElement | null> | null;

const PortalContainerContext = React.createContext<PortalContainerTarget>(null);

export function resolvePortalContainer(target: PortalContainerTarget): HTMLElement | null {
  if (!target) return null;
  return 'current' in target ? target.current : target;
}

export function PortalContainerProvider({
  container,
  children,
}: {
  container: PortalContainerTarget;
  children: React.ReactNode;
}) {
  return (
    <PortalContainerContext.Provider value={container}>{children}</PortalContainerContext.Provider>
  );
}

/**
 * Returns the raw portal container target (an element or ref) provided by the
 * nearest Studio root without reading `.current` during render.
 */
export function usePortalContainerTarget(): PortalContainerTarget {
  return React.useContext(PortalContainerContext);
}

/**
 * Resolve the portal mount node for overlays.
 * Prefer the nearest Studio root provided via context so multi-instance embeds
 * keep Dialog/Menu/Tooltip inside the themed `.lerobot-root` tree (where `.dark` lives).
 */
export function usePortalContainer(): HTMLElement | null {
  const fromContext = resolvePortalContainer(React.useContext(PortalContainerContext));
  if (fromContext) return fromContext;
  if (typeof document === 'undefined') return null;
  return (
    (document.querySelector('.lerobot-root') as HTMLElement | null) ??
    document.getElementById('lerobot-root')
  );
}
