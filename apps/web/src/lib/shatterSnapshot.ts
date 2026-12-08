import { domToCanvas } from "modern-screenshot";

export interface ViewportSnapshot {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  dpr: number;
}

export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }

  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function releaseSnapshot(snapshot: ViewportSnapshot | null | undefined): void {
  if (!snapshot) {
    return;
  }

  snapshot.canvas.width = 0;
  snapshot.canvas.height = 0;
}

function isJsdomEnvironment(): boolean {
  return (
    typeof navigator !== "undefined" &&
    typeof navigator.userAgent === "string" &&
    navigator.userAgent.toLowerCase().includes("jsdom")
  );
}

/**
 * Captures the currently visible viewport into an offscreen canvas. Returns
 * `null` under jsdom or if capture fails/times out.
 */
export async function captureViewportSnapshot(
  timeoutMs = 2000,
): Promise<ViewportSnapshot | null> {
  if (
    typeof window === "undefined" ||
    typeof document === "undefined" ||
    !document.body ||
    isJsdomEnvironment()
  ) {
    return null;
  }

  const target = document.getElementById("root") ?? document.body;
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  if (vw <= 0 || vh <= 0) {
    return null;
  }

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const scrollX = window.scrollX;
  const scrollY = window.scrollY;

  let timer = 0;

  try {
    const capturePromise = domToCanvas(target, {
      scale: dpr,
      backgroundColor: "#131315",
      font: false,
      features: { copyScrollbar: false },
      filter: (node) =>
        !(node instanceof Element && node.hasAttribute("data-shatter-ignore")),
    });

    const timeoutPromise = new Promise<null>((resolve) => {
      timer = window.setTimeout(() => resolve(null), timeoutMs);
    });

    const fullCanvas = await Promise.race([capturePromise, timeoutPromise]);

    if (!fullCanvas || fullCanvas.width <= 0 || fullCanvas.height <= 0) {
      if (fullCanvas) {
        fullCanvas.width = 0;
        fullCanvas.height = 0;
      } else {
        void capturePromise
          .then((lateCanvas) => {
            lateCanvas.width = 0;
            lateCanvas.height = 0;
          })
          .catch(() => {});
      }
      return null;
    }

    const cropCanvas = document.createElement("canvas");
    cropCanvas.width = Math.max(1, Math.round(vw * dpr));
    cropCanvas.height = Math.max(1, Math.round(vh * dpr));

    const ctx = cropCanvas.getContext("2d");

    if (!ctx) {
      fullCanvas.width = 0;
      fullCanvas.height = 0;
      cropCanvas.width = 0;
      cropCanvas.height = 0;
      return null;
    }

    ctx.fillStyle = "#131315";
    ctx.fillRect(0, 0, cropCanvas.width, cropCanvas.height);

    const sx = Math.max(0, Math.round(scrollX * dpr));
    const sy = Math.max(0, Math.round(scrollY * dpr));
    const sw = Math.min(cropCanvas.width, Math.max(0, fullCanvas.width - sx));
    const sh = Math.min(cropCanvas.height, Math.max(0, fullCanvas.height - sy));

    if (sw > 0 && sh > 0) {
      ctx.drawImage(fullCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
    }

    fullCanvas.width = 0;
    fullCanvas.height = 0;

    return {
      canvas: cropCanvas,
      width: vw,
      height: vh,
      dpr,
    };
  } catch {
    return null;
  } finally {
    if (timer) {
      window.clearTimeout(timer);
    }
  }
}
