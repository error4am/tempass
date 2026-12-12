import { createServer as createHttpServer } from "node:http";

import { MAX_CHAT_IMAGE_BYTES, ROOM_MEDIA_MAX_BYTES } from "@tempass/shared";

import { createApp } from "./app";
import { config } from "./config";
import { RoomService } from "./domain/roomService";
import type { RoomServiceOptions } from "./domain/types";
import { attachRealtime, broadcastRoomPresence } from "./realtime/io";
import { MemoryMediaStore } from "./storage/mediaStore";
import { MemoryRoomRepository } from "./storage/memoryRoomRepository";

export interface TempassRuntimeOptions {
  capacity?: number;
  maxRooms?: number;
  roomCreateRateLimitWindowMs?: number;
  roomCreateRateLimitMaxRequests?: number;
  roomJoinRateLimitWindowMs?: number;
  roomJoinRateLimitMaxRequests?: number;
  reconnectGraceMs?: number;
  emptyRoomTtlMs?: number;
  roomMaxAgeMs?: number;
  cleanupIntervalMs?: number;
  chatHistoryLimit?: number;
  chatRateLimitWindowMs?: number;
  chatRateLimitMaxMessages?: number;
  chatReactionRateLimitWindowMs?: number;
  chatReactionRateLimitMax?: number;
  playbackRateLimitWindowMs?: number;
  playbackRateLimitMaxCommands?: number;
  mediaMaxImageBytes?: number;
  mediaRoomMaxBytes?: number;
  mediaGlobalMaxBytes?: number;
  mediaUploadRateLimitWindowMs?: number;
  mediaUploadRateLimitMaxUploads?: number;
  corsOrigin?: string;
  webOrigin?: string;
  now?: RoomServiceOptions["now"];
}

export interface TempassRuntime {
  app: ReturnType<typeof createApp>;
  httpServer: ReturnType<typeof createHttpServer>;
  io: ReturnType<typeof attachRealtime>;
  roomService: RoomService;
  sweep: () => void;
  close: () => Promise<void>;
}

export function createRuntime(options: TempassRuntimeOptions = {}): TempassRuntime {
  const corsOrigin = options.corsOrigin ?? config.corsOrigin;
  const webOrigin = options.webOrigin ?? config.webOrigin;
  const cleanupIntervalMs = options.cleanupIntervalMs ?? config.cleanupIntervalMs;

  const mediaStore = new MemoryMediaStore({
    maxImageBytes: options.mediaMaxImageBytes ?? MAX_CHAT_IMAGE_BYTES,
    roomMaxBytes: options.mediaRoomMaxBytes ?? ROOM_MEDIA_MAX_BYTES,
    globalMaxBytes: options.mediaGlobalMaxBytes ?? config.mediaGlobalMaxBytes,
  });

  const roomService = new RoomService(new MemoryRoomRepository(), {
    capacity: options.capacity ?? config.maxParticipants,
    maxRooms: options.maxRooms ?? config.maxRooms,
    reconnectGraceMs: options.reconnectGraceMs ?? config.reconnectGraceMs,
    emptyRoomTtlMs: options.emptyRoomTtlMs ?? config.emptyRoomTtlMs,
    roomMaxAgeMs: options.roomMaxAgeMs ?? config.roomMaxAgeMs,
    chatHistoryLimit: options.chatHistoryLimit,
    mediaStore,
    ...(options.now ? { now: options.now } : {}),
  });

  const app = createApp({
    roomService,
    webOrigin,
    corsOrigin,
    roomsOptions: {
      createRateLimitWindowMs: options.roomCreateRateLimitWindowMs,
      createRateLimitMaxRequests: options.roomCreateRateLimitMaxRequests,
      joinRateLimitWindowMs: options.roomJoinRateLimitWindowMs,
      joinRateLimitMaxRequests: options.roomJoinRateLimitMaxRequests,
    },
    mediaOptions: {
      uploadRateLimitWindowMs: options.mediaUploadRateLimitWindowMs,
      uploadRateLimitMaxUploads: options.mediaUploadRateLimitMaxUploads,
    },
  });
  const httpServer = createHttpServer(app);
  const io = attachRealtime(httpServer, roomService, {
    corsOrigin,
    chatRateLimitWindowMs: options.chatRateLimitWindowMs,
    chatRateLimitMaxMessages: options.chatRateLimitMaxMessages,
    chatReactionRateLimitWindowMs: options.chatReactionRateLimitWindowMs,
    chatReactionRateLimitMax: options.chatReactionRateLimitMax,
    playbackRateLimitWindowMs: options.playbackRateLimitWindowMs,
    playbackRateLimitMaxCommands: options.playbackRateLimitMaxCommands,
  });

  const sweep = () => {
    const changedRoomIds = roomService.sweep();

    for (const roomId of changedRoomIds) {
      if (roomService.getPresence(roomId)) {
        broadcastRoomPresence(io, roomService, roomId);
      } else {
        io.in(roomId).disconnectSockets(true);
      }
    }
  };

  const cleanupTimer = setInterval(sweep, cleanupIntervalMs);
  cleanupTimer.unref();

  let closing: Promise<void> | null = null;

  const close = (): Promise<void> => {
    closing ??= (async () => {
      clearInterval(cleanupTimer);
      await new Promise<void>((resolve) => {
        io.close(() => resolve());
      });

      if (httpServer.listening) {
        await new Promise<void>((resolve, reject) => {
          httpServer.close((error) => {
            if (error) {
              reject(error);
              return;
            }

            resolve();
          });
        });
      }
    })();

    return closing;
  };

  return { app, httpServer, io, roomService, sweep, close };
}
