import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  isSingleEmoji,
  type ChatMessage,
  type ChatReactionAck,
  type ChatSendAck,
} from "@tempass/shared";

import { ChatPanel } from "../src/components/ChatPanel";
import { ALL_EMOJIS } from "../src/lib/emoji";

const MESSAGES: ChatMessage[] = [
  {
    id: "message-1",
    senderId: "participant-alex",
    senderName: "Alex",
    text: "That intro was amazing",
    sentAt: "2026-01-02T03:04:05.000Z",
  },
  {
    id: "message-2",
    senderId: "participant-sam",
    senderName: "Sam",
    text: "Right?! Wait for the ending",
    sentAt: "2026-01-02T03:05:00.000Z",
    reactions: [
      {
        emoji: "🔥",
        participantId: "participant-sam",
        participantName: "Sam",
      },
    ],
  },
];

const ACCEPTED_SEND: ChatSendAck = {
  ok: true,
  message: {
    id: "message-3",
    senderId: "participant-alex",
    senderName: "Alex",
    text: "No spoilers!",
    sentAt: "2026-01-02T03:06:00.000Z",
    replyTo: {
      id: "message-2",
      senderId: "participant-sam",
      senderName: "Sam",
      text: "Right?! Wait for the ending",
      hasMedia: false,
    },
  },
};

const ACCEPTED_REACTION: ChatReactionAck = {
  ok: true,
  messageId: "message-2",
  reactions: [
    {
      emoji: "❤️",
      participantId: "participant-alex",
      participantName: "Alex",
    },
  ],
};

afterEach(cleanup);

describe("ChatPanel replies and reactions", () => {
  it("validates every emoji in the picker catalog as a single reaction emoji", () => {
    for (const entry of ALL_EMOJIS) {
      expect(isSingleEmoji(entry.char)).toBe(true);
    }
  });

  it("lets a user reply to a specific message and clears the reply banner after sending", async () => {
    const onSend = vi.fn().mockResolvedValue(ACCEPTED_SEND);

    render(
      <ChatPanel
        messages={MESSAGES}
        selfId="participant-alex"
        connected
        onSend={onSend}
        onReact={vi.fn().mockResolvedValue(ACCEPTED_REACTION)}
      />,
    );

    const items = within(screen.getByRole("log")).getAllByRole("listitem");
    const samItem = items[1]!;

    fireEvent.click(within(samItem).getByRole("button", { name: "Reply to message" }));

    const replyBanner = screen.getByRole("status", { name: "Replying to message" });
    expect(replyBanner.textContent).toContain("Replying to Sam");
    expect(replyBanner.textContent).toContain("Right?! Wait for the ending");

    const input = screen.getByLabelText("Message") as HTMLTextAreaElement;
    expect(document.activeElement).toBe(input);

    fireEvent.change(input, { target: { value: "No spoilers!" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => {
      expect(onSend).toHaveBeenCalledWith("No spoilers!", undefined, "message-2");
    });
    await waitFor(() => {
      expect(screen.queryByRole("status", { name: "Replying to message" })).toBeNull();
    });
  });

  it("cancels an active reply via Cancel button or Escape", () => {
    render(
      <ChatPanel
        messages={MESSAGES}
        selfId="participant-alex"
        connected
        onSend={vi.fn()}
      />,
    );

    const items = within(screen.getByRole("log")).getAllByRole("listitem");
    fireEvent.click(within(items[0]!).getByRole("button", { name: "Reply to message" }));
    expect(screen.getByRole("status", { name: "Replying to message" }).textContent).toContain(
      "Replying to yourself",
    );

    fireEvent.click(screen.getByRole("button", { name: "Cancel reply" }));
    expect(screen.queryByRole("status", { name: "Replying to message" })).toBeNull();

    fireEvent.click(within(items[1]!).getByRole("button", { name: "Reply to message" }));
    expect(screen.getByRole("status", { name: "Replying to message" })).toBeTruthy();

    const input = screen.getByLabelText("Message");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("status", { name: "Replying to message" })).toBeNull();
  });

  it("renders quoted replies inside bubbles and jumps to + highlights the original message", () => {
    const replyMessages: ChatMessage[] = [
      ...MESSAGES,
      {
        id: "message-3",
        senderId: "participant-alex",
        senderName: "Alex",
        text: "Agreed!",
        sentAt: "2026-01-02T03:06:00.000Z",
        replyTo: {
          id: "message-2",
          senderId: "participant-sam",
          senderName: "Sam",
          text: "Right?! Wait for the ending",
          hasMedia: false,
        },
      },
    ];

    render(
      <ChatPanel
        messages={replyMessages}
        selfId="participant-alex"
        connected
        onSend={vi.fn()}
      />,
    );

    const items = within(screen.getByRole("log")).getAllByRole("listitem");
    const targetItem = items[1]!;
    const scrollIntoView = vi.fn();
    targetItem.scrollIntoView = scrollIntoView;

    const jumpButton = screen.getByRole("button", {
      name: "Jump to replied message from Sam",
    });
    expect(jumpButton.textContent).toContain("Sam");
    expect(jumpButton.textContent).toContain("Right?! Wait for the ending");

    fireEvent.click(jumpButton);

    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "center" });
    expect(targetItem.getAttribute("data-highlighted")).toBe("true");
  });

  it("opens the quick reaction bar, supports full emoji picker, and toggles reaction pills", async () => {
    const onReact = vi.fn().mockResolvedValue(ACCEPTED_REACTION);
    const messagesWithBothReacted: ChatMessage[] = [
      MESSAGES[0]!,
      {
        ...MESSAGES[1]!,
        reactions: [
          { emoji: "🔥", participantId: "participant-sam", participantName: "Sam" },
          { emoji: "🔥", participantId: "participant-alex", participantName: "Alex" },
        ],
      },
    ];

    render(
      <ChatPanel
        messages={messagesWithBothReacted}
        selfId="participant-alex"
        connected
        onSend={vi.fn()}
        onReact={onReact}
      />,
    );

    const items = within(screen.getByRole("log")).getAllByRole("listitem");
    const samItem = items[1]!;

    // Existing reaction pill shows count 2 and marks self as pressed
    const pill = within(samItem).getByRole("button", { name: "Remove 🔥 reaction (2)" });
    expect(pill.getAttribute("aria-pressed")).toBe("true");
    expect(pill.getAttribute("title")).toBe("Sam, You");
    expect(pill.textContent).toContain("🔥");
    expect(pill.textContent).toContain("2");

    fireEvent.click(pill);
    await waitFor(() => {
      expect(onReact).toHaveBeenCalledWith("message-2", "🔥");
    });

    // Open quick reaction bar and react with ❤️
    fireEvent.click(within(samItem).getByRole("button", { name: "React to message" }));
    const quickBar = within(samItem).getByRole("dialog", { name: "Quick reactions" });
    fireEvent.click(within(quickBar).getByRole("button", { name: "React with ❤️" }));

    await waitFor(() => {
      expect(onReact).toHaveBeenCalledWith("message-2", "❤️");
    });
    expect(screen.queryByRole("dialog", { name: "Quick reactions" })).toBeNull();

    // Open quick reaction bar -> expand full EmojiPicker -> search & react with 🍕
    fireEvent.click(within(samItem).getByRole("button", { name: "React to message" }));
    fireEvent.click(within(samItem).getByRole("button", { name: "More reactions" }));

    const picker = within(samItem).getByRole("dialog", { name: "Emoji picker" });
    const search = within(picker).getByLabelText("Search emoji");
    fireEvent.change(search, { target: { value: "pizza" } });
    fireEvent.keyDown(search, { key: "Enter" });

    await waitFor(() => {
      expect(onReact).toHaveBeenCalledWith("message-2", "🍕");
    });
    expect(screen.queryByRole("dialog", { name: "Emoji picker" })).toBeNull();
  });

  it("double-clicking a message bubble quick-reacts with heart without triggering on nested buttons", async () => {
    const onReact = vi.fn().mockResolvedValue(ACCEPTED_REACTION);
    const replyMessages: ChatMessage[] = [
      ...MESSAGES,
      {
        id: "message-3",
        senderId: "participant-sam",
        senderName: "Sam",
        text: "Double click me",
        sentAt: "2026-01-02T03:06:00.000Z",
        replyTo: {
          id: "message-1",
          senderId: "participant-alex",
          senderName: "Alex",
          text: "That intro was amazing",
          hasMedia: false,
        },
      },
    ];

    render(
      <ChatPanel
        messages={replyMessages}
        selfId="participant-alex"
        connected
        onSend={vi.fn()}
        onReact={onReact}
      />,
    );

    const quoteButton = screen.getByRole("button", {
      name: "Jump to replied message from Alex",
    });
    fireEvent.doubleClick(quoteButton);
    expect(onReact).not.toHaveBeenCalled();

    fireEvent.doubleClick(screen.getByText("Double click me"));
    await waitFor(() => {
      expect(onReact).toHaveBeenCalledWith("message-3", "❤️");
    });
  });

  it("keeps the composer responsive for back-to-back messages while a send is in flight", async () => {
    const pendingResolvers: Array<(ack: ChatSendAck) => void> = [];
    const onSend = vi.fn(
      () =>
        new Promise<ChatSendAck>((resolve) => {
          pendingResolvers.push(resolve);
        }),
    );

    render(
      <ChatPanel
        messages={MESSAGES}
        selfId="participant-alex"
        connected
        onSend={onSend}
        pendingMessageIds={new Set(["message-1"])}
      />,
    );

    const items = within(screen.getByRole("log")).getAllByRole("listitem");
    expect(items[0]?.getAttribute("data-pending")).toBe("true");
    expect(within(items[0]!).queryByRole("button", { name: "Reply to message" })).toBeNull();

    const input = screen.getByLabelText("Message") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "First rapid message" } });
    fireEvent.keyDown(input, { key: "Enter" });

    // Input clears immediately and stays enabled so the user can keep typing
    expect(input.value).toBe("");
    expect(input.disabled).toBe(false);

    fireEvent.change(input, { target: { value: "Second rapid message" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(onSend).toHaveBeenNthCalledWith(1, "First rapid message");
    expect(onSend).toHaveBeenNthCalledWith(2, "Second rapid message");

    for (const resolve of pendingResolvers) {
      resolve(ACCEPTED_SEND);
    }

    await waitFor(() => {
      expect(input.value).toBe("");
    });
  });

  it("renders typing indicators and emits throttled typing updates from the composer", () => {
    vi.useFakeTimers();

    try {
      const onTypingChange = vi.fn();

      const { rerender } = render(
        <ChatPanel
          messages={MESSAGES}
          selfId="participant-alex"
          connected
          onSend={vi.fn().mockResolvedValue(ACCEPTED_SEND)}
          typingUsers={[{ id: "participant-sam", name: "Sam" }]}
          onTypingChange={onTypingChange}
        />,
      );

      expect(screen.getByRole("status", { name: "Typing indicator" }).textContent).toContain(
        "Sam is typing…",
      );

      const input = screen.getByLabelText("Message") as HTMLTextAreaElement;
      fireEvent.change(input, { target: { value: "h" } });
      fireEvent.change(input, { target: { value: "he" } });
      fireEvent.change(input, { target: { value: "hey" } });

      // Throttled: only one typing: true emitted during rapid keystrokes
      expect(onTypingChange).toHaveBeenCalledTimes(1);
      expect(onTypingChange).toHaveBeenLastCalledWith(true);

      // Clearing draft stops typing immediately
      fireEvent.change(input, { target: { value: "" } });
      expect(onTypingChange).toHaveBeenLastCalledWith(false);

      // Typing again then going idle stops typing after timeout
      fireEvent.change(input, { target: { value: "still here" } });
      expect(onTypingChange).toHaveBeenLastCalledWith(true);

      vi.advanceTimersByTime(2_600);
      expect(onTypingChange).toHaveBeenLastCalledWith(false);

      // Multiple typers label
      rerender(
        <ChatPanel
          messages={MESSAGES}
          selfId="participant-alex"
          connected
          onSend={vi.fn().mockResolvedValue(ACCEPTED_SEND)}
          typingUsers={[
            { id: "participant-sam", name: "Sam" },
            { id: "participant-cara", name: "Cara" },
          ]}
          onTypingChange={onTypingChange}
        />,
      );

      expect(screen.getByRole("status", { name: "Typing indicator" }).textContent).toContain(
        "Sam and Cara are typing…",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows a jump-to-latest pill for unread messages when scrolled up and toggles notification sound", () => {
    const onToggleSound = vi.fn();
    const { rerender } = render(
      <ChatPanel
        messages={MESSAGES}
        selfId="participant-alex"
        connected
        onSend={vi.fn()}
        soundEnabled
        onToggleSound={onToggleSound}
      />,
    );

    const muteButton = screen.getByRole("button", { name: "Mute chat notifications" });
    expect(muteButton.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(muteButton);
    expect(onToggleSound).toHaveBeenCalledTimes(1);

    const log = screen.getByRole("log");
    Object.defineProperties(log, {
      scrollHeight: { configurable: true, value: 800 },
      clientHeight: { configurable: true, value: 200 },
    });

    log.scrollTop = 0;
    fireEvent.scroll(log);

    const firstIncoming: ChatMessage = {
      id: "message-3",
      senderId: "participant-sam",
      senderName: "Sam",
      text: "Are you seeing this?",
      sentAt: "2026-01-02T03:06:00.000Z",
    };
    const secondIncoming: ChatMessage = {
      id: "message-4",
      senderId: "participant-sam",
      senderName: "Sam",
      text: "Check the screen!",
      sentAt: "2026-01-02T03:06:05.000Z",
    };

    rerender(
      <ChatPanel
        messages={[...MESSAGES, firstIncoming]}
        selfId="participant-alex"
        connected
        onSend={vi.fn()}
        soundEnabled={false}
        onToggleSound={onToggleSound}
      />,
    );

    expect(screen.getByRole("button", { name: "Jump to 1 new message" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Unmute chat notifications" })).toBeTruthy();

    rerender(
      <ChatPanel
        messages={[...MESSAGES, firstIncoming, secondIncoming]}
        selfId="participant-alex"
        connected
        onSend={vi.fn()}
        soundEnabled={false}
        onToggleSound={onToggleSound}
      />,
    );

    const jumpPill = screen.getByRole("button", { name: "Jump to 2 new messages" });
    expect(jumpPill.textContent).toContain("2 new messages");

    fireEvent.click(jumpPill);

    expect(log.scrollTop).toBe(800);
    expect(screen.queryByRole("button", { name: /Jump to .* new message/ })).toBeNull();
  });
});
