import { useEffect, useRef } from "react";

import { createShatterMesh, stepShatterMesh } from "../lib/shatterMesh";
import type { ViewportSnapshot } from "../lib/shatterSnapshot";

interface ShatterOverlayProps {
  snapshot: ViewportSnapshot;
  originX: number;
  originY: number;
  onFrozen: () => void;
  onComplete: () => void;
}

const CRACK_DURATION_S = 0.11;
const FADE_START_S = 1.18;
const MAX_DURATION_S = 1.45;

function easeOutCubic(t: number): number {
  const clamped = Math.min(1, Math.max(0, t));
  return 1 - Math.pow(1 - clamped, 3);
}

function signedMinScale(value: number, minMagnitude: number): number {
  if (Math.abs(value) >= minMagnitude) {
    return value;
  }

  return value < 0 ? -minMagnitude : minMagnitude;
}

/**
 * Full-viewport Canvas 2D glass shatter overlay. Paints the intact frozen DOM
 * snapshot on frame 0 so the underlying route swap is invisible, sweeps crack
 * lines outward from the click point, then blasts Delaunay shards away with
 * gravity, rotation, pseudo-3D tumble, and specular rim highlights.
 */
export function ShatterOverlay({
  snapshot,
  originX,
  originY,
  onFrozen,
  onComplete,
}: ShatterOverlayProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const onFrozenRef = useRef(onFrozen);
  const onCompleteRef = useRef(onComplete);
  onFrozenRef.current = onFrozen;
  onCompleteRef.current = onComplete;

  useEffect(() => {
    const canvas = canvasRef.current;

    if (!canvas) {
      onFrozenRef.current();
      onCompleteRef.current();
      return;
    }

    const ctx = canvas.getContext("2d");

    if (!ctx || snapshot.canvas.width === 0 || snapshot.canvas.height === 0) {
      onFrozenRef.current();
      onCompleteRef.current();
      return;
    }

    const { width, height, dpr } = snapshot;
    canvas.width = Math.max(1, Math.round(width * dpr));
    canvas.height = Math.max(1, Math.round(height * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const mesh = createShatterMesh(width, height, originX, originY);

    // Frame 0: paint the unbroken snapshot before swapping routes underneath.
    ctx.drawImage(snapshot.canvas, 0, 0, width, height);

    let rafId = 0;
    let finished = false;
    let frozenNotified = false;
    let startTimeMs: number | null = null;
    let prevTimeMs: number | null = null;

    const cleanupResources = () => {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }

      window.removeEventListener("popstate", abort);
      window.removeEventListener("resize", handleResize);
      canvas.width = 0;
      canvas.height = 0;
    };

    const finish = () => {
      if (finished) {
        return;
      }

      finished = true;

      if (!frozenNotified) {
        frozenNotified = true;
        onFrozenRef.current();
      }

      cleanupResources();
      onCompleteRef.current();
    };

    const abort = () => {
      finish();
    };

    const handleResize = () => {
      if (
        Math.abs(window.innerWidth - width) > 40 ||
        Math.abs(window.innerHeight - height) > 40
      ) {
        finish();
      }
    };

    window.addEventListener("popstate", abort);
    window.addEventListener("resize", handleResize);

    const renderFrame = (nowMs: number) => {
      if (finished) {
        return;
      }

      if (!frozenNotified) {
        frozenNotified = true;
        onFrozenRef.current();
      }

      if (startTimeMs === null) {
        startTimeMs = nowMs;
        prevTimeMs = nowMs;
      }

      const elapsed = (nowMs - startTimeMs) / 1000;
      const rawDt = ((nowMs - (prevTimeMs ?? nowMs)) / 1000) || 1 / 60;
      const dt = Math.min(rawDt, 0.05);
      prevTimeMs = nowMs;

      if (elapsed >= MAX_DURATION_S) {
        finish();
        return;
      }

      if (elapsed < CRACK_DURATION_S) {
        const crackProgress = easeOutCubic(elapsed / CRACK_DURATION_S);
        const crackRadius = crackProgress * mesh.maxDistance * 1.05;

        ctx.globalAlpha = 1;
        ctx.clearRect(0, 0, width, height);
        ctx.drawImage(snapshot.canvas, 0, 0, width, height);

        // Subtle impact glow radiating outward without strobe flashing.
        const glowAlpha = (1 - crackProgress) * 0.28;
        const glowRadius = 24 + crackProgress * 150;
        const glow = ctx.createRadialGradient(
          mesh.originX,
          mesh.originY,
          0,
          mesh.originX,
          mesh.originY,
          glowRadius,
        );
        glow.addColorStop(0, `rgba(255, 228, 234, ${glowAlpha})`);
        glow.addColorStop(0.45, `rgba(255, 81, 106, ${glowAlpha * 0.55})`);
        glow.addColorStop(1, "rgba(255, 81, 106, 0)");
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(mesh.originX, mesh.originY, glowRadius, 0, Math.PI * 2);
        ctx.fill();

        // Dark fracture shadow pass.
        ctx.beginPath();
        for (const edge of mesh.edges) {
          if (edge.dist > crackRadius) {
            break;
          }
          ctx.moveTo(edge.ax, edge.ay);
          ctx.lineTo(edge.bx, edge.by);
        }
        ctx.strokeStyle = "rgba(0, 0, 0, 0.55)";
        ctx.lineWidth = 1.8;
        ctx.stroke();

        // Specular fracture edge pass.
        ctx.strokeStyle = "rgba(255, 240, 244, 0.72)";
        ctx.lineWidth = 0.9;
        ctx.stroke();

        rafId = window.requestAnimationFrame(renderFrame);
        return;
      }

      const elapsedSinceBreak = elapsed - CRACK_DURATION_S;
      const anyVisible = stepShatterMesh(mesh, elapsedSinceBreak, dt);

      if (!anyVisible) {
        finish();
        return;
      }

      const globalAlpha =
        elapsed > FADE_START_S
          ? Math.max(0, 1 - (elapsed - FADE_START_S) / (MAX_DURATION_S - FADE_START_S))
          : 1;

      ctx.clearRect(0, 0, width, height);

      for (const shard of mesh.shards) {
        const drawX = shard.cx + shard.dx;
        const drawY = shard.cy + shard.dy;
        const pad = shard.maxRadius + 32;

        if (
          drawX < -pad ||
          drawX > width + pad ||
          drawY < -pad - 120 ||
          drawY > height + pad
        ) {
          continue;
        }

        const [p0, p1, p2] = shard.local;
        const sheen = Math.abs(Math.sin(shard.tilt + shard.shimmerPhase));
        const tiltScale = signedMinScale(Math.cos(shard.tilt), 0.14);

        ctx.save();
        ctx.globalAlpha = globalAlpha;
        ctx.translate(drawX, drawY);
        ctx.rotate(shard.rotation);
        ctx.rotate(shard.tiltAxis);
        ctx.scale(1, tiltScale);
        ctx.rotate(-shard.tiltAxis);

        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.closePath();

        ctx.save();
        ctx.clip();

        ctx.drawImage(snapshot.canvas, -shard.cx, -shard.cy, width, height);

        // Specular catch-light glint across the tilted glass facet.
        if (sheen > 0.08) {
          const r = shard.maxRadius;
          const glint = ctx.createLinearGradient(-r, -r, r, r);
          glint.addColorStop(0, `rgba(255, 255, 255, ${(0.18 * sheen).toFixed(3)})`);
          glint.addColorStop(0.55, `rgba(255, 178, 183, ${(0.08 * sheen).toFixed(3)})`);
          glint.addColorStop(1, "rgba(255, 255, 255, 0)");
          ctx.fillStyle = glint;
          ctx.fillRect(-r, -r, r * 2, r * 2);
        }

        ctx.restore();

        // Crisp specular glass edge highlight.
        ctx.strokeStyle = `rgba(255, 242, 245, ${(0.18 + 0.45 * sheen).toFixed(3)})`;
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.restore();
      }

      rafId = window.requestAnimationFrame(renderFrame);
    };

    rafId = window.requestAnimationFrame(renderFrame);

    return () => {
      finished = true;
      cleanupResources();
    };
  }, [snapshot, originX, originY]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      data-shatter-ignore="true"
      className="pointer-events-none fixed inset-0 z-50 block h-full w-full"
    />
  );
}
