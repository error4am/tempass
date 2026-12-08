import { useCallback, useMemo, useRef, useState } from "react";

import { ShatterOverlay } from "./components/ShatterOverlay";
import { Home } from "./routes/Home";
import { Join } from "./routes/Join";
import { NotFound } from "./routes/NotFound";
import { Room } from "./routes/Room";
import { matchRoute, usePathname } from "./lib/router";
import { loadSession } from "./lib/session";
import { releaseSnapshot } from "./lib/shatterSnapshot";
import {
  ShatterTransitionContext,
  type StartShatterOptions,
} from "./lib/shatterTransition";

interface ActiveShatter extends StartShatterOptions {
  id: number;
}

export default function App() {
  const pathname = usePathname();
  const route = matchRoute(pathname);
  const [activeShatter, setActiveShatter] = useState<ActiveShatter | null>(null);
  const nextShatterId = useRef(0);

  const startShatter = useCallback((options: StartShatterOptions) => {
    setActiveShatter((previous) => {
      if (previous) {
        releaseSnapshot(previous.snapshot);
      }

      nextShatterId.current += 1;
      return { id: nextShatterId.current, ...options };
    });
  }, []);

  const contextValue = useMemo(() => ({ startShatter }), [startShatter]);

  let page = <NotFound />;

  if (route.name === "home") {
    page = <Home />;
  } else if (route.name === "join" || route.name === "room") {
    const session = loadSession(route.roomId);

    page = session ? (
      <Room roomId={route.roomId} session={session} />
    ) : (
      <Join roomId={route.roomId} />
    );
  }

  return (
    <ShatterTransitionContext.Provider value={contextValue}>
      {page}
      {activeShatter ? (
        <ShatterOverlay
          key={activeShatter.id}
          snapshot={activeShatter.snapshot}
          originX={activeShatter.originX}
          originY={activeShatter.originY}
          onFrozen={activeShatter.onNavigate}
          onComplete={() => {
            releaseSnapshot(activeShatter.snapshot);
            setActiveShatter((current) =>
              current?.id === activeShatter.id ? null : current,
            );
          }}
        />
      ) : null}
    </ShatterTransitionContext.Provider>
  );
}
