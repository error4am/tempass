import { createContext, useContext } from "react";

import { releaseSnapshot, type ViewportSnapshot } from "./shatterSnapshot";

export interface StartShatterOptions {
  snapshot: ViewportSnapshot;
  originX: number;
  originY: number;
  onNavigate: () => void;
}

export interface ShatterTransitionController {
  startShatter: (options: StartShatterOptions) => void;
}

export const ShatterTransitionContext = createContext<ShatterTransitionController>({
  startShatter: ({ snapshot, onNavigate }) => {
    releaseSnapshot(snapshot);
    onNavigate();
  },
});

export function useShatterTransition(): ShatterTransitionController {
  return useContext(ShatterTransitionContext);
}
