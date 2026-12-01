import type {
  BridgeState,
  ChatMessage,
  ChatReactionAck,
  ChatReactionUpdate,
  ChatSendAck,
  ChatTypingEvent,
  ClientToServerEvents,
  ClockSyncAck,
  PlaybackCommandAck,
  PlaybackUpdate,
  PresenceUpdate,
  RoomSnapshot,
  ServerToClientEvents,
  TabShareAck,
  TabShareState,
} from "@tempass/shared";
import { io, type Socket } from "socket.io-client";

export type TestSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

const DEFAULT_TIMEOUT_MS = 2_000;

export interface ConnectedSocket {
  socket: TestSocket;
  snapshot: RoomSnapshot;
}

export function connectSocket(url: string, token: string): Promise<ConnectedSocket> {
  const socket: TestSocket = io(url, {
    auth: { token },
    transports: ["websocket"],
    reconnection: false,
    timeout: DEFAULT_TIMEOUT_MS,
  });

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      socket.disconnect();
      reject(new Error("Timed out waiting for room:snapshot"));
    }, DEFAULT_TIMEOUT_MS);

    const cleanup = () => {
      clearTimeout(timer);
      socket.off("room:snapshot", onSnapshot);
      socket.off("connect_error", onError);
    };

    const onSnapshot = (snapshot: RoomSnapshot) => {
      cleanup();
      resolve({ socket, snapshot });
    };

    const onError = (error: Error) => {
      cleanup();
      socket.disconnect();
      reject(error);
    };

    socket.on("room:snapshot", onSnapshot);
    socket.on("connect_error", onError);
  });
}

export function waitForPresence(
  socket: TestSocket,
  predicate: (update: PresenceUpdate) => boolean,
): Promise<PresenceUpdate> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off("presence:update", onPresence);
      reject(new Error("Timed out waiting for a matching presence:update"));
    }, DEFAULT_TIMEOUT_MS);

    const onPresence = (update: PresenceUpdate) => {
      if (!predicate(update)) {
        return;
      }

      clearTimeout(timer);
      socket.off("presence:update", onPresence);
      resolve(update);
    };

    socket.on("presence:update", onPresence);
  });
}

export function waitForChatMessage(
  socket: TestSocket,
  predicate: (message: ChatMessage) => boolean = () => true,
): Promise<ChatMessage> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off("chat:message", onMessage);
      reject(new Error("Timed out waiting for a matching chat:message"));
    }, DEFAULT_TIMEOUT_MS);

    const onMessage = (message: ChatMessage) => {
      if (!predicate(message)) {
        return;
      }

      clearTimeout(timer);
      socket.off("chat:message", onMessage);
      resolve(message);
    };

    socket.on("chat:message", onMessage);
  });
}

export function sendChatMessage(socket: TestSocket, payload: unknown): Promise<ChatSendAck> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("Timed out waiting for chat send acknowledgement"));
    }, DEFAULT_TIMEOUT_MS);

    socket.emit("chat:message", payload, (ack) => {
      clearTimeout(timer);
      resolve(ack);
    });
  });
}

export function waitForChatReaction(
  socket: TestSocket,
  predicate: (update: ChatReactionUpdate) => boolean = () => true,
): Promise<ChatReactionUpdate> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off("chat:reaction", onReaction);
      reject(new Error("Timed out waiting for a matching chat:reaction"));
    }, DEFAULT_TIMEOUT_MS);

    const onReaction = (update: ChatReactionUpdate) => {
      if (!predicate(update)) {
        return;
      }

      clearTimeout(timer);
      socket.off("chat:reaction", onReaction);
      resolve(update);
    };

    socket.on("chat:reaction", onReaction);
  });
}

export function sendChatReaction(
  socket: TestSocket,
  payload: unknown,
): Promise<ChatReactionAck> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("Timed out waiting for chat reaction acknowledgement"));
    }, DEFAULT_TIMEOUT_MS);

    socket.emit("chat:reaction", payload, (ack) => {
      clearTimeout(timer);
      resolve(ack);
    });
  });
}

export function waitForChatTyping(
  socket: TestSocket,
  predicate: (event: ChatTypingEvent) => boolean = () => true,
): Promise<ChatTypingEvent> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off("chat:typing", onTyping);
      reject(new Error("Timed out waiting for a matching chat:typing"));
    }, DEFAULT_TIMEOUT_MS);

    const onTyping = (event: ChatTypingEvent) => {
      if (!predicate(event)) {
        return;
      }

      clearTimeout(timer);
      socket.off("chat:typing", onTyping);
      resolve(event);
    };

    socket.on("chat:typing", onTyping);
  });
}

export function waitForPlaybackState(
  socket: TestSocket,
  predicate: (update: PlaybackUpdate) => boolean = () => true,
): Promise<PlaybackUpdate> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off("playback:state", onState);
      reject(new Error("Timed out waiting for a matching playback:state"));
    }, DEFAULT_TIMEOUT_MS);

    const onState = (update: PlaybackUpdate) => {
      if (!predicate(update)) {
        return;
      }

      clearTimeout(timer);
      socket.off("playback:state", onState);
      resolve(update);
    };

    socket.on("playback:state", onState);
  });
}

export function sendPlaybackCommand(
  socket: TestSocket,
  payload: unknown,
): Promise<PlaybackCommandAck> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("Timed out waiting for playback command acknowledgement"));
    }, DEFAULT_TIMEOUT_MS);

    socket.emit("playback:command", payload, (ack) => {
      clearTimeout(timer);
      resolve(ack);
    });
  });
}

export function sendClockSync(
  socket: TestSocket,
  payload: unknown,
): Promise<ClockSyncAck> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("Timed out waiting for clock synchronization acknowledgement"));
    }, DEFAULT_TIMEOUT_MS);

    socket.emit("clock:sync", payload, (ack) => {
      clearTimeout(timer);
      resolve(ack);
    });
  });
}

export function waitForDisconnect(socket: TestSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off("disconnect", onDisconnect);
      reject(new Error("Timed out waiting for disconnect"));
    }, DEFAULT_TIMEOUT_MS);

    const onDisconnect = () => {
      clearTimeout(timer);
      socket.off("disconnect", onDisconnect);
      resolve();
    };

    socket.on("disconnect", onDisconnect);
  });
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** Connects as the companion script: it never counts as presence. */
export function connectBridge(url: string, token: string): Promise<TestSocket> {
  const socket: TestSocket = io(url, {
    auth: { token, role: "bridge" },
    transports: ["websocket"],
    reconnection: false,
    timeout: DEFAULT_TIMEOUT_MS,
  });

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.disconnect();
      reject(new Error("Timed out waiting for the bridge to connect"));
    }, DEFAULT_TIMEOUT_MS);

    socket.on("connect", () => {
      clearTimeout(timer);
      resolve(socket);
    });

    socket.on("connect_error", (error) => {
      clearTimeout(timer);
      socket.disconnect();
      reject(error);
    });
  });
}

export function waitForBridgeState(
  socket: TestSocket,
  predicate: (state: BridgeState | null) => boolean = () => true,
): Promise<BridgeState | null> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off("bridge:state", onState);
      reject(new Error("Timed out waiting for a matching bridge:state"));
    }, DEFAULT_TIMEOUT_MS);

    const onState = (state: BridgeState | null) => {
      if (!predicate(state)) {
        return;
      }

      clearTimeout(timer);
      socket.off("bridge:state", onState);
      resolve(state);
    };

    socket.on("bridge:state", onState);
  });
}

export function waitForShareState(
  socket: TestSocket,
  predicate: (state: TabShareState | null) => boolean = () => true,
): Promise<TabShareState | null> {  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off("share:state", onState);
      reject(new Error("Timed out waiting for a matching share:state"));
    }, DEFAULT_TIMEOUT_MS);

    const onState = (state: TabShareState | null) => {
      if (!predicate(state)) {
        return;
      }

      clearTimeout(timer);
      socket.off("share:state", onState);
      resolve(state);
    };

    socket.on("share:state", onState);
  });
}

export function sendShareStart(
  socket: TestSocket,
  payload: unknown,
): Promise<TabShareAck> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("Timed out waiting for share start acknowledgement"));
    }, DEFAULT_TIMEOUT_MS);

    socket.emit("share:start", payload, (ack) => {
      clearTimeout(timer);
      resolve(ack);
    });
  });
}

export function sendShareStop(socket: TestSocket): Promise<TabShareAck> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("Timed out waiting for share stop acknowledgement"));
    }, DEFAULT_TIMEOUT_MS);

    socket.emit("share:stop", {}, (ack) => {
      clearTimeout(timer);
      resolve(ack);
    });
  });
}
