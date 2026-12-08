import Delaunator from "delaunator";

export interface ShatterPoint {
  x: number;
  y: number;
}

export interface ShatterEdge {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  /** Minimum distance from the impact origin to either endpoint. */
  dist: number;
}

export interface ShatterShard {
  cx: number;
  cy: number;
  local: [ShatterPoint, ShatterPoint, ShatterPoint];
  maxRadius: number;
  distFromOrigin: number;
  dx: number;
  dy: number;
  vx: number;
  vy: number;
  rotation: number;
  vRotation: number;
  tilt: number;
  vTilt: number;
  tiltAxis: number;
  delay: number;
  gravityScale: number;
  shimmerPhase: number;
}

export interface ShatterMesh {
  width: number;
  height: number;
  originX: number;
  originY: number;
  maxDistance: number;
  shards: ShatterShard[];
  edges: ShatterEdge[];
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function triangleArea(a: ShatterPoint, b: ShatterPoint, c: ShatterPoint): number {
  return 0.5 * Math.abs((b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y));
}

/**
 * Generates an impact-clustered Delaunay triangle mesh covering the viewport
 * and initializes outward blast physics for each shard.
 */
export function createShatterMesh(
  width: number,
  height: number,
  originX: number,
  originY: number,
  rng: () => number = Math.random,
): ShatterMesh {
  const safeWidth = Math.max(1, width);
  const safeHeight = Math.max(1, height);
  const ox = clamp(originX, 0, safeWidth);
  const oy = clamp(originY, 0, safeHeight);

  const maxDistance = Math.max(
    Math.hypot(ox, oy),
    Math.hypot(safeWidth - ox, oy),
    Math.hypot(ox, safeHeight - oy),
    Math.hypot(safeWidth - ox, safeHeight - oy),
    1,
  );

  const points: ShatterPoint[] = [];
  const margin = Math.min(24, safeWidth * 0.04, safeHeight * 0.04);

  // Impact point sits inside the interior when away from edges; otherwise
  // keep it slightly inset only if not duplicated on the exact boundary.
  if (ox > 1 && ox < safeWidth - 1 && oy > 1 && oy < safeHeight - 1) {
    points.push({ x: ox, y: oy });
  }

  const isCompact = safeWidth < 640;
  const ringFactors = isCompact
    ? [0.045, 0.1, 0.19, 0.34, 0.56]
    : [0.04, 0.09, 0.17, 0.29, 0.46, 0.72];
  const ringCounts = isCompact ? [7, 10, 12, 14, 12] : [8, 12, 16, 18, 18, 16];

  for (let rIdx = 0; rIdx < ringFactors.length; rIdx += 1) {
    const baseRadius = (ringFactors[rIdx] ?? 0.5) * maxDistance;
    const count = ringCounts[rIdx] ?? 12;
    const angleOffset = rng() * Math.PI * 2;
    const angleJitterSpan = (Math.PI * 1.1) / count;

    for (let i = 0; i < count; i += 1) {
      const angle =
        angleOffset + (i / count) * Math.PI * 2 + (rng() - 0.5) * angleJitterSpan;
      const radius = baseRadius * (0.82 + rng() * 0.36);
      const px = ox + Math.cos(angle) * radius;
      const py = oy + Math.sin(angle) * radius;

      if (
        px > margin &&
        px < safeWidth - margin &&
        py > margin &&
        py < safeHeight - margin
      ) {
        points.push({ x: px, y: py });
      }
    }
  }

  // Exact 4 corners guarantee 100% viewport coverage.
  points.push(
    { x: 0, y: 0 },
    { x: safeWidth, y: 0 },
    { x: safeWidth, y: safeHeight },
    { x: 0, y: safeHeight },
  );

  // Jittered perimeter samples prevent long skinny border slivers.
  const edgeCols = isCompact ? 4 : 7;
  const edgeRows = isCompact ? 4 : 6;
  const colStep = safeWidth / edgeCols;
  const rowStep = safeHeight / edgeRows;

  for (let c = 1; c < edgeCols; c += 1) {
    const jitterTop = (rng() - 0.5) * colStep * 0.5;
    const jitterBottom = (rng() - 0.5) * colStep * 0.5;
    points.push({ x: clamp(c * colStep + jitterTop, 2, safeWidth - 2), y: 0 });
    points.push({
      x: clamp(c * colStep + jitterBottom, 2, safeWidth - 2),
      y: safeHeight,
    });
  }

  for (let r = 1; r < edgeRows; r += 1) {
    const jitterLeft = (rng() - 0.5) * rowStep * 0.5;
    const jitterRight = (rng() - 0.5) * rowStep * 0.5;
    points.push({ x: 0, y: clamp(r * rowStep + jitterLeft, 2, safeHeight - 2) });
    points.push({
      x: safeWidth,
      y: clamp(r * rowStep + jitterRight, 2, safeHeight - 2),
    });
  }

  const delaunay = Delaunator.from(
    points,
    (point) => point.x,
    (point) => point.y,
  );
  const { triangles } = delaunay;

  const shards: ShatterShard[] = [];
  const edgeMap = new Map<string, ShatterEdge>();

  const recordEdge = (i1: number, i2: number) => {
    const aIdx = Math.min(i1, i2);
    const bIdx = Math.max(i1, i2);
    const key = `${aIdx}:${bIdx}`;

    if (edgeMap.has(key)) {
      return;
    }

    const a = points[aIdx];
    const b = points[bIdx];

    if (!a || !b) {
      return;
    }

    const dist = Math.min(Math.hypot(a.x - ox, a.y - oy), Math.hypot(b.x - ox, b.y - oy));
    edgeMap.set(key, { ax: a.x, ay: a.y, bx: b.x, by: b.y, dist });
  };

  for (let i = 0; i < triangles.length; i += 3) {
    const i0 = triangles[i];
    const i1 = triangles[i + 1];
    const i2 = triangles[i + 2];

    if (i0 === undefined || i1 === undefined || i2 === undefined) {
      continue;
    }

    const a = points[i0];
    const b = points[i1];
    const c = points[i2];

    if (!a || !b || !c) {
      continue;
    }

    if (triangleArea(a, b, c) < 4) {
      continue;
    }

    recordEdge(i0, i1);
    recordEdge(i1, i2);
    recordEdge(i2, i0);

    const cx = (a.x + b.x + c.x) / 3;
    const cy = (a.y + b.y + c.y) / 3;

    const la = { x: a.x - cx, y: a.y - cy };
    const lb = { x: b.x - cx, y: b.y - cy };
    const lc = { x: c.x - cx, y: c.y - cy };

    const maxRadius = Math.max(
      Math.hypot(la.x, la.y),
      Math.hypot(lb.x, lb.y),
      Math.hypot(lc.x, lc.y),
    );

    const rx = cx - ox;
    const ry = cy - oy;
    const distFromOrigin = Math.hypot(rx, ry);
    const normDist = Math.min(1, distFromOrigin / maxDistance);

    let ux: number;
    let uy: number;

    if (distFromOrigin > 1) {
      ux = rx / distFromOrigin;
      uy = ry / distFromOrigin;
    } else {
      const randomAngle = rng() * Math.PI * 2;
      ux = Math.cos(randomAngle);
      uy = Math.sin(randomAngle);
    }

    const blastSpeed = (220 + (1 - normDist) * 540) * (0.75 + rng() * 0.5);
    const upwardPop = 120 + (1 - normDist) * 200;
    const vx = ux * blastSpeed + (rng() - 0.5) * 90;
    const vy = uy * blastSpeed - upwardPop;

    const rotSign = rng() < 0.5 ? -1 : 1;
    const vRotation = rotSign * (1.4 + (1 - normDist * 0.5) * 4.2 * rng());

    const tiltSign = rng() < 0.5 ? -1 : 1;
    const vTilt = tiltSign * (2.2 + rng() * 5.0);

    shards.push({
      cx,
      cy,
      local: [la, lb, lc],
      maxRadius,
      distFromOrigin,
      dx: 0,
      dy: 0,
      vx,
      vy,
      rotation: 0,
      vRotation,
      tilt: 0,
      vTilt,
      tiltAxis: rng() * Math.PI * 2,
      delay: Math.pow(normDist, 1.15) * 0.13 + rng() * 0.025,
      gravityScale: 0.85 + rng() * 0.4,
      shimmerPhase: rng() * Math.PI * 2,
    });
  }

  const edges = [...edgeMap.values()].sort((a, b) => a.dist - b.dist);

  return {
    width: safeWidth,
    height: safeHeight,
    originX: ox,
    originY: oy,
    maxDistance,
    shards,
    edges,
  };
}

/**
 * Advances active shards by `dt` seconds. Returns `true` while at least one
 * shard remains near or inside the viewport.
 */
export function stepShatterMesh(
  mesh: ShatterMesh,
  elapsedSinceBreak: number,
  dt: number,
  gravity = 2500,
): boolean {
  const drag = Math.exp(-0.65 * dt);
  let anyVisible = false;

  for (const shard of mesh.shards) {
    if (elapsedSinceBreak >= shard.delay) {
      shard.vx *= drag;
      shard.vy += gravity * shard.gravityScale * dt;
      shard.dx += shard.vx * dt;
      shard.dy += shard.vy * dt;
      shard.rotation += shard.vRotation * dt;
      shard.tilt += shard.vTilt * dt;
    }

    const x = shard.cx + shard.dx;
    const y = shard.cy + shard.dy;
    const pad = shard.maxRadius + 80;

    if (
      x > -pad &&
      x < mesh.width + pad &&
      y > -pad - 120 &&
      y < mesh.height + pad
    ) {
      anyVisible = true;
    }
  }

  return anyVisible;
}
