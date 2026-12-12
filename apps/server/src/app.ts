import cors from "cors";
import express from "express";

import type { RoomService } from "./domain/roomService";
import { errorHandler } from "./http/middleware/errorHandler";
import { createMediaRouter, type MediaRouterOptions } from "./http/routes/media";
import { createRoomsRouter, type RoomsRouterOptions } from "./http/routes/rooms";
import { healthRouter } from "./http/routes/health";

interface AppDependencies {
  roomService: RoomService;
  webOrigin: string;
  corsOrigin: string;
  roomsOptions?: RoomsRouterOptions;
  mediaOptions?: MediaRouterOptions;
}

export function createApp({
  roomService,
  webOrigin,
  corsOrigin,
  roomsOptions,
  mediaOptions,
}: AppDependencies) {
  const app = express();

  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use((_request, response, next) => {
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("X-Frame-Options", "DENY");
    response.setHeader("Referrer-Policy", "no-referrer");
    next();
  });
  app.use(cors({ origin: corsOrigin }));
  app.use(express.json({ limit: "8kb" }));
  app.use(healthRouter);
  app.use(createRoomsRouter(roomService, webOrigin, roomsOptions));
  app.use(createMediaRouter(roomService, mediaOptions));

  app.use((_request, response) => {
    response.status(404).json({ code: "NOT_FOUND", message: "Route not found" });
  });

  app.use(errorHandler);

  return app;
}
