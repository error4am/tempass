import { Router, type Request } from "express";
import type { z } from "zod";

import {
  createRoomRequestSchema,
  joinRoomRequestSchema,
  publicRoomSchema,
  roomAccessResponseSchema,
  roomIdSchema,
  roomInvitePath,
  type RoomAccessResponse,
} from "@tempass/shared";

import { RoomError } from "../../domain/errors";
import type { RoomService } from "../../domain/roomService";
import type { RoomAccess } from "../../domain/types";
import { consumeSlidingWindow } from "../../util/rateLimit";

const DEFAULT_CREATE_RATE_LIMIT_WINDOW_MS = 10 * 60_000;
const DEFAULT_CREATE_RATE_LIMIT_MAX_REQUESTS = 30;
const DEFAULT_JOIN_RATE_LIMIT_WINDOW_MS = 5 * 60_000;
const DEFAULT_JOIN_RATE_LIMIT_MAX_REQUESTS = 10;
const MAX_TRACKED_IP_BUCKETS = 4_096;

export interface RoomsRouterOptions {
  createRateLimitWindowMs?: number;
  createRateLimitMaxRequests?: number;
  joinRateLimitWindowMs?: number;
  joinRateLimitMaxRequests?: number;
}

export function createRoomsRouter(
  roomService: RoomService,
  webOrigin: string,
  options: RoomsRouterOptions = {},
) {
  const router = Router();
  const normalizedWebOrigin = webOrigin.replace(/\/+$/, "");
  const createRateLimitWindowMs =
    options.createRateLimitWindowMs ?? DEFAULT_CREATE_RATE_LIMIT_WINDOW_MS;
  const createRateLimitMaxRequests =
    options.createRateLimitMaxRequests ?? DEFAULT_CREATE_RATE_LIMIT_MAX_REQUESTS;
  const joinRateLimitWindowMs =
    options.joinRateLimitWindowMs ?? DEFAULT_JOIN_RATE_LIMIT_WINDOW_MS;
  const joinRateLimitMaxRequests =
    options.joinRateLimitMaxRequests ?? DEFAULT_JOIN_RATE_LIMIT_MAX_REQUESTS;
  const recentCreates = new Map<string, number[]>();
  const recentJoinsByRoom = new Map<string, number[]>();
  const recentJoinsByIp = new Map<string, number[]>();

  router.post("/api/rooms", async (request, response, next) => {
    try {
      const now = roomService.getServerTime();
      consumeIpAllowance(
        recentCreates,
        getClientIp(request),
        now,
        createRateLimitWindowMs,
        createRateLimitMaxRequests,
      );

      const input = parse(createRoomRequestSchema, request.body);
      const result = await roomService.createRoom(input);

      response.status(201).json(toAccessResponse(result, roomService, normalizedWebOrigin));
    } catch (error) {
      next(error);
    }
  });

  router.get("/api/rooms/:roomId", (request, response, next) => {
    try {
      const roomId = parseRoomId(request.params.roomId);
      const room = roomService.getPublicRoom(roomId);

      if (!room) {
        throw new RoomError("ROOM_NOT_FOUND");
      }

      response.status(200).json(publicRoomSchema.parse(room));
    } catch (error) {
      next(error);
    }
  });

  router.post("/api/rooms/:roomId/join", async (request, response, next) => {
    try {
      const roomId = parseRoomId(request.params.roomId);
      const now = roomService.getServerTime();
      const clientIp = getClientIp(request);

      consumeIpAllowance(
        recentJoinsByRoom,
        `${clientIp}:${roomId}`,
        now,
        joinRateLimitWindowMs,
        joinRateLimitMaxRequests,
      );
      consumeIpAllowance(
        recentJoinsByIp,
        clientIp,
        now,
        joinRateLimitWindowMs,
        joinRateLimitMaxRequests * 3,
      );

      const input = parse(joinRoomRequestSchema, request.body);
      const result = await roomService.joinRoom(roomId, input);

      response.status(200).json(toAccessResponse(result, roomService, normalizedWebOrigin));
    } catch (error) {
      next(error);
    }
  });

  return router;
}

function getClientIp(request: Request): string {
  return request.ip || request.socket.remoteAddress || "unknown";
}

function consumeIpAllowance(
  buckets: Map<string, number[]>,
  key: string,
  now: number,
  windowMs: number,
  maxRequests: number,
): void {
  if (buckets.size > 1_024) {
    for (const [existingKey, times] of buckets) {
      const latest = times[times.length - 1];

      if (latest === undefined || now - latest >= windowMs) {
        buckets.delete(existingKey);
      }
    }
  }

  while (buckets.size >= MAX_TRACKED_IP_BUCKETS && !buckets.has(key)) {
    const oldestKey = buckets.keys().next().value;

    if (oldestKey === undefined) {
      break;
    }

    buckets.delete(oldestKey);
  }

  const times = buckets.get(key) ?? [];

  if (!consumeSlidingWindow(times, now, windowMs, maxRequests)) {
    buckets.set(key, times);
    throw new RoomError("RATE_LIMITED");
  }

  buckets.set(key, times);
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);

  if (!result.success) {
    throw new RoomError("INVALID_INPUT");
  }

  return result.data;
}

function parseRoomId(value: unknown): string {
  const result = roomIdSchema.safeParse(value);

  if (!result.success) {
    throw new RoomError("ROOM_NOT_FOUND");
  }

  return result.data;
}

function toAccessResponse(
  result: RoomAccess,
  roomService: RoomService,
  webOrigin: string,
): RoomAccessResponse {
  return roomAccessResponseSchema.parse({
    room: roomService.toPublicRoom(result.room),
    participant: roomService.toPublicParticipant(result.participant),
    sessionToken: result.token,
    inviteUrl: `${webOrigin}${roomInvitePath(result.room.id)}`,
  });
}
