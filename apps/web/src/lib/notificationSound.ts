const SOUND_PREFERENCE_KEY = "tempass:chat-sound";

let sharedAudioContext: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") {
    return null;
  }

  const AudioContextCtor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;

  if (!AudioContextCtor) {
    return null;
  }

  if (!sharedAudioContext) {
    sharedAudioContext = new AudioContextCtor();
  }

  return sharedAudioContext;
}

export function readChatSoundPreference(): boolean {
  try {
    const stored = window.localStorage.getItem(SOUND_PREFERENCE_KEY);
    return stored === null ? true : stored !== "off";
  } catch {
    return true;
  }
}

export function writeChatSoundPreference(enabled: boolean): void {
  try {
    window.localStorage.setItem(SOUND_PREFERENCE_KEY, enabled ? "on" : "off");
  } catch {
    /* ignore storage failures */
  }
}

/**
 * Plays a gentle two-note chime when a chat message arrives in the background.
 * Silently no-ops if Web Audio is unavailable or blocked by autoplay policy.
 */
export function playChatNotificationChime(): void {
  try {
    const context = getAudioContext();

    if (!context) {
      return;
    }

    if (context.state === "suspended") {
      void context.resume().catch(() => {});
    }

    const now = context.currentTime;
    const oscillator = context.createOscillator();
    const gain = context.createGain();

    oscillator.type = "sine";
    oscillator.frequency.setValueAtTime(660, now);
    oscillator.frequency.setValueAtTime(880, now + 0.07);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.05, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.18);

    oscillator.connect(gain);
    gain.connect(context.destination);

    oscillator.start(now);
    oscillator.stop(now + 0.19);
  } catch {
    /* ignore audio errors */
  }
}
