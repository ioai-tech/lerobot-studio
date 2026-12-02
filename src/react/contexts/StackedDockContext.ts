import { createContext } from 'react';

/**
 * Set by the viewer layout while a stacked viewer scrolls
 * (`stackedLayout="scroll"`): the panel dock is one stacked column, and each
 * of its panels is `panelHeight` tall (the first camera at the full width).
 * `null`: the dock fits the height it is given, as by default.
 */
export const StackedDockContext = createContext<{ panelHeight: number } | null>(null);
