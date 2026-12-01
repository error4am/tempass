import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent as ReactClipboardEvent,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
} from "react";

import {
  CHAT_IMAGE_MIME_TYPES,
  CHAT_QUICK_REACTIONS,
  MAX_CHAT_IMAGE_BYTES,
  MAX_CHAT_MESSAGE_LENGTH,
  countChatGraphemes,
  type ChatMedia,
  type ChatMessage,
  type ChatReaction,
  type ChatReactionAck,
  type ChatSendAck,
} from "@tempass/shared";

import { isEmojiOnlyMessage } from "../lib/emoji";
import { chatErrorMessage, mediaErrorMessage } from "../lib/roomErrors";
import { EmojiPicker } from "./EmojiPicker";
import {
  ArrowDownIcon,
  BellIcon,
  BellOffIcon,
  ChatBubbleIcon,
  ImageIcon,
  PlusIcon,
  ReplyIcon,
  SendIcon,
  SmileIcon,
  XIcon,
} from "./Icons";

export interface TypingParticipant {
  id: string;
  name: string;
}

interface ChatPanelProps {
  messages: ChatMessage[];
  selfId: string;
  connected: boolean;
  onSend: (text: string, mediaId?: string, replyToId?: string) => Promise<ChatSendAck>;
  onReact?: (messageId: string, emoji: string) => Promise<ChatReactionAck>;
  onUploadImage?: (
    file: File,
    options: { onProgress: (fraction: number) => void; signal: AbortSignal },
  ) => Promise<ChatMedia>;
  loadImageUrl?: (mediaId: string) => Promise<string>;
  pendingMessageIds?: ReadonlySet<string>;
  typingUsers?: ReadonlyArray<TypingParticipant>;
  onTypingChange?: (typing: boolean) => void;
  soundEnabled?: boolean;
  onToggleSound?: () => void;
}

interface PendingImage {
  file: File;
  previewUrl: string;
}

interface ViewerImage {
  url: string;
  alt: string;
}

interface ReactionTrayState {
  messageId: string;
  expanded: boolean;
}

interface ReactionGroup {
  emoji: string;
  count: number;
  reactedBySelf: boolean;
  names: string[];
}

const ACCEPTED_IMAGE_TYPES = CHAT_IMAGE_MIME_TYPES.join(",");
const MAX_IMAGE_MEGABYTES = Math.round(MAX_CHAT_IMAGE_BYTES / (1024 * 1024));
const TYPING_HEARTBEAT_MS = 2_000;
const TYPING_IDLE_MS = 2_500;

function formatTypingLabel(typingUsers: ReadonlyArray<TypingParticipant>): string {
  if (typingUsers.length === 1) {
    return `${typingUsers[0]!.name} is typing…`;
  }

  if (typingUsers.length === 2) {
    return `${typingUsers[0]!.name} and ${typingUsers[1]!.name} are typing…`;
  }

  return "Several people are typing…";
}

const TIMESTAMP_FORMATTER = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

function formatTimestamp(value: string): string {
  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return "";
  }

  return TIMESTAMP_FORMATTER.format(date);
}

function formatReplySummary(text: string, hasMedia: boolean): string {
  const singleLine = text.replace(/\s+/g, " ").trim();

  if (singleLine && hasMedia) {
    return `Photo · ${singleLine}`;
  }

  if (singleLine) {
    return singleLine;
  }

  return hasMedia ? "Photo" : "";
}

function groupReactions(
  reactions: ChatReaction[] | undefined,
  selfId: string,
): ReactionGroup[] {
  if (!reactions || reactions.length === 0) {
    return [];
  }

  const byEmoji = new Map<string, ReactionGroup>();

  for (const reaction of reactions) {
    const existing = byEmoji.get(reaction.emoji);
    const label = reaction.participantId === selfId ? "You" : reaction.participantName;

    if (existing) {
      existing.count += 1;

      if (reaction.participantId === selfId) {
        existing.reactedBySelf = true;
      }

      existing.names.push(label);
    } else {
      byEmoji.set(reaction.emoji, {
        emoji: reaction.emoji,
        count: 1,
        reactedBySelf: reaction.participantId === selfId,
        names: [label],
      });
    }
  }

  return [...byEmoji.values()];
}

export const ChatPanel = memo(function ChatPanel({
  messages,
  selfId,
  connected,
  onSend,
  onReact,
  onUploadImage,
  loadImageUrl,
  pendingMessageIds,
  typingUsers,
  onTypingChange,
  soundEnabled = true,
  onToggleSound,
}: ChatPanelProps) {
  const [error, setError] = useState<string | null>(null);
  const [replyingTo, setReplyingTo] = useState<ChatMessage | null>(null);
  const [highlightedMessageId, setHighlightedMessageId] = useState<string | null>(null);
  const [reactionTray, setReactionTray] = useState<ReactionTrayState | null>(null);
  const [viewer, setViewer] = useState<ViewerImage | null>(null);
  const [unreadCount, setUnreadCount] = useState(0);
  const [focusComposerSignal, setFocusComposerSignal] = useState(0);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const stickToBottom = useRef(true);
  const prevLastMessageIdRef = useRef<string | null>(
    messages.length > 0 ? (messages[messages.length - 1]?.id ?? null) : null,
  );
  const messageRefs = useRef<Map<string, HTMLLIElement>>(new Map());
  const highlightTimer = useRef<number | null>(null);
  const reactionTrayRef = useRef<HTMLDivElement | null>(null);
  const reactionTriggerRefs = useRef<Map<string, HTMLButtonElement>>(new Map());

  const messageIds = useMemo(
    () => new Set(messages.map((message) => message.id)),
    [messages],
  );

  useEffect(() => {
    const lastMessage = messages.length > 0 ? messages[messages.length - 1] : null;
    const prevLastId = prevLastMessageIdRef.current;
    prevLastMessageIdRef.current = lastMessage?.id ?? null;

    if (stickToBottom.current) {
      const container = scrollRef.current;

      if (container) {
        container.scrollTop = container.scrollHeight;
      }

      setUnreadCount((current) => (current === 0 ? current : 0));
      return;
    }

    if (!lastMessage || lastMessage.id === prevLastId) {
      return;
    }

    // Count newly appended messages from other participants while scrolled up.
    const prevIndex = prevLastId ? messages.findIndex((entry) => entry.id === prevLastId) : -1;
    const appended = prevIndex >= 0 ? messages.slice(prevIndex + 1) : [lastMessage];
    const incomingCount = appended.filter((entry) => entry.senderId !== selfId).length;

    if (incomingCount > 0) {
      setUnreadCount((current) => current + incomingCount);
    }
  }, [messages, selfId]);

  useEffect(() => {
    return () => {
      if (highlightTimer.current !== null) {
        window.clearTimeout(highlightTimer.current);
        highlightTimer.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!reactionTray) {
      return;
    }

    const trayElement = reactionTrayRef.current;

    if (trayElement && typeof trayElement.scrollIntoView === "function") {
      trayElement.scrollIntoView({ block: "nearest" });
    }

    const handleMouseDown = (event: MouseEvent) => {
      const target = event.target;

      if (!(target instanceof Node)) {
        return;
      }

      if (reactionTrayRef.current?.contains(target)) {
        return;
      }

      const trigger = reactionTriggerRefs.current.get(reactionTray.messageId);

      if (trigger?.contains(target)) {
        return;
      }

      setReactionTray(null);
    };

    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        setReactionTray(null);
      }
    };

    document.addEventListener("mousedown", handleMouseDown);
    window.addEventListener("keydown", handleKeyDown);

    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [reactionTray]);

  useEffect(() => {
    if (!viewer) {
      return;
    }

    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        setViewer(null);
      }
    };

    window.addEventListener("keydown", handleKeyDown);

    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [viewer]);

  function handleScroll() {
    const container = scrollRef.current;

    if (!container) {
      return;
    }

    const atBottom =
      container.scrollHeight - container.scrollTop - container.clientHeight < 80;
    stickToBottom.current = atBottom;

    if (atBottom) {
      setUnreadCount((current) => (current === 0 ? current : 0));
    }
  }

  function scrollToLatest() {
    const container = scrollRef.current;

    stickToBottom.current = true;
    setUnreadCount(0);

    if (container) {
      container.scrollTop = container.scrollHeight;
    }
  }

  const setMessageNode = useCallback((messageId: string, node: HTMLLIElement | null) => {
    if (node) {
      messageRefs.current.set(messageId, node);
    } else {
      messageRefs.current.delete(messageId);
    }
  }, []);

  const setTriggerNode = useCallback((messageId: string, node: HTMLButtonElement | null) => {
    if (node) {
      reactionTriggerRefs.current.set(messageId, node);
    } else {
      reactionTriggerRefs.current.delete(messageId);
    }
  }, []);

  const handleStartReply = useCallback((message: ChatMessage) => {
    setReplyingTo(message);
    setReactionTray(null);
    setError(null);
    setFocusComposerSignal((count) => count + 1);
  }, []);

  const handleCancelReply = useCallback(() => {
    setReplyingTo(null);
    setFocusComposerSignal((count) => count + 1);
  }, []);

  const handleClearReply = useCallback(() => {
    setReplyingTo(null);
  }, []);

  const handleJumpToMessage = useCallback((messageId: string) => {
    const element = messageRefs.current.get(messageId);

    if (!element) {
      return;
    }

    if (typeof element.scrollIntoView === "function") {
      element.scrollIntoView({ behavior: "smooth", block: "center" });
    }

    setHighlightedMessageId(messageId);

    if (highlightTimer.current !== null) {
      window.clearTimeout(highlightTimer.current);
    }

    highlightTimer.current = window.setTimeout(() => {
      setHighlightedMessageId((current) => (current === messageId ? null : current));
      highlightTimer.current = null;
    }, 1_600);
  }, []);

  const handleToggleReactionTray = useCallback((messageId: string) => {
    setReactionTray((current) =>
      current?.messageId === messageId ? null : { messageId, expanded: false },
    );
  }, []);

  const handleExpandReactionTray = useCallback((messageId: string) => {
    setReactionTray((current) =>
      current?.messageId === messageId
        ? { messageId, expanded: !current.expanded }
        : current,
    );
  }, []);

  const handleCloseReactionTray = useCallback(() => {
    setReactionTray(null);
  }, []);

  const handleReact = useCallback(
    async (messageId: string, emoji: string) => {
      if (!onReact || !connected) {
        return;
      }

      setReactionTray(null);
      setError(null);

      try {
        const ack = await onReact(messageId, emoji);

        if (!ack.ok) {
          setError(chatErrorMessage(ack.code));
        }
      } catch {
        setError(chatErrorMessage("INTERNAL"));
      }
    },
    [connected, onReact],
  );

  return (
    <section
      aria-labelledby="chat-heading"
      className="flex h-[min(34rem,72dvh)] min-h-0 min-w-0 flex-col rounded-xl border border-white/[0.08] bg-[#1c1b1d] shadow-2xl shadow-black/30 lg:h-full"
    >
      <div className="flex min-w-0 shrink-0 items-center justify-between gap-3 rounded-t-xl border-b border-white/[0.06] bg-[#201f22]/80 px-4 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="relative shrink-0">
            <ChatBubbleIcon className="h-4 w-4 text-[#ff516a]" />
            <span
              aria-hidden="true"
              className={`absolute -bottom-0.5 -right-0.5 h-1.5 w-1.5 rounded-full ${
                connected ? "bg-[#4edea3]" : "bg-amber-300"
              }`}
            />
          </div>
          <h2 id="chat-heading" className="font-display text-sm font-semibold text-[#e5e1e4]">
            Chat
          </h2>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className="font-mono text-[10px] uppercase tracking-wider text-[#8d8487]">
            Recent messages only
          </span>
          {onToggleSound ? (
            <button
              type="button"
              onClick={onToggleSound}
              aria-label={soundEnabled ? "Mute chat notifications" : "Unmute chat notifications"}
              aria-pressed={soundEnabled}
              title={soundEnabled ? "Notification sound on" : "Notification sound muted"}
              className={`inline-flex h-7 w-7 items-center justify-center rounded-md border border-white/[0.08] bg-[#1c1b1d] transition hover:bg-[#2a2a2c] ${
                soundEnabled ? "text-[#e5e1e4]" : "text-[#6c666d]"
              }`}
            >
              {soundEnabled ? (
                <BellIcon className="h-3.5 w-3.5" />
              ) : (
                <BellOffIcon className="h-3.5 w-3.5" />
              )}
            </button>
          ) : null}
        </div>
      </div>

      {!connected ? (
        <p
          role="status"
          className="mx-3 mt-3 shrink-0 rounded-lg border border-amber-400/25 bg-amber-400/10 px-3 py-2 text-xs text-amber-100"
        >
          Chat is paused until the room connection is ready.
        </p>
      ) : null}

      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        <div
          ref={scrollRef}
          onScroll={handleScroll}
          role="log"
          aria-live="polite"
          aria-label="Chat messages"
          className="chat-scroll min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain bg-[#131315]/70 px-3.5 py-3"
        >
          {messages.length === 0 ? (
            <p className="px-1 py-8 text-center text-sm text-[#8d8487]">
              No messages yet. Say hello.
            </p>
          ) : (
            <ol className="flex min-w-0 flex-col gap-3">
              {messages.map((message) => {
                const isTrayOpen = reactionTray?.messageId === message.id;

                return (
                  <ChatMessageRow
                    key={message.id}
                    message={message}
                    selfId={selfId}
                    connected={connected}
                    canReact={Boolean(onReact)}
                    isPending={pendingMessageIds?.has(message.id) ?? false}
                    isHighlighted={highlightedMessageId === message.id}
                    isTrayOpen={isTrayOpen}
                    isTrayExpanded={isTrayOpen && reactionTray.expanded}
                    replyTargetExists={
                      message.replyTo ? messageIds.has(message.replyTo.id) : false
                    }
                    loadImageUrl={loadImageUrl}
                    reactionTrayRef={reactionTrayRef}
                    setMessageNode={setMessageNode}
                    setTriggerNode={setTriggerNode}
                    onReply={handleStartReply}
                    onToggleReactionTray={handleToggleReactionTray}
                    onExpandReactionTray={handleExpandReactionTray}
                    onCloseReactionTray={handleCloseReactionTray}
                    onReact={handleReact}
                    onJumpToMessage={handleJumpToMessage}
                    onOpenViewer={setViewer}
                  />
                );
              })}
            </ol>
          )}
        </div>

        {unreadCount > 0 ? (
          <button
            type="button"
            onClick={scrollToLatest}
            aria-label={`Jump to ${unreadCount} new ${unreadCount === 1 ? "message" : "messages"}`}
            className="absolute bottom-3 left-1/2 z-10 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-[#ff516a]/40 bg-[#201f22]/95 px-3 py-1.5 text-xs font-medium text-[#fff1f2] shadow-lg shadow-black/50 backdrop-blur-sm transition hover:bg-[#2a2a2c]"
          >
            <ArrowDownIcon className="h-3.5 w-3.5 text-[#ff516a]" />
            <span>{unreadCount === 1 ? "1 new message" : `${unreadCount} new messages`}</span>
          </button>
        ) : null}
      </div>

      {typingUsers && typingUsers.length > 0 ? (
        <div
          role="status"
          aria-live="polite"
          aria-label="Typing indicator"
          className="flex shrink-0 items-center gap-2 border-t border-white/[0.04] bg-[#161518] px-3.5 py-1.5 text-xs text-[#b8afb2]"
        >
          <span aria-hidden="true" className="inline-flex items-center gap-0.5">
            <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-[#ff516a] [animation-delay:0ms]" />
            <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-[#ff516a] [animation-delay:150ms]" />
            <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-[#ff516a] [animation-delay:300ms]" />
          </span>
          <span className="truncate">{formatTypingLabel(typingUsers)}</span>
        </div>
      ) : null}

      <ChatComposer
        selfId={selfId}
        connected={connected}
        replyingTo={replyingTo}
        error={error}
        focusSignal={focusComposerSignal}
        onError={setError}
        onClearReply={handleClearReply}
        onCancelReply={handleCancelReply}
        onRestoreReply={setReplyingTo}
        onTypingChange={onTypingChange}
        onSend={onSend}
        onUploadImage={onUploadImage}
      />

      {viewer ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Shared image"
          onClick={() => setViewer(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#0e0e10]/90 p-4 backdrop-blur-md"
        >
          <button
            type="button"
            aria-label="Close image"
            onClick={() => setViewer(null)}
            className="absolute right-4 top-4 rounded-lg border border-white/[0.15] bg-[#201f22] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-[#2a2a2c]"
          >
            Close
          </button>
          <img
            src={viewer.url}
            alt={viewer.alt}
            onClick={(event) => event.stopPropagation()}
            className="max-h-full max-w-full rounded-xl border border-white/[0.1]"
          />
        </div>
      ) : null}
    </section>
  );
});

interface ChatMessageRowProps {
  message: ChatMessage;
  selfId: string;
  connected: boolean;
  canReact: boolean;
  isPending: boolean;
  isHighlighted: boolean;
  isTrayOpen: boolean;
  isTrayExpanded: boolean;
  replyTargetExists: boolean;
  loadImageUrl?: (mediaId: string) => Promise<string>;
  reactionTrayRef: RefObject<HTMLDivElement | null>;
  setMessageNode: (messageId: string, node: HTMLLIElement | null) => void;
  setTriggerNode: (messageId: string, node: HTMLButtonElement | null) => void;
  onReply: (message: ChatMessage) => void;
  onToggleReactionTray: (messageId: string) => void;
  onExpandReactionTray: (messageId: string) => void;
  onCloseReactionTray: () => void;
  onReact: (messageId: string, emoji: string) => Promise<void>;
  onJumpToMessage: (messageId: string) => void;
  onOpenViewer: (image: ViewerImage) => void;
}

const ChatMessageRow = memo(function ChatMessageRow({
  message,
  selfId,
  connected,
  canReact,
  isPending,
  isHighlighted,
  isTrayOpen,
  isTrayExpanded,
  replyTargetExists,
  loadImageUrl,
  reactionTrayRef,
  setMessageNode,
  setTriggerNode,
  onReply,
  onToggleReactionTray,
  onExpandReactionTray,
  onCloseReactionTray,
  onReact,
  onJumpToMessage,
  onOpenViewer,
}: ChatMessageRowProps) {
  const isSelf = message.senderId === selfId;
  const formattedTime = useMemo(() => formatTimestamp(message.sentAt), [message.sentAt]);
  const emojiOnly = useMemo(
    () => (message.text ? isEmojiOnlyMessage(message.text) : false),
    [message.text],
  );
  const reactionGroups = useMemo(
    () => groupReactions(message.reactions, selfId),
    [message.reactions, selfId],
  );
  const selfReaction = useMemo(
    () => message.reactions?.find((reaction) => reaction.participantId === selfId)?.emoji,
    [message.reactions, selfId],
  );

  function handleBubbleDoubleClick(event: ReactMouseEvent<HTMLDivElement>) {
    if (!canReact || !connected || isPending) {
      return;
    }

    const target = event.target;

    if (target instanceof Element && target.closest("button, a, img")) {
      return;
    }

    void onReact(message.id, "❤️");
  }

  return (
    <li
      ref={(node) => setMessageNode(message.id, node)}
      data-sender={isSelf ? "self" : "other"}
      data-message-id={message.id}
      data-pending={isPending ? "true" : undefined}
      data-highlighted={isHighlighted ? "true" : undefined}
      className={`group flex min-w-0 flex-col transition-colors duration-300 ${
        isSelf ? "items-end" : "items-start"
      } ${
        isHighlighted
          ? "-mx-1.5 rounded-xl bg-[#ff516a]/12 px-1.5 py-1 ring-1 ring-[#ff516a]/40"
          : ""
      }`}
    >
      <div className="mb-1 flex max-w-[85%] min-w-0 items-baseline gap-2 px-1">
        <span
          className={`min-w-0 truncate text-xs font-medium ${
            isSelf ? "text-[#ffb2b7]" : "text-[#e5e1e4]"
          }`}
        >
          {message.senderName}
          {isSelf ? <span className="ml-1 font-normal text-[#8d8487]">(you)</span> : null}
        </span>
        <time
          dateTime={message.sentAt}
          title={message.sentAt}
          className="shrink-0 font-mono text-[10px] text-[#8d8487]"
        >
          {formattedTime}
        </time>
      </div>

      <div
        className={`flex w-full min-w-0 items-center gap-1.5 ${
          isSelf ? "flex-row-reverse" : "flex-row"
        }`}
      >
        <div
          onDoubleClick={handleBubbleDoubleClick}
          className={`max-w-[82%] min-w-0 rounded-2xl border px-3.5 py-2 shadow-sm transition-opacity ${
            isSelf
              ? "rounded-tr-sm border-[#ff516a]/30 bg-[#ff516a]/18 text-[#fff1f2]"
              : "rounded-tl-sm border-white/[0.07] bg-[#2a2a2c] text-[#e5e1e4]"
          } ${isPending ? "opacity-70" : ""}`}
        >
          {message.replyTo ? (
            <button
              type="button"
              disabled={!replyTargetExists}
              onClick={() => {
                if (message.replyTo) {
                  onJumpToMessage(message.replyTo.id);
                }
              }}
              aria-label={`Jump to replied message from ${message.replyTo.senderName}`}
              className={`mb-1.5 block w-full min-w-0 rounded-lg border-l-2 px-2.5 py-1.5 text-left transition ${
                isSelf
                  ? "border-[#ffb2b7] bg-black/20 hover:bg-black/30"
                  : "border-[#ff516a] bg-[#131315]/60 hover:bg-[#131315]/85"
              } ${replyTargetExists ? "cursor-pointer" : "cursor-default opacity-80"}`}
            >
              <span
                className={`block truncate text-[11px] font-medium ${
                  isSelf ? "text-[#ffd2d6]" : "text-[#ffb2b7]"
                }`}
              >
                {message.replyTo.senderName}
                {message.replyTo.senderId === selfId ? " (you)" : ""}
              </span>
              <span className="block truncate text-xs text-[#c7bfc2]">
                {formatReplySummary(message.replyTo.text, message.replyTo.hasMedia)}
              </span>
            </button>
          ) : null}
          {message.media ? (
            <MessageImage
              media={message.media}
              loadImageUrl={loadImageUrl}
              onOpen={onOpenViewer}
            />
          ) : null}
          {message.text ? (
            <p
              className={`${message.media ? "mt-1.5 " : ""}min-w-0 whitespace-pre-wrap break-words [overflow-wrap:anywhere] ${
                emojiOnly ? "text-3xl leading-9" : "text-sm leading-6"
              }`}
            >
              {message.text}
            </p>
          ) : null}
        </div>

        {!isPending ? (
          <div
            className={`flex shrink-0 items-center gap-0.5 transition-opacity duration-150 ${
              isTrayOpen
                ? "opacity-100"
                : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
            }`}
          >
            {canReact ? (
              <button
                ref={(node) => setTriggerNode(message.id, node)}
                type="button"
                onClick={() => onToggleReactionTray(message.id)}
                disabled={!connected}
                aria-label="React to message"
                aria-expanded={isTrayOpen}
                aria-haspopup="dialog"
                title="React"
                className={`inline-flex h-7 w-7 items-center justify-center rounded-full border border-white/[0.08] bg-[#201f22] text-[#b8afb2] transition hover:bg-[#2a2a2c] hover:text-[#e5e1e4] disabled:cursor-not-allowed disabled:opacity-40 ${
                  isTrayOpen ? "border-[#ff516a]/40 text-[#ffb2b7]" : ""
                }`}
              >
                <SmileIcon className="h-3.5 w-3.5" />
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => onReply(message)}
              disabled={!connected}
              aria-label="Reply to message"
              title="Reply"
              className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-white/[0.08] bg-[#201f22] text-[#b8afb2] transition hover:bg-[#2a2a2c] hover:text-[#e5e1e4] disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ReplyIcon className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : null}
      </div>

      {isTrayOpen ? (
        <div
          ref={reactionTrayRef}
          className={`mt-1.5 flex max-w-full flex-col gap-1.5 ${
            isSelf ? "items-end" : "items-start"
          }`}
        >
          <div
            role="dialog"
            aria-label="Quick reactions"
            className="inline-flex items-center gap-0.5 rounded-full border border-white/[0.1] bg-[#201f22] px-1.5 py-1 shadow-xl shadow-black/50"
          >
            {CHAT_QUICK_REACTIONS.map((emoji) => {
              const isSelected = selfReaction === emoji;

              return (
                <button
                  key={emoji}
                  type="button"
                  onClick={() => void onReact(message.id, emoji)}
                  aria-label={isSelected ? `Remove ${emoji} reaction` : `React with ${emoji}`}
                  aria-pressed={isSelected}
                  className={`flex h-7 w-7 items-center justify-center rounded-full text-base leading-none transition hover:scale-110 hover:bg-[#2a2a2c] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#ff516a]/50 ${
                    isSelected ? "bg-[#ff516a]/25 ring-1 ring-[#ff516a]/60" : ""
                  }`}
                >
                  <span aria-hidden="true">{emoji}</span>
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => onExpandReactionTray(message.id)}
              aria-label="More reactions"
              aria-expanded={isTrayExpanded}
              title="More reactions"
              className={`ml-0.5 flex h-7 w-7 items-center justify-center rounded-full border border-white/[0.08] bg-[#18181b] text-[#b8afb2] transition hover:bg-[#2a2a2c] hover:text-[#e5e1e4] ${
                isTrayExpanded ? "border-[#ff516a]/40 text-[#ffb2b7]" : ""
              }`}
            >
              <PlusIcon className="h-3.5 w-3.5" />
            </button>
          </div>

          {isTrayExpanded ? (
            <EmojiPicker
              onSelect={(char) => void onReact(message.id, char)}
              onClose={onCloseReactionTray}
              excludeRef={reactionTrayRef}
            />
          ) : null}
        </div>
      ) : null}

      {reactionGroups.length > 0 ? (
        <div
          role="group"
          aria-label="Message reactions"
          className={`mt-1 flex max-w-[85%] flex-wrap gap-1 ${
            isSelf ? "justify-end" : "justify-start"
          }`}
        >
          {reactionGroups.map((group) => (
            <button
              key={group.emoji}
              type="button"
              disabled={!connected || !canReact || isPending}
              onClick={() => void onReact(message.id, group.emoji)}
              aria-pressed={group.reactedBySelf}
              aria-label={
                group.reactedBySelf
                  ? `Remove ${group.emoji} reaction (${group.count})`
                  : `React with ${group.emoji} (${group.count})`
              }
              title={group.names.join(", ")}
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs transition ${
                group.reactedBySelf
                  ? "border-[#ff516a]/50 bg-[#ff516a]/20 text-[#fff1f2] hover:bg-[#ff516a]/30"
                  : "border-white/[0.1] bg-[#201f22] text-[#e5e1e4] hover:border-white/[0.2] hover:bg-[#2a2a2c]"
              } disabled:cursor-not-allowed disabled:opacity-60`}
            >
              <span aria-hidden="true" className="text-sm leading-none">
                {group.emoji}
              </span>
              {group.count > 1 ? (
                <span className="font-mono text-[10px] leading-none">{group.count}</span>
              ) : null}
            </button>
          ))}
        </div>
      ) : null}
    </li>
  );
});

interface ChatComposerProps {
  selfId: string;
  connected: boolean;
  replyingTo: ChatMessage | null;
  error: string | null;
  focusSignal: number;
  onError: (message: string | null) => void;
  onClearReply: () => void;
  onCancelReply: () => void;
  onRestoreReply: (message: ChatMessage) => void;
  onTypingChange?: (typing: boolean) => void;
  onSend: (text: string, mediaId?: string, replyToId?: string) => Promise<ChatSendAck>;
  onUploadImage?: (
    file: File,
    options: { onProgress: (fraction: number) => void; signal: AbortSignal },
  ) => Promise<ChatMedia>;
}

const ChatComposer = memo(function ChatComposer({
  selfId,
  connected,
  replyingTo,
  error,
  focusSignal,
  onError,
  onClearReply,
  onCancelReply,
  onRestoreReply,
  onTypingChange,
  onSend,
  onUploadImage,
}: ChatComposerProps) {
  const [draft, setDraft] = useState("");
  const [pendingImage, setPendingImage] = useState<PendingImage | null>(null);
  const [uploadedMedia, setUploadedMedia] = useState<ChatMedia | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [pendingCaret, setPendingCaret] = useState<number | null>(null);

  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const emojiButtonRef = useRef<HTMLButtonElement | null>(null);
  const emojiPickerRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);
  const uploadController = useRef<AbortController | null>(null);
  const previewUrl = useRef<string | null>(null);
  const draftRef = useRef(draft);
  const pendingImageRef = useRef(pendingImage);
  const replyingToRef = useRef(replyingTo);
  const isTypingRef = useRef(false);
  const lastTypingSentAtRef = useRef(0);
  const typingIdleTimerRef = useRef<number | null>(null);

  draftRef.current = draft;
  pendingImageRef.current = pendingImage;
  replyingToRef.current = replyingTo;

  const stopTyping = useCallback(
    (emit = true) => {
      if (typingIdleTimerRef.current !== null) {
        window.clearTimeout(typingIdleTimerRef.current);
        typingIdleTimerRef.current = null;
      }

      if (isTypingRef.current) {
        isTypingRef.current = false;
        lastTypingSentAtRef.current = 0;

        if (emit) {
          onTypingChange?.(false);
        }
      }
    },
    [onTypingChange],
  );

  const notifyTyping = useCallback(
    (nextDraft: string) => {
      if (!onTypingChange || !connected) {
        return;
      }

      if (nextDraft.trim().length === 0) {
        stopTyping(true);
        return;
      }

      const now = Date.now();

      if (!isTypingRef.current || now - lastTypingSentAtRef.current >= TYPING_HEARTBEAT_MS) {
        isTypingRef.current = true;
        lastTypingSentAtRef.current = now;
        onTypingChange(true);
      }

      if (typingIdleTimerRef.current !== null) {
        window.clearTimeout(typingIdleTimerRef.current);
      }

      typingIdleTimerRef.current = window.setTimeout(() => {
        typingIdleTimerRef.current = null;

        if (isTypingRef.current) {
          isTypingRef.current = false;
          lastTypingSentAtRef.current = 0;
          onTypingChange(false);
        }
      }, TYPING_IDLE_MS);
    },
    [connected, onTypingChange, stopTyping],
  );

  useEffect(() => {
    if (!connected) {
      stopTyping(false);
    }
  }, [connected, stopTyping]);

  useEffect(() => {
    if (focusSignal > 0) {
      inputRef.current?.focus({ preventScroll: true });
    }
  }, [focusSignal]);

  useEffect(() => {
    if (pendingCaret === null) {
      return;
    }

    const input = inputRef.current;

    if (input) {
      input.focus({ preventScroll: true });
      input.setSelectionRange(pendingCaret, pendingCaret);
    }

    setPendingCaret(null);
  }, [pendingCaret]);

  useEffect(() => {
    return () => {
      stopTyping(true);
      uploadController.current?.abort();
      uploadController.current = null;

      if (previewUrl.current) {
        URL.revokeObjectURL(previewUrl.current);
        previewUrl.current = null;
      }
    };
  }, [stopTyping]);

  function clearImage() {
    uploadController.current?.abort();
    uploadController.current = null;

    if (previewUrl.current) {
      URL.revokeObjectURL(previewUrl.current);
      previewUrl.current = null;
    }

    setPendingImage(null);
    setUploadedMedia(null);
    setUploading(false);
    setUploadProgress(0);
  }

  function startUpload(file: File) {
    if (!onUploadImage) {
      onError("Image sharing is not available right now.");
      return;
    }

    clearImage();

    const controller = new AbortController();
    uploadController.current = controller;
    const nextPreviewUrl = URL.createObjectURL(file);
    previewUrl.current = nextPreviewUrl;

    setPendingImage({ file, previewUrl: nextPreviewUrl });
    setUploadedMedia(null);
    setUploading(true);
    setUploadProgress(0);
    onError(null);

    void onUploadImage(file, {
      onProgress: (fraction) => {
        if (uploadController.current === controller) {
          setUploadProgress(Math.min(1, Math.max(0, fraction)));
        }
      },
      signal: controller.signal,
    })
      .then((media) => {
        if (uploadController.current !== controller) {
          return;
        }

        uploadController.current = null;
        setUploadedMedia(media);
        setUploading(false);
        setUploadProgress(1);
      })
      .catch((uploadError: unknown) => {
        if (uploadController.current !== controller) {
          return;
        }

        if ((uploadError as { name?: string }).name === "AbortError") {
          return;
        }

        setUploading(false);
        onError(mediaErrorMessage((uploadError as { code?: string }).code ?? "INTERNAL"));
      });
  }

  function acceptImageFile(file: File): boolean {
    if (!(CHAT_IMAGE_MIME_TYPES as readonly string[]).includes(file.type)) {
      onError("Choose a JPEG, PNG, WebP, or GIF image.");
      return false;
    }

    if (file.size > MAX_CHAT_IMAGE_BYTES) {
      onError(`Images must be ${MAX_IMAGE_MEGABYTES} MB or smaller.`);
      return false;
    }

    startUpload(file);
    return true;
  }

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";

    if (!file) {
      return;
    }

    acceptImageFile(file);
  }

  /**
   * Pasting a screenshot or a copied image attaches it instead of inserting a
   * filename. Plain text pastes are left alone.
   */
  function handlePaste(event: ReactClipboardEvent<HTMLTextAreaElement>) {
    if (!onUploadImage || attachDisabled) {
      return;
    }

    const data = event.clipboardData;

    if (!data) {
      return;
    }

    let file: File | null = null;

    for (const item of Array.from(data.items ?? [])) {
      if (item.kind !== "file") {
        continue;
      }

      const candidate = item.getAsFile();

      if (candidate && candidate.type.startsWith("image/")) {
        file = candidate;
        break;
      }
    }

    if (!file) {
      for (const candidate of Array.from(data.files ?? [])) {
        if (candidate.type.startsWith("image/")) {
          file = candidate;
          break;
        }
      }
    }

    if (!file) {
      return;
    }

    // Keep the image and drop the filename text the browser would insert.
    event.preventDefault();

    if (!acceptImageFile(file)) {
      return;
    }

    inputRef.current?.focus({ preventScroll: true });
  }

  function retryUpload() {
    if (pendingImage) {
      startUpload(pendingImage.file);
    }
  }

  const closeEmoji = useCallback(() => {
    const focusInPicker = emojiPickerRef.current?.contains(document.activeElement) === true;
    setEmojiOpen(false);

    if (focusInPicker) {
      inputRef.current?.focus({ preventScroll: true });
    }
  }, []);

  function toggleEmoji() {
    if (emojiOpen) {
      setEmojiOpen(false);
      inputRef.current?.focus({ preventScroll: true });
      return;
    }

    setEmojiOpen(true);
  }

  const handleEmojiSelect = useCallback((char: string) => {
    const input = inputRef.current;
    const currentDraft = draftRef.current;
    const start = input?.selectionStart ?? currentDraft.length;
    const end = input?.selectionEnd ?? start;
    const next = `${currentDraft.slice(0, start)}${char}${currentDraft.slice(end)}`;

    setDraft(next);
    onError(null);
    notifyTyping(next);
    setPendingCaret(start + char.length);
    input?.focus({ preventScroll: true });
  }, [notifyTyping, onError]);

  async function submitMessage() {
    if (!connected) {
      return;
    }

    if (uploading) {
      onError("Wait for the image to finish uploading.");
      return;
    }

    const rawDraft = draft;
    const text = rawDraft.trim();

    if (!text && !uploadedMedia) {
      onError("Enter a message or attach an image before sending.");
      return;
    }

    if (countChatGraphemes(text) > MAX_CHAT_MESSAGE_LENGTH) {
      onError(`Messages must be at most ${MAX_CHAT_MESSAGE_LENGTH} characters.`);
      return;
    }

    const activeReply = replyingTo;
    const activeMedia = uploadedMedia;
    const activeFile = pendingImage?.file ?? null;

    // Clear composer immediately so the user can keep typing without waiting on RTT.
    stopTyping(true);
    setDraft("");
    draftRef.current = "";
    onClearReply();
    onError(null);

    if (activeMedia) {
      clearImage();
    }

    const activeElement = document.activeElement;
    const focusInComposer =
      activeElement === document.body || formRef.current?.contains(activeElement) === true;

    if (focusInComposer && activeElement !== inputRef.current) {
      inputRef.current?.focus({ preventScroll: true });
    }

    const restoreOnFailure = () => {
      if (draftRef.current.length === 0 && rawDraft.length > 0) {
        setDraft(rawDraft);
      }

      if (activeReply && !replyingToRef.current) {
        onRestoreReply(activeReply);
      }

      if (activeMedia && activeFile && !pendingImageRef.current) {
        const nextPreviewUrl = URL.createObjectURL(activeFile);
        previewUrl.current = nextPreviewUrl;
        setPendingImage({ file: activeFile, previewUrl: nextPreviewUrl });
        setUploadedMedia(activeMedia);
        setUploadProgress(1);
      }
    };

    try {
      const ack = activeReply
        ? await onSend(text, activeMedia?.id, activeReply.id)
        : activeMedia
          ? await onSend(text, activeMedia.id)
          : await onSend(text);

      if (!ack.ok) {
        onError(chatErrorMessage(ack.code));
        restoreOnFailure();
      }
    } catch {
      onError(chatErrorMessage("INTERNAL"));
      restoreOnFailure();
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void submitMessage();
  }

  function handleKeyDown(event: ReactKeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Escape" && emojiOpen) {
      event.preventDefault();
      closeEmoji();
      return;
    }

    if (event.key === "Escape" && replyingTo) {
      event.preventDefault();
      onCancelReply();
      return;
    }

    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) {
      return;
    }

    event.preventDefault();
    void submitMessage();
  }

  const sendDisabled = !connected || uploading || (draft.trim().length === 0 && !uploadedMedia);
  const attachDisabled = !connected || uploading;
  const emojiDisabled = !connected;
  const graphemeCount = useMemo(() => countChatGraphemes(draft), [draft]);

  return (
    <form
      ref={formRef}
      className="min-w-0 shrink-0 space-y-2 rounded-b-xl border-t border-white/[0.06] bg-[#1c1b1d] p-3"
      onSubmit={handleSubmit}
    >
      {replyingTo ? (
        <div
          role="status"
          aria-label="Replying to message"
          className="flex min-w-0 items-center justify-between gap-2.5 rounded-lg border border-white/[0.08] border-l-2 border-l-[#ff516a] bg-[#0e0e10] px-3 py-2"
        >
          <div className="min-w-0 flex-1">
            <p className="truncate text-[11px] font-medium text-[#ffb2b7]">
              Replying to {replyingTo.senderId === selfId ? "yourself" : replyingTo.senderName}
            </p>
            <p className="truncate text-xs text-[#b8afb2]">
              {formatReplySummary(replyingTo.text, Boolean(replyingTo.media))}
            </p>
          </div>
          <button
            type="button"
            onClick={onCancelReply}
            aria-label="Cancel reply"
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-white/[0.08] bg-[#201f22] text-[#b8afb2] transition hover:bg-[#2a2a2c] hover:text-[#e5e1e4]"
          >
            <XIcon className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : null}

      {pendingImage ? (
        <div className="flex min-w-0 items-center gap-3 rounded-lg border border-white/[0.08] bg-[#0e0e10] p-2">
          <img
            src={pendingImage.previewUrl}
            alt="Selected image preview"
            className="h-12 w-12 shrink-0 rounded-md object-cover"
          />
          <div className="min-w-0 flex-1">
            <p className="truncate font-mono text-[11px] text-[#e5e1e4]">
              {pendingImage.file.name}
            </p>
            {uploading ? (
              <div className="mt-1 flex items-center gap-2">
                <progress
                  aria-label="Upload progress"
                  value={Math.round(uploadProgress * 100)}
                  max={100}
                  className="h-1 min-w-0 flex-1"
                />
                <span className="shrink-0 font-mono text-[11px] text-[#8d8487]">
                  {Math.round(uploadProgress * 100)}%
                </span>
              </div>
            ) : uploadedMedia ? (
              <p className="mt-1 font-mono text-[11px] text-[#4edea3]">Ready to send</p>
            ) : (
              <p className="mt-1 font-mono text-[11px] text-[#8d8487]">Upload failed</p>
            )}
          </div>
          {!uploading && !uploadedMedia ? (
            <button
              type="button"
              onClick={retryUpload}
              className="h-8 shrink-0 rounded-md border border-white/[0.08] bg-[#201f22] px-2.5 text-[11px] font-medium text-[#e5e1e4] transition hover:bg-[#2a2a2c]"
            >
              Retry
            </button>
          ) : null}
          <button
            type="button"
            onClick={clearImage}
            className="h-8 shrink-0 rounded-md border border-white/[0.08] bg-[#201f22] px-2.5 text-[11px] font-medium text-[#b8afb2] transition hover:bg-[#2a2a2c]"
          >
            Remove
          </button>
        </div>
      ) : null}

      <div className="rounded-xl border border-white/[0.08] bg-[#0e0e10] p-2.5 focus-within:border-[#ff516a]/60 focus-within:ring-2 focus-within:ring-[#ff516a]/20">
        <label htmlFor="chat-input" className="sr-only">
          Message
        </label>
        <textarea
          ref={inputRef}
          id="chat-input"
          value={draft}
          onChange={(event) => {
            const nextValue = event.target.value;
            setDraft(nextValue);
            onError(null);
            notifyTyping(nextValue);
          }}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          rows={2}
          placeholder={connected ? "Write a message…" : "Reconnect to send messages"}
          disabled={!connected}
          className="block w-full min-w-0 resize-none bg-transparent px-1 py-0.5 text-sm text-[#e5e1e4] placeholder:text-[#6c666d] focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
        />

        <div className="mt-2 flex min-w-0 items-center justify-between gap-2 border-t border-white/[0.06] pt-2">
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <div className="relative shrink-0">
              <button
                ref={emojiButtonRef}
                type="button"
                onClick={toggleEmoji}
                aria-label="Add emoji"
                aria-expanded={emojiOpen}
                aria-haspopup="dialog"
                disabled={emojiDisabled}
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/[0.08] bg-[#201f22] text-[#b8afb2] transition hover:bg-[#2a2a2c] hover:text-[#e5e1e4] disabled:cursor-not-allowed disabled:opacity-60"
              >
                <SmileIcon className="h-4 w-4" />
              </button>
              {emojiOpen ? (
                <div ref={emojiPickerRef} className="absolute bottom-full left-0 z-20 mb-2">
                  <EmojiPicker
                    onSelect={handleEmojiSelect}
                    onClose={closeEmoji}
                    excludeRef={emojiButtonRef}
                  />
                </div>
              ) : null}
            </div>
            {onUploadImage ? (
              <>
                <input
                  ref={fileInputRef}
                  id="chat-image-input"
                  type="file"
                  accept={ACCEPTED_IMAGE_TYPES}
                  aria-label="Image file"
                  className="sr-only"
                  onChange={handleFileChange}
                  disabled={attachDisabled}
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  aria-label="Attach image"
                  title={`Attach an image (max ${MAX_IMAGE_MEGABYTES} MB) or paste one with Ctrl+V`}
                  disabled={attachDisabled}
                  className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/[0.08] bg-[#201f22] text-[#b8afb2] transition hover:bg-[#2a2a2c] hover:text-[#e5e1e4] disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <ImageIcon className="h-4 w-4" />
                </button>
              </>
            ) : null}
            <span className="min-w-0 truncate pl-1 font-mono text-[10px] text-[#8d8487]">
              {graphemeCount}/{MAX_CHAT_MESSAGE_LENGTH} · Enter sends, Shift+Enter adds a line
            </span>
          </div>
          <button
            type="submit"
            disabled={sendDisabled}
            className="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-[#ff516a] px-3 text-xs font-semibold text-white transition hover:bg-[#ea6479] disabled:cursor-not-allowed disabled:opacity-60"
          >
            <SendIcon className="h-3.5 w-3.5" />
            <span>Send</span>
          </button>
        </div>
      </div>

      {error ? (
        <p role="alert" className="min-w-0 text-xs text-rose-300">
          {error}
        </p>
      ) : null}
    </form>
  );
});

interface MessageImageProps {
  media: ChatMedia;
  loadImageUrl?: (mediaId: string) => Promise<string>;
  onOpen: (image: ViewerImage) => void;
}

const MessageImage = memo(function MessageImage({
  media,
  loadImageUrl,
  onOpen,
}: MessageImageProps) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!loadImageUrl) {
      setFailed(true);
      return;
    }

    let active = true;
    setUrl(null);
    setFailed(false);

    void loadImageUrl(media.id)
      .then((nextUrl) => {
        if (active) {
          setUrl(nextUrl);
        }
      })
      .catch(() => {
        if (active) {
          setFailed(true);
        }
      });

    return () => {
      active = false;
    };
  }, [media.id, loadImageUrl]);

  if (failed) {
    return <p className="text-xs text-slate-500">Image unavailable.</p>;
  }

  if (!url) {
    return (
      <div
        aria-hidden="true"
        className="max-h-64 w-full animate-pulse rounded-lg border border-white/5 bg-slate-900/60"
        style={{ aspectRatio: `${media.width} / ${media.height}` }}
      />
    );
  }

  return (
    <button
      type="button"
      onClick={() => onOpen({ url, alt: "Shared image" })}
      aria-label="Open image"
      className="block max-w-full cursor-zoom-in rounded-lg focus:outline-none focus:ring-2 focus:ring-rose-400/40"
    >
      <img
        src={url}
        alt="Shared image"
        width={media.width}
        height={media.height}
        loading="lazy"
        decoding="async"
        className="max-h-64 w-auto max-w-full rounded-lg border border-white/5"
      />
    </button>
  );
});
