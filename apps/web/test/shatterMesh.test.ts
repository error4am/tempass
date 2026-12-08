import { StrictMode, createElement } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ShatterOverlay } from "../src/components/ShatterOverlay";
import { createShatterMesh, stepShatterMesh } from "../src/lib/shatterMesh";
import { captureViewportSnapshot, prefersReducedMotion } from "../src/lib/shatterSnapshot";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function createSeededRng(seed = 42): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

describe("shatterMesh", () => {
  it("covers all four viewport corners and generates non-degenerate shards", () => {
    const width = 1280;
    const height = 720;
    const mesh = createShatterMesh(width, height, 420, 520, createSeededRng(7));

    expect(mesh.shards.length).toBeGreaterThan(60);
    expect(mesh.edges.length).toBeGreaterThan(mesh.shards.length);

    const hasVertexAt = (tx: number, ty: number) =>
      mesh.shards.some((shard) =>
        shard.local.some(
          (p) => Math.abs(shard.cx + p.x - tx) < 0.01 && Math.abs(shard.cy + p.y - ty) < 0.01,
        ),
      );

    expect(hasVertexAt(0, 0)).toBe(true);
    expect(hasVertexAt(width, 0)).toBe(true);
    expect(hasVertexAt(width, height)).toBe(true);
    expect(hasVertexAt(0, height)).toBe(true);

    for (const shard of mesh.shards) {
      const [a, b, c] = shard.local;
      const area = 0.5 * Math.abs((b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y));
      expect(area).toBeGreaterThanOrEqual(4);
    }
  });

  it("clusters smaller shards near the click impact than near the outer corners", () => {
    const mesh = createShatterMesh(1280, 720, 420, 520, createSeededRng(13));

    const nearShards = mesh.shards.filter((s) => s.distFromOrigin < 160);
    const farShards = mesh.shards.filter((s) => s.distFromOrigin > 550);

    expect(nearShards.length).toBeGreaterThan(0);
    expect(farShards.length).toBeGreaterThan(0);

    const avgRadius = (list: typeof mesh.shards) =>
      list.reduce((sum, s) => sum + s.maxRadius, 0) / list.length;

    expect(avgRadius(nearShards)).toBeLessThan(avgRadius(farShards));
  });

  it("advances shards with stagger and exits cleanly once all shards fall off-screen", () => {
    const mesh = createShatterMesh(800, 600, 400, 300, createSeededRng(99));

    // At t = 0.01s, only innermost shards have started moving while outer shards wait on delay.
    const stillVisibleEarly = stepShatterMesh(mesh, 0.01, 0.016);
    expect(stillVisibleEarly).toBe(true);

    const movedEarly = mesh.shards.filter((s) => s.dx !== 0 || s.dy !== 0);
    const delayedEarly = mesh.shards.filter((s) => s.dx === 0 && s.dy === 0);
    expect(movedEarly.length).toBeGreaterThan(0);
    expect(delayedEarly.length).toBeGreaterThan(0);

    let stillVisible = true;
    for (let step = 0; step < 120; step += 1) {
      stillVisible = stepShatterMesh(mesh, 0.2 + step * 0.02, 0.02);
      if (!stillVisible) {
        break;
      }
    }

    expect(stillVisible).toBe(false);
  });

  it("returns null safely in jsdom when capturing a viewport snapshot", async () => {
    expect(prefersReducedMotion()).toBe(false);
    await expect(captureViewportSnapshot()).resolves.toBeNull();
  });

  it("keeps the snapshot canvas intact across React StrictMode double-mount", () => {
    const drawImage = vi.fn();
    const fakeCtx = {
      setTransform: vi.fn(),
      drawImage,
      clearRect: vi.fn(),
      createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
      createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
      beginPath: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      stroke: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      clip: vi.fn(),
      translate: vi.fn(),
      rotate: vi.fn(),
      scale: vi.fn(),
      fillRect: vi.fn(),
      globalAlpha: 1,
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
    } as unknown as CanvasRenderingContext2D;

    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(fakeCtx);
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    const snapshotCanvas = document.createElement("canvas");
    snapshotCanvas.width = 800;
    snapshotCanvas.height = 600;

    const onFrozen = vi.fn();
    const onComplete = vi.fn();

    render(
      createElement(
        StrictMode,
        null,
        createElement(ShatterOverlay, {
          snapshot: { canvas: snapshotCanvas, width: 800, height: 600, dpr: 1 },
          originX: 400,
          originY: 300,
          onFrozen,
          onComplete,
        }),
      ),
    );

    expect(snapshotCanvas.width).toBe(800);
    expect(snapshotCanvas.height).toBe(600);
    expect(drawImage).toHaveBeenCalled();

    const latestRaf = rafCallbacks[rafCallbacks.length - 1];
    latestRaf?.(16);
    expect(onFrozen).toHaveBeenCalledTimes(1);
    expect(onComplete).not.toHaveBeenCalled();
  });
});
