"use client";

import {
  Archive, AudioLines, Bell, BellOff, Check, CheckCheck, ChevronLeft, Copy, Download, EllipsisVertical,
  Eye, EyeOff, LogOut, Paperclip, Pencil, Phone, RefreshCw, Reply, RotateCw, Send, Settings, Share2, SmilePlus,
  SquareCheck, Trash2, UserRound, UserRoundMinus, UserRoundPlus, UsersRound, Volume2, VolumeX, X,
} from "lucide-react";
import { pendingTokenChange, clearTokenChange } from "@/lib/token-rotation-client";
import Image, { type StaticImageData } from "next/image";
import { type ClipboardEvent, CSSProperties, type DragEvent, FormEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import deleteDialogIllustration from "../../public/delete-dialog.png";
import deleteHistoryIllustration from "../../public/delete-history.png";
import deleteMessagesIllustration from "../../public/delete-messages.png";
import rateLimitSpeeding from "../../public/rate-limit-speeding.png";
import { formatPresence, useVoiceExperience, VoiceExperienceUi } from "@/components/voice-experience";
import { ReactionPicker } from "@/components/reaction-picker";
import { usePushActivity, usePushNotificationSync } from "@/components/use-push-coordination";
import { useAppUpdates } from "@/components/use-app-updates";
import { useMobileViewport } from "@/components/use-mobile-viewport";
import { useConversationScroll } from "@/components/use-conversation-scroll";
import { useNotificationBackSwipe } from "@/components/use-notification-back-swipe";
import { useLocalDay } from "@/components/use-local-day";
import { usePeerProfiles } from "@/components/use-peer-profiles";
import { MessageDatePinning } from "@/components/floating-message-date";
import { formatMessageDate, localDateKey } from "@/lib/message-dates";
import { useMessageSound } from "@/components/use-message-sound";
import { NotificationHelp } from "@/components/notification-help";
import { Emoji, EmojiProvider, EmojiStylePicker, EmojiText } from "@/components/emoji";
import { MessageText } from "@/components/message-text";
import { QuoteAction, QuoteIcon, ReplyPreview, selectedQuote, type SelectionQuote } from "@/components/message-quote";
import { plainMessage } from "@/lib/message-format";
import { MessageAttachments, AttachmentDrafts, useAttachmentDraft, type AttachmentRequest } from "@/components/attachments";
import { attachmentPreview, type AttachmentInfo, type AttachmentLimits } from "@/lib/attachment-types";
import { ComposerTools } from "@/components/composer-tools";
import { useComposerFormat } from "@/components/composer-format";
import { clipboardFiles } from "@/lib/clipboard-files";
import { JSON_BODY_LIMIT, LIMITS, MAX_SEARCH_QUERY_LENGTH } from "@/lib/constants";
import { cleanString, isUuid, limitCharacters } from "@/lib/validation";
import { publicAvatarUrl, animalAvatars, animalNames, animalProfileByName, randomAnimalName } from "@/lib/names";
import { reactionLabel } from "@/lib/reactions";
import type { MessageReply, MessageReaction, MessageStatus, PublicContact, PublicGroup, PublicGroupMessage, PublicMessage, PublicUser } from "@/lib/types";

import { registrationRequest, clearRegistrationRequest } from "@/lib/registration-client";
import { startChannelTelemetry } from "@/lib/channel-telemetry";
import {clearImageCache,enableImageCache} from "@/lib/image-cache";
import { YandexAccount } from "@/components/yandex-auth";
import { consumeOidcLink, OidcAccount } from "@/components/oidc-auth";
import { ApiChannelSelector } from "@/components/api-channel-selector";
import { API_CHANNELS, STATIC_CLIENT, CHANNEL_EVENT, CHANNEL_KEY, TOKEN_KEY, currentCredential, fetchChannel, selectedChannel, selectedMode, type ChannelId } from "@/lib/client-transport";
import { applyCloudChanges, cachePeerProfile, cachedPeerProfile, cacheProfile, cachedProfile, forgetCachedProfile, channelSnapshot, flushMutations, flushReadReceipts, hideCachedMessages, queueMutation, readCachedSnapshot, rememberReadMessages, resolveFailedSend, saveSnapshot, STORAGE_EVENT, type CachedSnapshot, type ReadReceipt } from "@/lib/client-storage";
import type { Mutation } from "@/lib/mutations/protocol";

function mutationBase(actorId: string) {
  const key = "tiny-messenger:v2:device";
  let deviceId = window.localStorage.getItem(key);
  if (!deviceId || !isUuid(deviceId)) { deviceId = crypto.randomUUID(); window.localStorage.setItem(key, deviceId); }
  return { protocolVersion: 1 as const, operationId: crypto.randomUUID(), actorId, deviceId, occurredAt: new Date().toISOString() };
}

const THEME_KEY = "tiny-messenger:v1:theme";
const PUSH_SUGGESTION_KEY = "tiny-messenger:v1:push-suggestion:";
const PUSH_SUGGESTION_DELAY = 30_000;
const PUSH_SUGGESTION_INTERVAL = 24 * 60 * 60 * 1000;

function postponePushSuggestion(userId: string, until = Date.now() + PUSH_SUGGESTION_INTERVAL) {
  try {
    window.localStorage.setItem(`${PUSH_SUGGESTION_KEY}${userId}`, String(until));
    return true;
  } catch {
    return false;
  }
}

function PushNotificationSuggestion({ userId, chatOpen, busy, onEnable }: {
  userId: string;
  chatOpen: boolean;
  busy: boolean;
  onEnable: () => Promise<void>;
}) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const mobile = window.matchMedia("(max-width: 800px)");
    const key = `${PUSH_SUGGESTION_KEY}${userId}`;
    let timer: number | undefined;
    const canShow = () => {
      if (document.visibilityState !== "visible" || (mobile.matches && chatOpen)) return false;
      if (!("Notification" in window) || Notification.permission === "denied") return false;
      try {
        const saved = window.localStorage.getItem(key);
        if (saved === null) return true;
        const until = Number(saved);
        return Number.isFinite(until) && until <= Date.now();
      } catch {
        return false;
      }
    };
    const schedule = () => {
      window.clearTimeout(timer);
      setVisible(false);
      if (!canShow()) return;
      timer = window.setTimeout(() => {
        if (canShow() && postponePushSuggestion(userId)) setVisible(true);
      }, PUSH_SUGGESTION_DELAY);
    };
    const onStorage = (event: StorageEvent) => { if (event.key === key || event.key === null) schedule(); };
    schedule();
    document.addEventListener("visibilitychange", schedule);
    mobile.addEventListener("change", schedule);
    window.addEventListener("storage", onStorage);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", schedule);
      mobile.removeEventListener("change", schedule);
      window.removeEventListener("storage", onStorage);
    };
  }, [chatOpen, userId]);

  if (!visible) return null;
  return <aside className="push-suggestion" aria-label="Уведомления о сообщениях">
    <button type="button" className="push-suggestion-enable" disabled={busy} onClick={() => { setVisible(false); void onEnable(); }}><Glyph name="bell" /> Включить уведомления</button>
    <button type="button" className="push-suggestion-later" aria-label="Не сейчас" data-tooltip="Напомнить завтра" data-tooltip-position="bottom" data-tooltip-align="right" onClick={() => { postponePushSuggestion(userId); setVisible(false); }}><Glyph name="close" /></button>
  </aside>;
}

type ThemePreference = "system" | "light" | "dark";

const THEME_OPTIONS: { value: ThemePreference; label: string }[] = [
  { value: "system", label: "Системная" },
  { value: "light", label: "Светлая" },
  { value: "dark", label: "Тёмная" },
];

function isThemePreference(value: unknown): value is ThemePreference {
  return value === "system" || value === "light" || value === "dark";
}

function useThemePreference() {
  const [preference, setPreference] = useState<ThemePreference>(() => {
    if (typeof window === "undefined") return "system";
    const saved = window.localStorage.getItem(THEME_KEY);
    return isThemePreference(saved) ? saved : "system";
  });

  useEffect(() => {
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const resolved = preference === "system" ? (query.matches ? "dark" : "light") : preference;
      document.documentElement.dataset.theme = resolved;
      document.querySelector('meta[name="theme-color"]')
        ?.setAttribute("content", resolved === "dark" ? "#101512" : "#f4efe6");
    };
    apply();
    if (preference !== "system") return;
    query.addEventListener("change", apply);
    return () => query.removeEventListener("change", apply);
  }, [preference]);

  const chooseTheme = useCallback((next: ThemePreference) => {
    setPreference(next);
    window.localStorage.setItem(THEME_KEY, next);
  }, []);

  return { preference, chooseTheme };
}
const AVATAR_PRESETS = [
  { name: "Без изображения", url: "" },
  ...animalAvatars,
];

const AVATAR_BACKGROUND_PRESETS = [
  { name: "По умолчанию", value: "" },
  { name: "Роза", value: "#F8DDE7" },
  { name: "Коралл", value: "#F6C8BC" },
  { name: "Абрикос", value: "#F9D7B5" },
  { name: "Персик", value: "#F8E1D4" },
  { name: "Солнце", value: "#FFF1B8" },
  { name: "Лайм", value: "#E9F2C7" },
  { name: "Шалфей", value: "#DCE9DF" },
  { name: "Мята", value: "#D8F0EA" },
  { name: "Бирюза", value: "#D5EEF1" },
  { name: "Небо", value: "#DCEBFA" },
  { name: "Лаванда", value: "#E9DDF8" },
  { name: "Сирень", value: "#E4D2F1" },
  { name: "Пудра", value: "#F2D6D9" },
  { name: "Песок", value: "#E8E1D9" },
  { name: "Дым", value: "#DDE2E4" },
] as const;

type ApiEnvelope<T> = { ok: true; data: T } | {
  ok: false;
  error: { code?: string; message: string };
};
type Peer = { id: string; name: string; nickname?: string; avatarUrl?: string; avatarBackground?: string; saved: boolean };
// A 1:1 conversation is addressed by the peer's user ID, a group by its own ID.
type ChatRef = { kind: "peer" | "group"; id: string };
type ChatEntry = { ref: ChatRef; name: string; avatarUrl?: string; avatarBackground?: string; peer?: Peer; group?: PublicGroup };
type ChatMessage = PublicMessage | PublicGroupMessage;
type EditingMessage = Pick<ChatMessage, "id" | "text" | "attachments" | "fromUserId">;
type AttachmentChanges = { attachmentReplacements: Record<string, string | null>; addedAttachmentIds: string[] };
type SendInput = { text: string; kind: "text" | "choice"; left: string; right: string; attachments: AttachmentInfo[]; clientRequestId: string; clientSentAt: string; reply?: MessageReply };
type ReadState = { chatId: string; lastDeliveredAt?: string; lastReadAt?: string };
type NotificationOpen = { messageId: string; accountId?: string; chat?: ChatRef; nonce: number; quote?: SelectionQuote };

function notificationTarget(url: URL, data?: { messageId?: unknown; userId?: unknown }): Omit<NotificationOpen, "nonce"> | null {
  const messageId = data?.messageId ?? url.searchParams.get("message");
  if (!isUuid(messageId)) return null;
  const accountId = data?.userId ?? url.searchParams.get("account");
  const [kind, id] = (url.searchParams.get("chat") ?? "").split(":");
  const legacyPeer = /^\/id\/([a-f0-9-]{36})\/?$/i.exec(url.pathname)?.[1];
  const chat: ChatRef | undefined = (kind === "peer" || kind === "group") && isUuid(id)
    ? { kind, id } : isUuid(legacyPeer) ? { kind: "peer", id: legacyPeer } : undefined;
  return { messageId, ...(isUuid(accountId) ? { accountId } : {}), ...(chat ? { chat } : {}) };
}


function isDirectMessage(message: ChatMessage): message is PublicMessage {
  return "toUserId" in message;
}

function outgoingBody(message: ChatMessage) {
  return {
    ...(isDirectMessage(message)
      ? { toUserId: message.toUserId, kind: message.kind, options: message.options }
      : { groupId: message.groupId }),
    text: message.text,
    attachmentIds: message.attachments?.map(file => file.id),
    clientRequestId: message.id,
    clientSentAt: message.sentAt,
    replyToId: message.replyToId,
    quote: message.reply?.quoteStart !== undefined ? { text: message.reply.text, start: message.reply.quoteStart } : undefined,
  };
}

function chatKey(ref: ChatRef) {
  return `${ref.kind}:${ref.id}`;
}

function sameChat(a: ChatRef | null, b: ChatRef | null) {
  return Boolean(a && b && a.kind === b.kind && a.id === b.id);
}

function pluralize(count: number, forms: [string, string, string]) {
  const mod10 = count % 10;
  const mod100 = count % 100;
  const form = mod10 === 1 && mod100 !== 11
    ? forms[0]
    : mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20) ? forms[1] : forms[2];
  return `${count} ${form}`;
}
type PushState = "checking" | "disabled" | "enabled" | "denied" | "unsupported" | "unconfigured" | "error";
type PushConfiguration = { configured: boolean; publicKey: string; subscriptionCount: number };

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

class ApiClientError extends Error {
  constructor(
    message: string,
    public status: number,
    public code = "request_failed",
    public retryAfterSeconds?: number,
  ) {
    super(message);
  }
}

function isInvalidToken(error: unknown) {
  return error instanceof ApiClientError && error.status === 401 && error.code === "invalid_token";
}

function signInAgainMessage(credential: string) {
  if (credential.trim().startsWith("tms_")) return "Для сайта нужен отдельный вход. Используйте привязанный аккаунт или секретный токен.";
  if (credential.startsWith("tmw_")) return "Сессия завершена. Войдите снова.";
  return "Сохранённый токен больше не подходит. Введите актуальный.";
}

function isMessageRateLimitError(error: unknown): error is ApiClientError {
  return error instanceof Error
    && "code" in error
    && error.code === "message_rate_limited";
}

async function fetchApi<T>(path: string, init: RequestInit = {}, token = "", channel: ChannelId = selectedChannel(), pinChannel = false) {
  const response = await fetchChannel(path, {
    signal: init.signal || AbortSignal.timeout(25_000),
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init.method && !["GET", "OPTIONS"].includes(init.method) ? { "X-TM-Request-Id": crypto.randomUUID() } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...init.headers,
    },
  }, !pinChannel && ["auto","default"].includes(selectedMode()) ? undefined : channel);
  let payload: ApiEnvelope<T>;
  try { payload = await response.json(); }
  catch { throw new ApiClientError("Сервер вернул неожиданный ответ", response.status, "invalid_response"); }
  if (!payload.ok) {
    const retryAfter = Number(response.headers.get("Retry-After"));
    throw new ApiClientError(
      payload.error.message,
      response.status,
      payload.error.code,
      Number.isFinite(retryAfter) && retryAfter > 0 ? Math.ceil(retryAfter) : undefined,
    );
  }
  return payload.data;
}

async function shareProfileLink(user: PublicUser) {
  const url = STATIC_CLIENT ? `${window.location.origin}/?contact=${encodeURIComponent(user.nickname ? "@"+user.nickname : user.id)}` : user.nickname
    ? `${window.location.origin}/@${user.nickname}`
    : `${window.location.origin}/id/${user.id}`;
  if (navigator.share) {
    try {
      await navigator.share({ url });
      return false;
    } catch (error) {
      if ((error as DOMException).name === "AbortError") return false;
    }
  }
  await navigator.clipboard.writeText(url);
  return true;
}

function applicationServerKey(value: string) {
  const padding = "=".repeat((4 - value.length % 4) % 4);
  const base64 = (value + padding).replace(/-/g, "+").replace(/_/g, "/");
  const bytes = window.atob(base64);
  return Uint8Array.from(bytes, (character) => character.charCodeAt(0));
}

function subscriptionUsesKey(subscription: PushSubscription, publicKey: string) {
  const currentKey = subscription.options.applicationServerKey;
  if (!currentKey) return false;
  const current = new Uint8Array(currentKey);
  const expected = applicationServerKey(publicKey);
  return current.length === expected.length
    && current.every((byte, index) => byte === expected[index]);
}

function isStandaloneApp() {
  return window.matchMedia("(display-mode: standalone)").matches
    || Boolean((navigator as Navigator & { standalone?: boolean }).standalone);
}

function InstallHelpDialog({ onClose }: { onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [isIos] = useState(() => typeof navigator !== "undefined" && (
    /iPad|iPhone|iPod/.test(navigator.userAgent)
    || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  ));

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  return <dialog
    ref={dialogRef}
    className="action-dialog install-help-dialog"
    aria-labelledby="install-help-title"
    onClose={onClose}
    onClick={(event) => { if (event.target === event.currentTarget) dialogRef.current?.close(); }}
  >
    <section className="modal-card action-dialog-card">
      <div className="modal-header">
        <h2 id="install-help-title">Установить Tiny Messenger</h2>
        <button type="button" className="modal-close" onClick={() => dialogRef.current?.close()} aria-label="Закрыть"><Glyph name="close" /></button>
      </div>
      <p>Открывайте чаты с иконки на главном экране, как отдельное приложение.</p>
      {isIos ? <ol className="install-steps">
        <li>Откройте этот сайт в Safari.</li>
        <li>В меню браузера нажмите «Поделиться».</li>
        <li>Выберите «На экран Домой» и нажмите «Добавить». Если есть переключатель «Открывать как веб-приложение», включите его.</li>
      </ol> : <>
        <ol className="install-steps">
          <li>Откройте меню браузера.</li>
          <li>Выберите «Установить приложение» или «Добавить на главный экран».</li>
          <li>Подтвердите установку Tiny Messenger.</li>
        </ol>
        <p>В Safari на Mac: «Файл» → «Добавить в Dock».</p>
      </>}
      <button type="button" className="primary-button wide" autoFocus onClick={() => dialogRef.current?.close()}>Понятно</button>
    </section>
  </dialog>;
}

const glyphs = {
  addContact: UserRoundPlus, audio: AudioLines, archive: Archive, back: ChevronLeft, bell: Bell, bellOff: BellOff,
  check: Check, close: X, copy: Copy, edit: Pencil, eye: Eye, eyeOff: EyeOff, install: Download,
  logout: LogOut, more: EllipsisVertical, phone: Phone, refresh: RefreshCw, reply: Reply, retry: RotateCw,
  select: SquareCheck, send: Send, settings: Settings, share: Share2, smile: SmilePlus,
  removeContact: UserRoundMinus, trash: Trash2, user: UserRound, users: UsersRound, volume: Volume2, volumeOff: VolumeX,
};

type GlyphName = keyof typeof glyphs;

function Glyph({ name }: { name: GlyphName }) {
  const Icon = glyphs[name];
  return <Icon className="glyph" aria-hidden="true" />;
}

function shortId(id: string) {
  return `${id.slice(0, 6)}…${id.slice(-4)}`;
}

function formatTime(value: string) {
  return new Intl.DateTimeFormat("ru", { hour: "2-digit", minute: "2-digit" }).format(new Date(value));
}

function MessageDateSeparator({ value, today }: { value: string; today: Date }) {
  const label = formatMessageDate(value, today);
  return <div className="message-date-separator" role="separator" aria-label={label}>
    <time dateTime={localDateKey(value)}>{label}</time>
  </div>;
}

function Avatar({ name, avatarUrl, avatarBackground, className }: { name: string; avatarUrl?: string; avatarBackground?: string; className: string }) {
  return (
    <span className={className} style={avatarBackground ? { backgroundColor: avatarBackground } : undefined} aria-hidden="true">
      <span>{name.slice(0, 1).toUpperCase()}</span>
      {avatarUrl ? (
        <Image
          key={avatarUrl}
          className="avatar-image"
          src={publicAvatarUrl(avatarUrl)}
          alt=""
          fill
          sizes="43px"
          unoptimized
          onError={(event) => { event.currentTarget.hidden = true; }}
        />
      ) : null}
    </span>
  );
}

const MAX_INLINE_REACTION_AVATARS = 3;
type ReactionAuthor = Pick<PublicUser, "name" | "nickname" | "avatarUrl" | "avatarBackground">;

function groupReactionAuthors(reactions: MessageReaction[]) {
  const grouped = new Map<string, string[]>();
  for (const { emoji, userId } of reactions) {
    const authors = grouped.get(emoji);
    if (authors) authors.push(userId);
    else grouped.set(emoji, [userId]);
  }
  return grouped;
}

function useReactionProfiles(userId: string, channel: ChannelId, missingIds: string, request?: AttachmentRequest) {
  const scope = `${userId}:${channel}`;
  const [profiles, setProfiles] = useState<{ scope: string; users: Map<string, PublicUser> }>();
  useEffect(() => {
    if (!userId || !missingIds) return;
    const controller = new AbortController();
    const remember = (profile: PublicUser) => {
      if (controller.signal.aborted) return;
      setProfiles((current) => {
        const users = current?.scope === scope ? current.users : undefined;
        return { scope, users: new Map(users).set(profile.id, profile) };
      });
    };
    async function load() {
      for (const id of missingIds.split(",")) {
        if (controller.signal.aborted) return;
        const cached = await cachedPeerProfile(userId, channel, id).catch(() => undefined);
        if (cached) remember(cached.user);
        if (!request || controller.signal.aborted || (cached && Date.now() - cached.checkedAt < 60_000)) continue;
        const result = await request<{ user: PublicUser }>(`/api/users/${id}`, { signal: controller.signal }).catch(() => undefined);
        if (!result || controller.signal.aborted) continue;
        remember(result.user);
        await cachePeerProfile(userId, channel, result.user, Date.now()).catch(() => {});
      }
    }
    void load();
    return () => controller.abort();
  }, [channel, missingIds, request, scope, userId]);

  return profiles?.scope === scope ? profiles.users : undefined;
}

function MessageSendStatus({ state, queuedAt, onRetry }: { state: "queued" | "failed"; queuedAt: number; onRetry: () => void }) {
  const [visibleAttempt, setVisibleAttempt] = useState<number>();
  useEffect(() => {
    if (state !== "queued") return;
    const timer = window.setTimeout(() => setVisibleAttempt(queuedAt), Math.max(0, queuedAt + 2000 - Date.now()));
    return () => window.clearTimeout(timer);
  }, [state, queuedAt]);
  if (state === "failed") return <button type="button" className="message-send-error" onClick={onRetry}
    aria-label="Не отправлено. Повторить отправку" data-tooltip="Повторить отправку"><RotateCw size={14} aria-hidden="true" /></button>;
  return <span className="message-send-wait">
    {visibleAttempt === queuedAt && <span className="message-send-spinner" role="status" aria-label="Отправляется" />}
  </span>;
}

function StatusTicks({ status }: { status: MessageStatus }) {
  const double = status !== "sent";
  const active = status === "read" || status === "answered";
  const label = {
    sent: "Отправлено",
    delivered: "Доставлено",
    read: "Прочитано",
    answered: "Получен ответ",
  }[status];

  return (
    <span className={`ticks ${double ? "ticks-double" : ""} ${active ? "ticks-active" : ""}`} data-tooltip={label} aria-label={label}>
      {double ? <CheckCheck aria-hidden="true" /> : <Check aria-hidden="true" />}
    </span>
  );
}

function QuestionOptions({
  message,
  outgoing,
  selectionMode,
  onAnswer,
}: {
  message: PublicMessage;
  outgoing: boolean;
  selectionMode: boolean;
  onAnswer: (messageId: string, optionId: string) => void;
}) {
  if (message.kind !== "choice" || !message.options) return null;
  const canAnswer = !outgoing && !message.answer && !selectionMode;

  return (
    <div className={`question-options ${canAnswer ? "interactive" : "readonly"}`}>
      {message.options.map((option) => {
        const selected = message.answer?.id === option.id;
        return canAnswer ? (
          <button key={option.id} type="button" onClick={() => onAnswer(message.id, option.id)}>
            <span><EmojiText text={option.label} /></span>
          </button>
        ) : (
          <span key={option.id} className={`question-option ${selected ? "selected" : ""}`}>
            <span><EmojiText text={option.label} /></span>
          </span>
        );
      })}
    </div>
  );
}

function AnswerBubble({
  message,
  currentUserId,
  currentUserName,
  peerName,
  selectionMode,
  selected,
  onToggle,
}: {
  message: PublicMessage;
  currentUserId: string;
  currentUserName: string;
  peerName: string;
  selectionMode: boolean;
  selected: boolean;
  onToggle: () => void;
}) {
  if (!message.answer) return null;
  const outgoing = message.toUserId === currentUserId;
  const answererName = outgoing ? currentUserName : peerName;

  return (
    <article
      data-message-date={message.answer.answeredAt}
      className={`message-row answer-message ${outgoing ? "outgoing" : "incoming"} ${selectionMode ? "message-selectable" : ""} ${selected ? "message-selected" : ""}`}
      aria-label={`Ответ: ${message.answer.label}`}
      role={selectionMode ? "button" : undefined}
      tabIndex={selectionMode ? 0 : undefined}
      onClick={selectionMode ? onToggle : undefined}
      onKeyDown={selectionMode ? (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onToggle();
        }
      } : undefined}
    >
      <div className="message-bubble">
        {selectionMode ? <span className="message-selection-mark">{selected && <Glyph name="check" />}</span> : null}
        <span className="answer-sender">{answererName}</span>
        <div className="reply-preview">
          <strong>{outgoing ? peerName : message.senderName}</strong>
          <p><MessageText text={message.text} disabled /></p>
        </div>
        <p className="answer-text"><EmojiText text={message.answer.label} /></p>
        <footer><time>{formatTime(message.answer.answeredAt)}</time></footer>
      </div>
    </article>
  );
}

type DialogAction = {
  label: string;
  kind?: "danger" | "danger-outline" | "secondary";
  icon?: GlyphName;
  onClick: () => void;
};

function ActionDialog({
  title,
  description,
  actions,
  busy,
  illustration,
  illustrationAlt,
  onClose,
}: {
  title: string;
  description: string;
  actions: DialogAction[];
  busy: boolean;
  illustration: StaticImageData;
  illustrationAlt: string;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  const closeDialog = () => dialogRef.current?.close();

  return (
    <dialog
      ref={dialogRef}
      className="action-dialog"
      aria-labelledby="action-dialog-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) closeDialog();
      }}
      onClose={onClose}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) closeDialog();
      }}
    >
      <section className="modal-card action-dialog-card">
        <div className="modal-header">
          <h2 id="action-dialog-title">{title}</h2>
          <button type="button" className="modal-close" onClick={closeDialog} disabled={busy} aria-label="Закрыть" data-tooltip="Закрыть" data-tooltip-position="bottom"><Glyph name="close" /></button>
        </div>
        <Image className="action-dialog-illustration" src={illustration} alt={illustrationAlt} sizes="280px" />
        <p>{description}</p>
        <div className="action-dialog-buttons">
          {actions.map((action) => (
            <button
              key={action.label}
              type="button"
              className={action.kind === "secondary"
                ? "secondary-button"
                : action.kind === "danger-outline"
                  ? "danger-outline-button"
                  : "danger-button"}
              disabled={busy}
              onClick={action.onClick}
            >
              <Glyph name={action.icon ?? "trash"} />
              {action.label}
            </button>
          ))}
          <button type="button" className="cancel-button" disabled={busy} onClick={closeDialog} autoFocus>Отмена</button>
        </div>
      </section>
    </dialog>
  );
}

const RATE_LIMIT_ACKNOWLEDGE_DELAY_SECONDS = 5;

function RateLimitDialog({ onClose }: { onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [secondsLeft, setSecondsLeft] = useState(RATE_LIMIT_ACKNOWLEDGE_DELAY_SECONDS);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (!dialog.open) dialog.showModal();
    dialog.focus();
  }, []);

  useEffect(() => {
    if (secondsLeft <= 0) return;

    const countdown = window.setTimeout(() => {
      setSecondsLeft((currentSeconds) => Math.max(0, currentSeconds - 1));
    }, 1000);

    return () => window.clearTimeout(countdown);
  }, [secondsLeft]);

  const closeDialog = () => dialogRef.current?.close();

  return (
    <dialog
      ref={dialogRef}
      className="rate-limit-dialog"
      aria-labelledby="rate-limit-title"
      tabIndex={-1}
      onCancel={(event) => {
        event.preventDefault();
        closeDialog();
      }}
      onClose={onClose}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) closeDialog();
      }}
    >
      <section className="modal-card rate-limit-card">
        <div className="modal-header">
          <h2 id="rate-limit-title">Превышен лимит запросов</h2>
          <button type="button" className="modal-close" onClick={closeDialog} aria-label="Закрыть" data-tooltip="Закрыть" data-tooltip-position="bottom"><Glyph name="close" /></button>
        </div>
        <Image
          className="rate-limit-illustration"
          src={rateLimitSpeeding}
          alt="Ленивца на красном карте останавливает зайчиха-полицейская"
          width={724}
          height={543}
          sizes="(max-width: 520px) calc(100vw - 68px), 396px"
        />
        <p className="rate-limit-lead">Вы отправляете сообщения слишком быстро. Притормозите - ленивец уже получил предупреждение.</p>
        <button
          type="button"
          className="primary-button wide"
          disabled={secondsLeft > 0}
          onClick={closeDialog}
        >
          {secondsLeft > 0 ? `Понятно · ${secondsLeft} с` : "Понятно"}
        </button>
      </section>
    </dialog>
  );
}

export function MessengerApp({ sharedIdentifier = "", sharedLabel = "", onUnread, onIncomingMessage, embeddedSession, onSessionEnd, viewVisible = true }: {
  sharedIdentifier?: string;
  sharedLabel?: string;
  onUnread?: (count: number) => void;
  onIncomingMessage?: () => void;
  embeddedSession?: { token: string; user: PublicUser };
  onSessionEnd?: () => void;
  viewVisible?: boolean;
}) {
  const embedded = !!embeddedSession;
  const [channel, setChannel] = useState<ChannelId>("default");
  const [installationId, setInstallationId] = useState("vps-1");
  useEffect(() => {
    const update = () => { syncSequence.current++; setChannel(selectedChannel()); };
    const storage = (event: StorageEvent) => { if (event.key === CHANNEL_KEY) update(); };
    update(); window.addEventListener(CHANNEL_EVENT, update); window.addEventListener("storage", storage);
    return () => { window.removeEventListener(CHANNEL_EVENT, update); window.removeEventListener("storage", storage); };
  }, []);
  const [token, setToken] = useState(embeddedSession?.token ?? "");
  const [user, setUser] = useState<PublicUser | null>(embeddedSession?.user ?? null);
  const [phase, setPhase] = useState<"loading" | "restore-error" | "welcome" | "cached" | "ready">(embedded ? "ready" : "loading");
  const [signInAgain, setSignInAgain] = useState("");
  useEffect(()=>{if(phase!=="ready"||!user||!token)return;try{return startChannelTelemetry(user.id,token);}catch{}},[phase,user?.id,token]);
  const viewportRef = useMobileViewport(phase === "ready" || phase === "cached");
  const [contacts, setContacts] = useState<PublicContact[]>([]);
  const [messages, setMessages] = useState<PublicMessage[]>([]);
  const [hiddenPeerIds, setHiddenPeerIds] = useState<string[]>([]);
  const [groups, setGroups] = useState<PublicGroup[]>([]);
  const [groupMessages, setGroupMessages] = useState<PublicGroupMessage[]>([]);
  const [readStates, setReadStates] = useState<ReadState[]>([]);
  const [localReads, setLocalReads] = useState<{ userId: string; ids: Set<string> }>();
  const noteLocalReads = useCallback((userId: string, ids?: string[]) => {
    if (!ids?.length) return;
    setLocalReads(current => {
      if (current?.userId === userId && ids.every(id => current.ids.has(id))) return current;
      return { userId, ids: new Set([...(current?.userId === userId ? current.ids : []), ...ids]) };
    });
  }, []);
  const [selectedChat, setSelectedChat] = useState<ChatRef | null>(null);
  const closeConversation = useCallback(() => setSelectedChat(null), []);
  const messageStreamRef = useRef<HTMLDivElement>(null);
  const [pendingNotification, setPendingNotification] = useState<NotificationOpen | null>(null);
  const [focusedNotification, setFocusedNotification] = useState<{ chat: string; id: string; nonce: number; quote?: SelectionQuote } | null>(null);
  const notificationFocusRef = useRef<NotificationOpen | null>(null);
  const notificationNonce = useRef(0);
  const syncSequence = useRef(0);
  const groupCreateAttempt = useRef<{ fingerprint: string; id: string } | null>(null);
  const restoreAttemptRef = useRef(0);
  const activeTokenRef = useRef(token);
  activeTokenRef.current = token;
  const notificationOpeningRef = useRef(false);
  notificationOpeningRef.current = Boolean(pendingNotification);

  const [pendingSentMessage, setPendingSentMessage] = useState<{ chat: string; id: string } | null>(null);
  const [documentVisible, setDocumentVisible] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  useEffect(() => {
    if (!embedded && user?.id && consumeOidcLink()) setShowSettings(true);
  }, [embedded, user?.id]);
  useEffect(()=>{if(user?.id)enableImageCache(user.id);},[user?.id]);
  const { preference: themePreference, chooseTheme } = useThemePreference();
  const { enabled: messageSoundEnabled, choose: chooseMessageSound, observe: observeMessageSound, preview: previewMessageSound } = useMessageSound(user?.id, onIncomingMessage);
  const [contactForm, setContactForm] = useState<Peer | "search" | null>(null);
  const [showGroupForm, setShowGroupForm] = useState(false);
  const [membersGroupId, setMembersGroupId] = useState<string | null>(null);
  const [leaveGroupId, setLeaveGroupId] = useState<string | null>(null);
  const [notices, setNotices] = useState<Notice[]>([]);
  const lastNoticeId = useRef(0);
  // Kept as setNotice(text) so the 15 call sites stay untouched; "" clears all.
  const setNotice = useCallback((text: string) => {
    if (!text) { setNotices([]); return; }
    lastNoticeId.current += 1;
    const id = lastNoticeId.current;
    setNotices((current) => [...current, { id, text }].slice(-3));
  }, []);
  const dismissNotice = useCallback((id: number) => {
    setNotices((current) => current.filter((item) => item.id !== id));
  }, []);
  const [busy, setBusy] = useState(false);
  const [sharedContactHandled, setSharedContactHandled] = useState(false);
  const [showRateLimit, setShowRateLimit] = useState(false);
  const [sendCooldownSeconds, setSendCooldownSeconds] = useState(0);
  const [selectedMessageIds, setSelectedMessageIds] = useState<string[] | null>(null);
  // Capture the edit target when the editor opens so sync cannot reinitialize the draft.
  const [editingMessage, setEditingMessage] = useState<EditingMessage | null>(null);
  const editingMessageId = editingMessage?.id;
  const [replyTarget, setReplyTarget] = useState<{ chat: string; id: string; quote?: SelectionQuote } | null>(null);
  useEffect(() => {
    if (!selectedChat || replyTarget?.chat !== chatKey(selectedChat) || editingMessageId) setReplyTarget(null);
  }, [selectedChat, editingMessageId, replyTarget?.chat]);
  const [messageMenu, setMessageMenu] = useState<{ id: string; style: CSSProperties; above: boolean; quote?: SelectionQuote } | null>(null);
  const [reactingMessageIds, setReactingMessageIds] = useState<string[]>([]);
  const reactionRequestsRef = useRef(new Set<string>());
  const messageMenuRef = useRef<HTMLDivElement>(null);
  const messageMenuTriggerRef = useRef<HTMLElement | null>(null);
  const messageMenuId = messageMenu?.id;
  const longPressRef = useRef<{ timer: number; x: number; y: number } | null>(null);
  const [messageDeleteIds, setMessageDeleteIds] = useState<string[] | null>(null);
  const [dialogDeleteStage, setDialogDeleteStage] = useState<"choice" | "history" | null>(null);
  const [showConversationActions, setShowConversationActions] = useState(false);
  const [sidebarActionsChat, setSidebarActionsChat] = useState<ChatRef | null>(null);
  const [pushState, setPushState] = useState<PushState>("checking");
  const [pushTestFeedback, setPushTestFeedback] = useState("");
  const [pushPublicKey, setPushPublicKey] = useState("");
  const [pushBusy, setPushBusy] = useState(false);
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [appInstalled, setAppInstalled] = useState(false);
  const [showInstallHelp, setShowInstallHelp] = useState(false);
  const conversationActionsRef = useRef<HTMLDivElement>(null);
  const sidebarActionsRef = useRef<HTMLDivElement>(null);
  const initialPeerSelectionHandledRef = useRef(false);
  const conversationHistoryRef = useRef(false);

  useEffect(() => {
    const changed = () => setDocumentVisible(document.visibilityState === "visible");
    changed();
    document.addEventListener("visibilitychange", changed);
    return () => document.removeEventListener("visibilitychange", changed);
  }, []);

  const rejectSession = useCallback((credential: string) => {
    if (embeddedSession) {
      if (credential === embeddedSession.token) onSessionEnd?.();
      return;
    }
    if (!credential || window.localStorage.getItem(TOKEN_KEY) !== credential) return;
    restoreAttemptRef.current++; syncSequence.current++;
    window.localStorage.removeItem(TOKEN_KEY); activeTokenRef.current = "";
    void forgetCachedProfile(credential).catch(() => {});
    setContactForm(null);
    setToken(""); setUser(null); setContacts([]); setMessages([]); setGroups([]);
    setGroupMessages([]); setHiddenPeerIds([]); setReadStates([]); setSelectedChat(null);
    setShowSettings(false); setNotice(""); setSignInAgain(signInAgainMessage(credential));
    setPhase("welcome");
  }, [embeddedSession, onSessionEnd, setNotice]);

  const request = useCallback(async <T,>(path: string, init: RequestInit = {}, explicitToken?: string) => {
    if (phase === "cached" && !explicitToken) throw new Error("Подключаемся к серверу. Попробуйте ещё раз через несколько секунд.");
    const currentToken = explicitToken ?? token;
    try {
      return await fetchApi<T>(path, init, currentToken, channel);
    } catch (error) {
      if ((path === "/api/sync" || path === "/api/changes") && isInvalidToken(error)
          && currentToken === activeTokenRef.current && channel === selectedChannel()) {
        rejectSession(currentToken);
      }
      if (isMessageRateLimitError(error)) {
        setNotice("");
        setSendCooldownSeconds(Math.max(
          RATE_LIMIT_ACKNOWLEDGE_DELAY_SECONDS,
          error.retryAfterSeconds ?? 0,
        ));
        setShowRateLimit(true);
      }
      throw error;
    }
  }, [token, channel, phase, rejectSession]);

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;

    let disposed = false;
    let lastWorkerCheck = 0;
    let workerRegistration: ServiceWorkerRegistration | undefined;
    const checkWorkerUpdate = () => {
      if (document.visibilityState !== "visible" || !workerRegistration || Date.now() - lastWorkerCheck < 60_000) return;
      lastWorkerCheck = Date.now();
      void workerRegistration.update().catch(() => {});
    };

    if (process.env.NODE_ENV === "production") {
      void navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" }).then((registration) => {
        if (disposed) return;
        workerRegistration = registration;
        checkWorkerUpdate();
      }).catch((error) => {
        console.error("Failed to register service worker", error);
      });
      document.addEventListener("visibilitychange", checkWorkerUpdate);
      window.addEventListener("pageshow", checkWorkerUpdate);
    } else {
      // The worker caches /_next/static/ first-hit-wins, and Turbopack keeps dev
      // chunk URLs stable across edits, so in development it pins the first
      // bundle it ever saw and every later change silently stops arriving.
      void tearDownServiceWorker().then((removed) => { if (removed) window.location.reload(); });
    }

    setAppInstalled(isStandaloneApp());
    const captureInstallPrompt = (event: Event) => {
      event.preventDefault();
      setInstallPrompt(event as BeforeInstallPromptEvent);
    };
    const markInstalled = () => {
      setAppInstalled(true);
      setInstallPrompt(null);
      setShowInstallHelp(false);
    };
    window.addEventListener("beforeinstallprompt", captureInstallPrompt);
    window.addEventListener("appinstalled", markInstalled);
    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", checkWorkerUpdate);
      window.removeEventListener("pageshow", checkWorkerUpdate);
      window.removeEventListener("beforeinstallprompt", captureInstallPrompt);
      window.removeEventListener("appinstalled", markInstalled);
    };
  }, []);

  useEffect(() => {
    if (sendCooldownSeconds <= 0) return;

    const countdown = window.setTimeout(() => {
      setSendCooldownSeconds((currentSeconds) => Math.max(0, currentSeconds - 1));
    }, 1000);

    return () => window.clearTimeout(countdown);
  }, [sendCooldownSeconds]);

  useEffect(() => {
    if (embedded) return;
    let savedToken = window.localStorage.getItem(TOKEN_KEY);
    const attempt = ++restoreAttemptRef.current;
    if (!savedToken) { setPhase("welcome"); return; }
    if (savedToken.trim().startsWith("tms_")) {
      // Migrate before reading even an offline profile or replaying a pending write.
      rejectSession(savedToken);
      return;
    }
    let cancelled = false, verified = false, cachedUserId: string | undefined;
    const current = () => !cancelled && restoreAttemptRef.current === attempt
      && window.localStorage.getItem(TOKEN_KEY) === savedToken;
    const local = (async () => {
      const restored = await cachedProfile(savedToken!);
      if (!restored || !current() || verified) return false;
      const snapshot = await readCachedSnapshot(restored.id, channel).catch(() => undefined);
      if (!current() || verified) return false;
      cachedUserId = restored.id;
      activeTokenRef.current = savedToken!;
      setToken(savedToken!); setUser(restored);
      setContacts(snapshot?.contacts || []); setMessages(snapshot?.messages || []);
      setGroups(snapshot?.groups || []); setGroupMessages(snapshot?.groupMessages || []);
      setHiddenPeerIds(snapshot?.hiddenPeerIds || []); setReadStates(snapshot?.readStates || []);
      noteLocalReads(restored.id, snapshot?.localReadIds);
      if (snapshot?.installationId) setInstallationId(snapshot.installationId);
      setPhase("cached");
      return true;
    })().catch(() => false);
    void (async () => {
      try {
        const pending = await pendingTokenChange(savedToken!);
        if (!current()) return;
        if (pending) {
          try {
            const result = await fetchApi<{token:string}>("/api/me/token", {method:"POST", body:JSON.stringify(pending)}, savedToken!);
            if (!current()) return;
            savedToken = result.token;
            window.localStorage.setItem(TOKEN_KEY, result.token); clearTokenChange();
          } catch (error) {
            if (!current()) return;
            if (error instanceof ApiClientError && error.status === 409) clearTokenChange();
            else throw error;
          }
        }
        const {user:restored} = await fetchApi<{user:PublicUser}>("/api/auth/session", {method:"POST",body:JSON.stringify({token:savedToken})}, savedToken!);
        if (!current()) return;
        verified = true;
        if (cachedUserId && cachedUserId !== restored.id) {
          setContactForm(null);
          syncSequence.current++; setContacts([]); setMessages([]); setGroups([]);
          setGroupMessages([]); setHiddenPeerIds([]); setReadStates([]); setSelectedChat(null);
        }
        void cacheProfile(savedToken!, restored).catch(() => {});
        activeTokenRef.current = savedToken!;
        setToken(savedToken!); setUser(restored); setPhase("ready");
      } catch (error) {
        if (!current()) return;
        if (isInvalidToken(error)) {
          verified = true;
          rejectSession(savedToken!);
          return;
        }
        const restored = await local;
        if (!current()) return;
        setPhase(restored ? "ready" : "restore-error");
      }
    })();
    return () => { cancelled = true; };
  }, [channel, embedded, rejectSession]);

  useEffect(() => {
    if (embedded) return;
    function changed(event: StorageEvent) {
      if (event.storageArea !== window.localStorage || (event.key !== TOKEN_KEY && event.key !== null)) return;
      if (event.key === TOKEN_KEY && event.newValue === token) return;
      window.location.reload();
    }
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, [embedded, token]);

  const refreshState = useCallback(async () => {
    if (!token || phase === "cached") return;
    const sequence = ++syncSequence.current;
    const notification = notificationFocusRef.current;
    let data: CachedSnapshot;
    let fullSnapshot = true;
    const saved = user ? await channelSnapshot(user.id, channel).catch(() => undefined) : undefined;
    if (saved?.installationId === "yandex-1" && saved.cursor && !notification) {
      try {
        fullSnapshot = false;
        data = saved;
        for (let page = 0; page < 10; page++) {
          const batch = await request<Parameters<typeof applyCloudChanges>[1] & { hasMore: boolean }>("/api/changes", {
            method: "POST", body: JSON.stringify({ cursor: data.cursor, limit: 100, extended: true }),
          });
          const applied = applyCloudChanges(data, batch);
          data = applied.snapshot;
          if (applied.deletedIds.length && user) await hideCachedMessages(user.id, applied.deletedIds);
          if (!batch.hasMore) break;
        }
      } catch (error) {
        if (!(error instanceof ApiClientError) || ![404, 409, 501].includes(error.status)) throw error;
        fullSnapshot = true;
        data = await request<CachedSnapshot>("/api/sync", { method: "POST", body: JSON.stringify({ limit: 100 }) });
      }
    } else data = await request<CachedSnapshot>("/api/sync", { method: "POST", body: JSON.stringify({ limit: 100 }) });
    if (notification && !data.messages.some((m) => m.id === notification.messageId) && !data.groupMessages.some((m) => m.id === notification.messageId)) {
      const resources = notification.chat ? [notification.chat.kind === "group" ? "group-messages" : "messages"] : ["messages", "group-messages"];
      for (const resource of resources) {
        try {
          const exact = await request<{ message: ChatMessage; group?: PublicGroup }>(`/api/${resource}/${notification.messageId}`);
          if (isDirectMessage(exact.message)) {
            data.messages.push(exact.message);
            data.messages.sort((a, b) => a.sentAt.localeCompare(b.sentAt) || a.id.localeCompare(b.id));
          } else {
            data.groupMessages.push(exact.message);
            data.groupMessages.sort((a, b) => a.sentAt.localeCompare(b.sentAt) || a.id.localeCompare(b.id));
            if (exact.group && !data.groups.some((g) => g.id === exact.group!.id)) data.groups.push(exact.group);
          }
          break;
        } catch { /* Try the legacy other message kind, then leave an unavailable target absent. */ }
      }
    }
    // A slow older poll must not overwrite the fresh notification-open snapshot
    // or data belonging to a different login session.
    if (sequence !== syncSequence.current || activeTokenRef.current !== token) return data;
    if (user) {
      try {
        if (fullSnapshot && saved && saved.installationId === (data.installationId || "vps-1")) {
          const boundary = data.messages.length >= 100 ? data.messages[0]?.sentAt || "" : "";
          const present = new Set(data.messages.map((message) => message.id));
          const removed = saved.messages.filter((message) => message.sentAt >= boundary && !present.has(message.id)).map((message) => message.id);
          if (removed.length) await hideCachedMessages(user.id, removed);
        }
        await saveSnapshot(user.id, channel, { ...data, installationId: data.installationId || "vps-1" });
        data = await readCachedSnapshot(user.id, channel) || data;
      } catch { /* Online messages remain usable if browser storage is unavailable. */ }
      if (sequence !== syncSequence.current || activeTokenRef.current !== token) return data;
    }
    if(data.user&&user&&data.user.id===user.id&&JSON.stringify(data.user)!==JSON.stringify(user)){
      if(user?.nickname&&!data.user.nickname)setNotice("Ник оказался занят при синхронизации. Учётная запись и переписка сохранены.");
      setUser(data.user);
      if (!embedded) void cacheProfile(token,data.user).catch(()=>{});
    }
    setInstallationId(data.installationId || "vps-1");
    setContacts(data.contacts);
    setMessages(data.messages);
    setHiddenPeerIds(data.hiddenPeerIds);
    setGroups(data.groups);
    setGroupMessages(data.groupMessages);
    setReadStates(data.readStates);
    if (user) noteLocalReads(user.id, data.localReadIds);
    observeMessageSound(data.messages, data.groupMessages, data.syncedAt);
    return data;
  }, [observeMessageSound, request, token, user, channel, phase, noteLocalReads, embedded]);

  const restoreLocalState = useCallback(async () => {
    if (!user || !token) return;
    const sequence = syncSequence.current;
    const data = await readCachedSnapshot(user.id, channel);
    if (!data || sequence !== syncSequence.current || activeTokenRef.current !== token || selectedChannel() !== channel) return;
    setInstallationId(data.installationId || "vps-1");
    setContacts(data.contacts); setMessages(data.messages); setGroups(data.groups);
    setGroupMessages(data.groupMessages); setHiddenPeerIds(data.hiddenPeerIds); setReadStates(data.readStates);
    noteLocalReads(user.id, data.localReadIds);
  }, [user, token, channel, noteLocalReads]);
  const flushOutbox = useCallback(async () => {
    if (!user || !token) return;
    const send = <T,>(path: string, body: unknown, target: ChannelId, pinned: boolean) => {
      if (activeTokenRef.current !== token || !navigator.onLine) throw Error("Нет соединения");
      return fetchApi<T>(path, { method: "POST", body: JSON.stringify(body), signal: AbortSignal.timeout(8000) }, token, target, pinned);
    };
    const accepted = await flushMutations(user.id,
      (operation, target) => send<{ status?: string }>("/api/mutations", operation, target, false),
      async ({ message }, target) => {
        const direct = isDirectMessage(message);
        const body = outgoingBody(message);
        // Uploaded files and replay receipts belong to the original installation.
        const result = await send<{ message: ChatMessage }>(direct ? "/api/messages" : "/api/group-messages", body, target, true);
        if (result.message?.id !== message.id) throw Error("Сервер не подтвердил отправку");
        return result.message;
      });
    if (accepted && phase === "ready") await refreshState();
  }, [user, token, refreshState, phase]);
  useEffect(() => {
    if (phase !== "ready" && phase !== "cached") return;
    const restore = () => { void restoreLocalState().catch(() => {}); };
    const flush = () => { void flushOutbox().catch(() => {}); };
    const changed = () => { restore(); flush(); };
    restore(); flush();
    const interval = window.setInterval(flush, 3000);
    window.addEventListener(STORAGE_EVENT, changed); window.addEventListener("online", flush);
    return () => { window.clearInterval(interval); window.removeEventListener(STORAGE_EVENT, changed); window.removeEventListener("online", flush); };
  }, [phase, restoreLocalState, flushOutbox]);
  async function enqueueOperation(operation: Mutation) {
    if (!user) throw Error("Необходимо войти");
    await queueMutation(user.id, channel, operation, user.name);
    await restoreLocalState();
    void flushOutbox().catch(() => {});
  }
  const cloudChannel = channel === "yandex-1" || (channel === "default" && installationId === "yandex-1");
  const sendReadReceipt = useCallback(async (receipt: ReadReceipt) => {
    if (!token || !navigator.onLine || activeTokenRef.current !== token) throw Error("Нет соединения");
    const resource = receipt.kind === "group" ? "group-messages" : "messages";
    await fetchApi(`/api/${resource}/${receipt.messageId}/status`, {
      method: "PATCH", body: JSON.stringify({ status: "read" }), signal: AbortSignal.timeout(8000),
    }, token, channel);
  }, [token, channel]);
  const flushReadQueue = useCallback(async () => {
    if (!user || !token || !navigator.onLine || activeTokenRef.current !== token) return;
    const confirmed = await flushReadReceipts(user.id, sendReadReceipt);
    if (confirmed && phase === "ready" && activeTokenRef.current === token) await refreshState();
  }, [user, token, phase, refreshState, sendReadReceipt]);
  useEffect(() => {
    if (phase !== "ready" && phase !== "cached") return;
    const flush = () => { void flushReadQueue().catch(() => {}); };
    flush();
    const interval = window.setInterval(flush, 5000);
    window.addEventListener("online", flush);
    return () => { window.clearInterval(interval); window.removeEventListener("online", flush); };
  }, [phase, flushReadQueue]);

  useEffect(() => {
    if (embedded || !("serviceWorker" in navigator)) return;
    const enqueue = (target: Omit<NotificationOpen, "nonce">) => setPendingNotification({ ...target, nonce: ++notificationNonce.current });
    const incoming = (event: MessageEvent) => {
      if (event.data?.type !== "notification_open" || event.data?.kind !== "message") return;
      if (event.origin && event.origin !== window.location.origin) return;
      if (!(event.source instanceof ServiceWorker)) return;
      const url = new URL(typeof event.data.url === "string" ? event.data.url : "/", window.location.origin);
      if (url.origin !== window.location.origin) return;
      const target = notificationTarget(url, event.data);
      if (target) {
        enqueue(target);
        event.ports[0]?.postMessage({ notificationOpenReceived: true });
      }
    };
    navigator.serviceWorker.addEventListener("message", incoming);
    const url = new URL(window.location.href);
    const initial = notificationTarget(url);
    if (initial) {
      enqueue(initial);
      for (const key of ["chat", "message", "account"]) url.searchParams.delete(key);
      window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
    }
    return () => navigator.serviceWorker.removeEventListener("message", incoming);
  }, [embedded]);

  useEffect(() => {
    if (phase !== "ready" || !user || !pendingNotification) return;
    if (pendingNotification.accountId && pendingNotification.accountId !== user.id) {
      setNotice("Уведомление относится к другому аккаунту");
      setPendingNotification(null);
      void refreshState().catch(() => {});
      return;
    }
    let cancelled = false;
    notificationFocusRef.current = { ...pendingNotification, accountId: user.id };
    void refreshState().then((data) => {
      if (cancelled || !data || activeTokenRef.current !== token) return;
      const message = [...data.messages, ...data.groupMessages].find((m) => m.id === pendingNotification.messageId);
      if (!message) throw new Error("Сообщение удалено или больше недоступно");
      const chat: ChatRef = isDirectMessage(message)
        ? { kind: "peer", id: message.fromUserId === user.id ? message.toUserId : message.fromUserId }
        : { kind: "group", id: message.groupId };
      if (chat.kind === "peer" && data.hiddenPeerIds.includes(chat.id)) throw new Error("Диалог скрыт");
      initialPeerSelectionHandledRef.current = true;
      setShowSettings(false);
      setSelectedMessageIds(null);
      setEditingMessage(null);
      setSelectedChat(chat);
      setFocusedNotification({ chat: chatKey(chat), id: message.id, nonce: pendingNotification.nonce, quote: pendingNotification.quote });
    }).catch((error: Error) => {
      if (!cancelled) { notificationFocusRef.current = null; setNotice(error.message); }
    }).finally(() => { if (!cancelled) setPendingNotification(null); });
    return () => { cancelled = true; };
  }, [phase, user?.id, pendingNotification, refreshState, token]);

  useEffect(() => {
    if (focusedNotification && (!selectedChat || focusedNotification.chat !== chatKey(selectedChat))) {
      notificationFocusRef.current = null;
      setFocusedNotification(null);
    }
  }, [selectedChat, focusedNotification]);

  const refreshPushState = useCallback(async () => {
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
      setPushState("unsupported");
      return;
    }

    try {
      const configuration = await request<PushConfiguration>("/api/push");
      if (!configuration.configured) {
        setPushPublicKey("");
        setPushState("unconfigured");
        return;
      }
      setPushPublicKey(configuration.publicKey);
      if (Notification.permission === "denied") {
        setPushState("denied");
        return;
      }
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.getSubscription();
      if (subscription && !subscriptionUsesKey(subscription, configuration.publicKey)) {
        await subscription.unsubscribe();
        setPushState("disabled");
        return;
      }
      if (subscription) {
        await request("/api/push", {
          method: "POST",
          body: JSON.stringify({ subscription: subscription.toJSON() }),
        });
      }
      setPushState(subscription ? "enabled" : "disabled");
    } catch (error) {
      console.error("Failed to inspect push subscription", error);
      setPushState("error");
    }
  }, [request]);

  useEffect(() => {
    if (phase !== "ready" || !token) return;
    if (!notificationOpeningRef.current) void refreshState().catch((error: Error) => {
      if (activeTokenRef.current === token) setNotice(error.message);
    });
    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible" && !notificationOpeningRef.current) {
        void refreshState().catch(() => undefined);
      }
    }, 5000);
    return () => window.clearInterval(interval);
  }, [phase, token, refreshState]);

  useEffect(() => {
    // A push endpoint belongs to the standalone login and must not be reassigned by an iframe.
    if (embedded || phase !== "ready" || !token) return;
    setPushState("checking");
    void refreshPushState();
  }, [embedded, phase, token, refreshPushState]);

  useEffect(() => {
    if (embedded || phase !== "ready" || !token || pushBusy || !("Notification" in window)) return;
    let permission = Notification.permission;
    let disposed = false;
    let status: PermissionStatus | undefined;
    const changed = () => {
      if (document.visibilityState !== "visible" || permission === Notification.permission) return;
      permission = Notification.permission;
      void refreshPushState();
    };
    window.addEventListener("focus", changed);
    document.addEventListener("visibilitychange", changed);
    if (navigator.permissions) {
      void navigator.permissions.query({ name: "notifications" }).then((value) => {
        if (disposed) return;
        status = value;
        status.addEventListener("change", changed);
      }).catch(() => undefined);
    }
    return () => {
      disposed = true;
      window.removeEventListener("focus", changed);
      document.removeEventListener("visibilitychange", changed);
      status?.removeEventListener("change", changed);
    };
  }, [embedded, phase, token, pushBusy, refreshPushState]);

  useEffect(() => {
    if (phase !== "ready" || !user || !sharedIdentifier || sharedContactHandled) return;
    setSharedContactHandled(true);
    if (user.id === sharedIdentifier || (user.nickname && `@${user.nickname}` === sharedIdentifier)) {
      setNotice("Это ваша ссылка на профиль");
      return;
    }
    void addContact(sharedIdentifier);
  }, [phase, user, sharedIdentifier, sharedContactHandled]);

  usePushActivity(phase === "ready" ? user?.id : undefined, viewVisible && documentVisible, request);
  const notificationCursor = readStates.map((state) => `${state.chatId}:${state.lastReadAt ?? ""}`).sort().join("|")
    + `:${messages.at(-1)?.id ?? ""}:${groupMessages.at(-1)?.id ?? ""}`;
  usePushNotificationSync(!embedded && phase === "ready" ? user?.id : undefined, notificationCursor, request);

  const readCursors = useMemo(
    () => new Map(readStates.map((state) => [state.chatId, state.lastReadAt ?? ""])),
    [readStates],
  );

  const isUnreadMessage = useCallback((message: ChatMessage) => {
    if (!user || message.fromUserId === user.id) return false;
    if (localReads?.userId === user.id && localReads.ids.has(message.id)) return false;
    if (isDirectMessage(message)) {
      if (message.status === "read" || message.status === "answered") return false;
      if (cloudChannel) return true;
      return message.sentAt > (readCursors.get(message.fromUserId) ?? "");
    }
    // A group message's status describes delivery to the group, not this reader.
    return message.sentAt > (readCursors.get(message.groupId) ?? "");
  }, [user, localReads, cloudChannel, readCursors]);

  // Both screens derive their state from the same merged message history.
  const chatSummaries = useMemo(() => {
    const result = new Map<string, { last: ChatMessage | undefined; unread: number }>();
    const note = (ref: ChatRef, message: ChatMessage) => {
      const key = chatKey(ref);
      const summary = result.get(key) ?? { last: undefined, unread: 0 };
      if (!summary.last || message.sentAt > summary.last.sentAt
        || (message.sentAt === summary.last.sentAt && message.id > summary.last.id)) summary.last = message;
      if (isUnreadMessage(message)) summary.unread += 1;
      result.set(key, summary);
    };
    for (const message of messages) {
      note({ kind: "peer", id: message.fromUserId === user?.id ? message.toUserId : message.fromUserId }, message);
    }
    for (const message of groupMessages) note({ kind: "group", id: message.groupId }, message);
    return result;
  }, [groupMessages, messages, user?.id, isUnreadMessage]);
  useEffect(() => { if (phase === "ready" || phase === "cached") onUnread?.([...chatSummaries.values()].reduce((sum, item) => sum + item.unread, 0)); }, [chatSummaries, onUnread, phase]);


  const peerProfiles = usePeerProfiles(user?.id || "", channel, phase === "ready", contacts, messages, request);
  const aliases = useMemo(() => new Map(contacts.map(contact => [contact.userId, contact.alias])), [contacts]);
  const peers = useMemo<Peer[]>(() => {
    const result = new Map<string, Peer>();
    for (const contact of contacts) result.set(contact.userId, {
      id: contact.userId,
      name: contact.alias || contact.user.name,
      nickname: contact.user.nickname,
      avatarUrl: contact.user.avatarUrl,
      avatarBackground: contact.user.avatarBackground,
      saved: true,
    });
    for (const message of messages) {
      const id = message.fromUserId === user?.id ? message.toUserId : message.fromUserId;
      if (!result.has(id)) {
        const profile = peerProfiles.get(id);
        result.set(id, {
          id,
          name: profile?.name || (message.fromUserId === id ? message.senderName : shortId(id)),
          nickname: profile?.nickname,
          avatarUrl: profile?.avatarUrl,
          avatarBackground: profile?.avatarBackground,
          saved: false,
        });
      }
    }
    const hidden = new Set(hiddenPeerIds);
    return Array.from(result.values()).filter((peer) => !hidden.has(peer.id));
  }, [contacts, hiddenPeerIds, messages, user?.id, peerProfiles]);

  const chats = useMemo<ChatEntry[]>(() => {
    const entries: ChatEntry[] = [
      ...peers.map((peer): ChatEntry => ({ ref: { kind: "peer", id: peer.id }, name: peer.name, avatarUrl: peer.avatarUrl, avatarBackground: peer.avatarBackground, peer })),
      ...groups.map((group): ChatEntry => ({ ref: { kind: "group", id: group.id }, name: group.name, avatarUrl: group.avatarUrl, avatarBackground: group.avatarBackground, group })),
    ];
    return entries.sort((a, b) => {
      const aLast = chatSummaries.get(chatKey(a.ref))?.last;
      const bLast = chatSummaries.get(chatKey(b.ref))?.last;
      if (aLast && bLast) return bLast.sentAt.localeCompare(aLast.sentAt);
      if (aLast) return -1;
      if (bLast) return 1;
      return a.name.localeCompare(b.name, "ru");
    });
  }, [chatSummaries, groups, peers]);

  useEffect(() => {
    if (initialPeerSelectionHandledRef.current || chats.length === 0) return;
    initialPeerSelectionHandledRef.current = true;

    if (!selectedChat && !window.matchMedia("(max-width: 800px)").matches) {
      setSelectedChat(chats[0].ref);
    }
  }, [chats, selectedChat]);

  useEffect(() => {
    if (selectedChat === null) setSelectedMessageIds(null);
    setShowConversationActions(false);
    setMessageMenu(null);
  }, [selectedChat]);

  // On a phone the conversation replaces the list, so it is its own screen and
  // deserves a history entry: that is what the iOS edge swipe and the Android
  // back button act on. Switching between conversations reuses the one entry.
  useEffect(() => {
    if (selectedChat && !conversationHistoryRef.current && window.matchMedia("(max-width: 800px)").matches) {
      window.history.pushState({ conversationOpen: true }, "");
      conversationHistoryRef.current = true;
      return;
    }
    if (!selectedChat && conversationHistoryRef.current) {
      conversationHistoryRef.current = false;
      // Closed from the header button rather than the gesture: drop our entry so
      // the stack does not grow a dead step for every visit.
      if (window.history.state?.conversationOpen) window.history.back();
    }
  }, [selectedChat]);

  useEffect(() => {
    const onPopState = () => {
      if (!conversationHistoryRef.current) return;
      conversationHistoryRef.current = false;
      setSelectedChat(null);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    if (!showConversationActions) return;

    const closeOnOutsidePress = (event: PointerEvent) => {
      if (!conversationActionsRef.current?.contains(event.target as Node)) {
        setShowConversationActions(false);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setShowConversationActions(false);
    };

    document.addEventListener("pointerdown", closeOnOutsidePress);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsidePress);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [showConversationActions]);

  useEffect(() => {
    if (!sidebarActionsChat) return;

    const closeOnOutsidePress = (event: PointerEvent) => {
      if (!sidebarActionsRef.current?.contains(event.target as Node)) {
        setSidebarActionsChat(null);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSidebarActionsChat(null);
    };

    document.addEventListener("pointerdown", closeOnOutsidePress);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsidePress);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [sidebarActionsChat]);

  const today = useLocalDay();
  const selectedEntry = chats.find((entry) => sameChat(entry.ref, selectedChat)) || null;
  const notificationChatOpen = selectedEntry !== null && focusedNotification?.chat === chatKey(selectedEntry.ref);
  useNotificationBackSwipe(viewportRef, !embedded && notificationChatOpen, closeConversation);
  const selectedPeer = selectedEntry?.peer ?? null;
  const selectedGroup = selectedEntry?.group ?? null;
  const conversation = useMemo<ChatMessage[]>(() => {
    if (!selectedChat) return [];
    if (selectedChat.kind === "group") return groupMessages.filter((message) => message.groupId === selectedChat.id);
    return messages.filter(
      (message) =>
        (message.fromUserId === user?.id && message.toUserId === selectedChat.id) ||
        (message.toUserId === user?.id && message.fromUserId === selectedChat.id),
    );
  }, [groupMessages, messages, selectedChat, user?.id]);
  const menuMessage = messageMenuId ? conversation.find((message) => message.id === messageMenuId) : undefined;
  const senderAliases = useMemo(() => new Map(conversation.map(message =>
    [message.id, aliases.get(message.fromUserId)])), [conversation, aliases]);
  const reactionGroups = useMemo(() => new Map(conversation.filter((message) => message.reactions.length > 0)
    .map((message) => [message.id, groupReactionAuthors(message.reactions)])), [conversation]);
  const knownReactionAuthors = useMemo(() => {
    const profiles = new Map<string, ReactionAuthor>();
    for (const member of selectedGroup?.members ?? []) profiles.set(member.id, member);
    for (const contact of contacts) profiles.set(contact.userId, contactProfile(contact));
    if (selectedPeer) profiles.set(selectedPeer.id, selectedPeer);
    if (user) profiles.set(user.id, user);
    return profiles;
  }, [contacts, selectedGroup, selectedPeer, user]);
  const authorIds = new Set((menuMessage?.reactions ?? []).map(({ userId }) => userId));
  for (const groups of reactionGroups.values()) {
    for (const authors of groups.values()) {
      if (authors.length > MAX_INLINE_REACTION_AVATARS) continue;
      for (const id of authors) authorIds.add(id);
    }
  }
  const missingReactionAuthors = [...authorIds].filter((id) => !knownReactionAuthors.has(id)).join(",");
  const reactionProfiles = useReactionProfiles(user?.id ?? "", channel, missingReactionAuthors, phase === "ready" ? request : undefined);

  function reactionAuthor(id: string): ReactionAuthor {
    return knownReactionAuthors.get(id) ?? reactionProfiles?.get(id)
      ?? { name: conversation.find((message) => message.fromUserId === id)?.senderName ?? shortId(id) };
  }
  const includeAnswers = Boolean(selectedPeer);
  const conversationDays = useMemo(() => {
    type Item = { message: ChatMessage; index: number; answer: boolean };
    const days: { key: string; day: string; value: string; items: Item[] }[] = [];
    const append = (value: string, item: Item) => {
      const day = localDateKey(value);
      if (days.at(-1)?.day !== day) days.push({ key: `${item.message.id}:${item.answer}`, day, value, items: [] });
      days.at(-1)!.items.push(item);
    };
    conversation.forEach((message, index) => {
      append(message.sentAt, { message, index, answer: false });
      if (includeAnswers && isDirectMessage(message) && message.answer) {
        append(message.answer.answeredAt, { message, index, answer: true });
      }
    });
    return days;
    // Regroup when returning to the app after a local calendar/time-zone change.
  }, [conversation, includeAnswers, today]);
  const scrollToLatest = useConversationScroll(
    messageStreamRef,
    selectedEntry && user ? `${user.id}:${chatKey(selectedEntry.ref)}:${focusedNotification?.chat === chatKey(selectedEntry.ref) ? focusedNotification.nonce : ""}` : null,
    conversation,
    isUnreadMessage,
    (phase === "ready" || phase === "cached") && viewVisible && documentVisible,
    selectedChat && focusedNotification?.chat === chatKey(selectedChat) ? focusedNotification.id : undefined,
    focusedNotification?.quote,
  );
  const membersGroup = groups.find((group) => group.id === membersGroupId) ?? null;
  const voicePeers = useMemo(() => peers.map((peer) => ({
    id: peer.id,
    name: peer.name,
    avatarUrl: peer.avatarUrl,
    avatarBackground: peer.avatarBackground,
  })), [peers]);
  const voice = useVoiceExperience({
    token,
    userId: user?.id || "",
    peers: voicePeers,
    enabled: phase === "ready" && Boolean(user),
    onNotice: setNotice,
  });

  const reloadApplication = useAppUpdates(phase !== "ready" || busy || showSettings || Boolean(editingMessageId || replyTarget || menuMessage) || selectedMessageIds !== null
    || Boolean(voice.session || voice.invitation) || voice.setupOpen || voice.setupBusy, setNotice);

  function saveSession(nextUser: PublicUser, nextToken: string) {
    restoreAttemptRef.current++;
    activeTokenRef.current = nextToken;
    notificationFocusRef.current = null;
    setFocusedNotification(null);
    syncSequence.current++;
    initialPeerSelectionHandledRef.current = false;
    window.localStorage.setItem(TOKEN_KEY, nextToken);
    setSignInAgain("");
    void cacheProfile(nextToken, nextUser).catch(() => {});
    setToken(nextToken);
    setUser(nextUser);
    setPhase("ready");
    setNotice("");
  }

  async function register(name: string, nickname: string) {
    setBusy(true);
    try {
      const data = await request<{ user: PublicUser; token: string }>("/api/auth/register", {
        method: "POST",
        body: JSON.stringify({ name, nickname, ...registrationRequest(name,nickname) }),
      }, "");
      saveSession(data.user, data.token);
      clearRegistrationRequest();
    } catch (error) {
      setNotice((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function login(existingToken: string) {
    setBusy(true);
    try {
      const cleanToken = existingToken.trim();
      if (cleanToken.startsWith("tms_")) throw new Error("Ключ из «Задач» не подходит для входа на сайт.");
      const data = await request<{ user: PublicUser }>("/api/auth/session", {
        method: "POST",
        body: JSON.stringify({ token: cleanToken }),
      }, cleanToken);
      saveSession(data.user, cleanToken);
    } catch (error) {
      setNotice((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function enablePushNotifications() {
    if (!pushPublicKey || !("Notification" in window) || !("serviceWorker" in navigator)) return;
    if (user) postponePushSuggestion(user.id);
    setPushBusy(true);
    try {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setPushState(permission === "denied" ? "denied" : "disabled");
        return;
      }
      const registration = await navigator.serviceWorker.ready;
      const existing = await registration.pushManager.getSubscription();
      const subscription = existing || await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: applicationServerKey(pushPublicKey),
      });
      await request("/api/push", {
        method: "POST",
        body: JSON.stringify({ subscription: subscription.toJSON() }),
      });
      setPushState("enabled");
      setNotice("Уведомления включены");
    } catch (error) {
      setPushState(Notification.permission === "denied" ? "denied" : "error");
      setNotice((error as Error).message);
    } finally {
      setPushBusy(false);
    }
  }

  async function checkPushPermission() {
    setPushBusy(true);
    try {
      await refreshPushState();
    } finally {
      setPushBusy(false);
    }
  }

  async function sendTestPush() {
    setPushBusy(true);
    setPushTestFeedback("");
    try {
      if (!("Notification" in window) || Notification.permission !== "granted") {
        await refreshPushState();
        return;
      }
      const registration = await navigator.serviceWorker.getRegistration();
      const subscription = await registration?.pushManager.getSubscription();
      if (!subscription) {
        setPushState("disabled");
        setPushTestFeedback("Включите уведомления на этом устройстве.");
        return;
      }
      await request<{ accepted: true }>("/api/push/test", {
        method: "POST",
        body: JSON.stringify({ endpoint: subscription.endpoint }),
        signal: AbortSignal.timeout(10_000),
      });
      setPushTestFeedback("Push-сервис принял тест. Проверьте уведомления на этом устройстве.");
    } catch (error) {
      setPushTestFeedback(error instanceof ApiClientError ? error.message : "Не удалось связаться с сервером для проверки уведомлений.");
    } finally {
      setPushBusy(false);
    }
  }

  async function disablePushNotifications(silent = false) {
    if (!("serviceWorker" in navigator) || !("PushManager" in window)) return;
    setPushBusy(true);
    try {
      const registration = await navigator.serviceWorker.getRegistration();
      const subscription = await registration?.pushManager.getSubscription();
      if (subscription) {
        await request("/api/push", {
          method: "DELETE",
          body: JSON.stringify({ endpoint: subscription.endpoint }),
        });
        await subscription.unsubscribe();
      }
      setPushState("disabled");
      setPushTestFeedback("");
      if (!silent) {
        if (user) postponePushSuggestion(user.id, Number.MAX_SAFE_INTEGER);
        setNotice("Уведомления отключены");
      }
    } catch (error) {
      if (!silent) setNotice((error as Error).message);
    } finally {
      setPushBusy(false);
    }
  }

  async function installApplication() {
    if (!installPrompt) {
      setShowInstallHelp(true);
      return;
    }
    const prompt = installPrompt;
    setInstallPrompt(null);
    try {
      await prompt.prompt();
      const choice = await prompt.userChoice;
      if (choice.outcome === "accepted") {
        setAppInstalled(true);
        setNotice("Tiny Messenger установлен");
      }
    } catch {
      setShowInstallHelp(true);
    }
  }

  async function logout() {
    if (embedded) { onSessionEnd?.(); return; }
    const previousUser = user?.id;
    restoreAttemptRef.current++; activeTokenRef.current = "";
    window.localStorage.removeItem(TOKEN_KEY);
    notificationFocusRef.current = null; setPendingNotification(null); setFocusedNotification(null);
    syncSequence.current++; initialPeerSelectionHandledRef.current = false;
    setContactForm(null);
    setToken(""); setUser(null); setContacts([]); setMessages([]); setHiddenPeerIds([]);
    setGroups([]); setGroupMessages([]); setReadStates([]); setSelectedChat(null);
    setShowSettings(false); setPhase("welcome");
    await Promise.allSettled([
      previousUser ? clearImageCache(previousUser) : Promise.resolve(),
      disablePushNotifications(true),
      "serviceWorker" in navigator ? navigator.serviceWorker.getRegistration().then(registration => {
        registration?.active?.postMessage({type:"notification_logout",userId:previousUser});
      }) : Promise.resolve(),
    ]);
  }

  async function shareOwnProfile() {
    if (!user) return;
    try {
      const copied = await shareProfileLink(user);
      if (copied) setNotice("Ссылка на профиль скопирована");
    } catch (error) {
      setNotice((error as Error).message);
    }
  }

  async function addContact(identifier: string, alias?: string) {
    setBusy(true);
    try {
      const data = await request<{ contact: PublicContact }>("/api/contacts", {
        method: "POST",
        body: JSON.stringify({ identifier: identifier.trim(), alias }),
      });
      await refreshState();
      if (contactForm === "search" || !contactForm?.saved) {
        setSelectedMessageIds(null);
        setSelectedChat({ kind: "peer", id: data.contact.userId });
      }
      setContactForm(null);
      setNotice(contacts.some(contact => contact.userId === data.contact.userId) ? "Контакт обновлён" : "Контакт добавлен");
    } catch (error) {
      setNotice((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function removeContact(id: string) {
    setBusy(true);
    try {
      await request(`/api/contacts/${id}`, { method: "DELETE" });
      setContactForm(null);
      if (selectedChat?.kind === "peer" && selectedChat.id === id && !conversation.length) {
        setSelectedChat(null);
      }
      await refreshState();
      setNotice("Контакт удалён");
    } catch (error) {
      setNotice((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function createGroup(name: string, memberIds: string[]) {
    const fingerprint = JSON.stringify({ name, memberIds });
    if (groupCreateAttempt.current?.fingerprint !== fingerprint) groupCreateAttempt.current = { fingerprint, id: crypto.randomUUID() };
    setBusy(true);
    try {
      const data = await request<{ group: PublicGroup }>("/api/groups", {
        method: "POST",
        body: JSON.stringify({ name, memberIds }),
        headers: { "X-TM-Request-Id": groupCreateAttempt.current.id },
      });
      await refreshState();
      setSelectedMessageIds(null);
      setSelectedChat({ kind: "group", id: data.group.id });
      setShowGroupForm(false);
      setNotice("Группа создана");
      groupCreateAttempt.current = null;
    } catch (error) {
      setNotice((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function leaveGroup() {
    if (!leaveGroupId) return;
    setBusy(true);
    try {
      await request(`/api/groups/${leaveGroupId}`, { method: "DELETE" });
      setLeaveGroupId(null);
      setMembersGroupId(null);
      setSelectedMessageIds(null);
      if (selectedChat?.kind === "group" && selectedChat.id === leaveGroupId) setSelectedChat(null);
      await refreshState();
      setNotice("Вы вышли из группы");
    } catch (error) {
      setNotice((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function sendMessage(input: SendInput) {
    if (!selectedChat || !user) return;
    setBusy(true);
    try {
      const id = input.clientRequestId;
      if (input.reply && !input.reply.available) throw Error("Оригинал недоступен. Отмените ответ, чтобы отправить сообщение отдельно.");
      if (selectedChat.kind === "peer" && input.kind === "text" && !input.attachments.length && !input.reply) {
        const base = mutationBase(user.id);
        await enqueueOperation({ ...base, occurredAt: input.clientSentAt, operationId: id, type: "message.create",
          message: { id, fromUserId: user.id, toUserId: selectedChat.id, kind: "text", text: input.text, sentAt: input.clientSentAt } });
      } else {
        const common = {
          id, fromUserId: user.id, senderName: user.name, text: input.text, sentAt: input.clientSentAt, status: "sent" as const,
          reactions: [], attachments: input.attachments, replyToId: input.reply?.id, reply: input.reply,
        };
        const message: ChatMessage = selectedChat.kind === "group" ? { ...common, groupId: selectedChat.id } : {
          ...common, toUserId: selectedChat.id, kind: input.kind,
          options: input.kind === "choice" ? [{ id: "1", label: input.left }, { id: "2", label: input.right }] : undefined,
        };
        if (new TextEncoder().encode(JSON.stringify(outgoingBody(message))).byteLength > JSON_BODY_LIMIT) {
          throw Error("Сообщение вместе с цитатой и служебными полями превышает 16 КиБ. Сократите текст.");
        }
        const target = channel === "default" && API_CHANNELS.some(item => item.id === installationId) ? installationId : channel;
        await queueMutation(user.id, target, { type: "outbox.send", operationId: id, occurredAt: input.clientSentAt, message }, user.name);
        await restoreLocalState();
        void flushOutbox().catch(() => {});
      }
      setPendingSentMessage({ chat: chatKey(selectedChat), id });
    } catch (error) {
      setNotice((error as Error).message);
      throw error;
    } finally {
      setBusy(false);
    }
  }

  function handleFailedSend(id: string, action: "retry" | "cancel") {
    if (!user) return;
    setMessageMenu(null);
    void resolveFailedSend(user.id, id, action).then(restoreLocalState).catch(error => setNotice(error.message));
  }

  useLayoutEffect(() => {
    if (!pendingSentMessage) return;
    if (!selectedChat || chatKey(selectedChat) !== pendingSentMessage.chat) {
      setPendingSentMessage(null);
      return;
    }
    // Wait until the local message has rendered. Scroll only this
    // stream so sending inside an iframe cannot move the parent page.
    if (!conversation.some((message) => message.id === pendingSentMessage.id)) return;
    scrollToLatest();
    setPendingSentMessage(null);
  }, [conversation, pendingSentMessage, selectedChat, scrollToLatest]);

  // Persist the messages shown in the open chat before awaiting a server receipt.
  // Exact IDs keep a late-arriving message unread even if its timestamp is older.
  useEffect(() => {
    if ((phase !== "ready" && phase !== "cached") || !viewVisible || !documentVisible || !selectedChat || !user
      || document.visibilityState !== "visible") return;
    const unread = conversation.filter(isUnreadMessage);
    const latest = unread.at(-1);
    if (!latest) return;
    const ids = unread.map(message => message.id);
    noteLocalReads(user.id, ids);
    const receipt: ReadReceipt = {
      chatKey: chatKey(selectedChat), kind: selectedChat.kind, messageId: latest.id, sentAt: latest.sentAt,
    };
    void rememberReadMessages(user.id, ids, receipt)
      .then(flushReadQueue, () => sendReadReceipt(receipt))
      .catch(() => {});
  }, [phase, viewVisible, documentVisible, selectedChat, user, conversation, isUnreadMessage, noteLocalReads, flushReadQueue, sendReadReceipt]);

  async function answer(messageId: string, optionId: string) {
    try {
      await request(`/api/messages/${messageId}/answer`, {
        method: "POST",
        body: JSON.stringify({ id: optionId }),
      });
      await refreshState();
    } catch (error) {
      setNotice((error as Error).message);
    }
  }

  async function reactToMessage(message: ChatMessage, emoji: string) {
    if (reactionRequestsRef.current.has(message.id)) return;
    reactionRequestsRef.current.add(message.id);
    setReactingMessageIds((current) => [...current, message.id]);
    if (messageMenu?.id === message.id) messageMenuTriggerRef.current?.focus();
    setMessageMenu(null);
    const ownReaction = message.reactions.find((reaction) => reaction.userId === user?.id);
    const resource = isDirectMessage(message) ? "messages" : "group-messages";
    try {
      if (cloudChannel && isDirectMessage(message) && user) {
        await enqueueOperation({ ...mutationBase(user.id), type: "reaction.set", reaction: { messageId: message.id, userId: user.id, emoji: ownReaction?.emoji === emoji ? null : emoji } });
        return;
      }
      const { reactions } = await request<{ reactions: MessageReaction[] }>(`/api/${resource}/${message.id}/reaction`, {
        method: "PUT",
        body: JSON.stringify({ emoji: ownReaction?.emoji === emoji ? null : emoji }),
      });
      if (isDirectMessage(message)) {
        setMessages((current) => current.map((item) => item.id === message.id ? { ...item, reactions } : item));
      } else {
        setGroupMessages((current) => current.map((item) => item.id === message.id ? { ...item, reactions } : item));
      }
    } catch (error) {
      setNotice((error as Error).message);
    } finally {
      reactionRequestsRef.current.delete(message.id);
      setReactingMessageIds((current) => current.filter((id) => id !== message.id));
    }
  }

  function toggleMessageSelection(messageId: string) {
    setSelectedMessageIds((current) => {
      if (current === null) return current;
      return current.includes(messageId)
        ? current.filter((id) => id !== messageId)
        : [...current, messageId];
    });
  }

  async function deleteMessages(scope: "me" | "everyone") {
    if (!messageDeleteIds?.length) return;
    setBusy(true);
    try {
      if (cloudChannel && selectedChat?.kind === "peer" && user) {
        for (const messageId of messageDeleteIds) await enqueueOperation({ ...mutationBase(user.id), type: "message.delete", deletion: { messageId, scope } });
      } else await request(selectedChat?.kind === "group" ? "/api/group-messages" : "/api/messages", {
        method: "DELETE",
        body: JSON.stringify({ ids: messageDeleteIds, scope }),
      });
      if (user && !cloudChannel) await hideCachedMessages(user.id, messageDeleteIds).catch(() => {});
      setMessageDeleteIds(null);
      setSelectedMessageIds(null);
      await refreshState();
      setNotice(messageDeleteIds.length === 1 ? "Сообщение удалено" : "Сообщения удалены");
    } catch (error) {
      setNotice((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!messageMenuId) return;
    messageMenuRef.current?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
    const close = () => setMessageMenu(null);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        close();
        messageMenuTriggerRef.current?.focus();
      }
    };
    // Anchored to a viewport position, so any scroll or resize invalidates it.
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", close);
    document.querySelector(".message-stream")?.addEventListener("scroll", close);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", close);
      document.querySelector(".message-stream")?.removeEventListener("scroll", close);
    };
  }, [messageMenuId]);

  useLayoutEffect(() => {
    const menu = messageMenuRef.current;
    if (!messageMenuId || !menu) return;
    const keepInsideViewport = () => {
      const rect = menu.getBoundingClientRect();
      if (rect.top >= 8 && rect.bottom <= window.innerHeight - 8) return;
      const top = Math.max(8, Math.min(rect.top, window.innerHeight - rect.height - 8));
      setMessageMenu((current) => current && current.id === messageMenuId
        ? { ...current, style: { ...current.style, top, bottom: undefined } } : current);
    };
    const observer = new ResizeObserver(keepInsideViewport);
    observer.observe(menu);
    return () => observer.disconnect();
  }, [messageMenuId]);

  // Fixed rather than absolute inside the row: the stream scrolls with
  // overflow-y, which would clip a menu opened on the last message.
  const openMessageMenu = (messageId: string, bubble: HTMLElement, trigger?: HTMLElement) => {
    const quote = selectedQuote(bubble);
    if (window.matchMedia("(hover: none), (any-pointer: coarse)").matches
      && !document.activeElement?.matches("input, textarea, [contenteditable='true']")) {
      window.getSelection()?.removeAllRanges();
    }
    const rect = bubble.getBoundingClientRect();
    const message = conversation.find((message) => message.id === messageId);
    const outgoing = message?.fromUserId === user?.id;
    const spaceBelow = window.innerHeight - rect.bottom;
    const preferredHeight = 210 + Math.min((message?.reactions.length ?? 0) * 48, 224);
    const above = spaceBelow < preferredHeight && rect.top > spaceBelow;
    const menuWidth = Math.min(360, window.innerWidth - 16);
    messageMenuTriggerRef.current = trigger ?? bubble.querySelector<HTMLElement>(".message-reaction-trigger");
    setMessageMenu({
      id: messageId,
      quote,
      above,
      style: {
        top: above ? undefined : rect.bottom + 6,
        bottom: above ? window.innerHeight - rect.top + 6 : undefined,
        left: Math.max(8, Math.min(outgoing ? rect.right - menuWidth : rect.left, window.innerWidth - menuWidth - 8)),
      },
    });
  };

  const cancelLongPress = () => {
    if (!longPressRef.current) return;
    window.clearTimeout(longPressRef.current.timer);
    longPressRef.current = null;
  };

  function startReply(id: string, quote?: SelectionQuote) {
    if (!selectedEntry) return;
    window.getSelection()?.removeAllRanges();
    setMessageMenu(null);
    setEditingMessage(null);
    setSelectedMessageIds(null);
    setReplyTarget({ chat: chatKey(selectedEntry.ref), id, quote });
  }

  // Editing needs exactly one of your own text messages. The button names the
  // reason it is off rather than one catch-all sentence, which read as wrong
  // whenever the selection was in fact yours and merely too large.
  const editTarget = (() => {
    const ids = selectedMessageIds ?? [];
    const target = ids.length === 1 ? conversation.find((message) => message.id === ids[0]) : undefined;
    if (!target) return { message: null, hint: "Выберите одно сообщение" };
    if (target.fromUserId !== user?.id) return { message: null, hint: "Менять можно только своё сообщение" };
    if (isDirectMessage(target) && target.kind !== "text") return { message: null, hint: "Вопрос изменить нельзя" };
    return { message: target, hint: "Изменить" };
  })();

  // In a group only the author may take a message away from everyone, so the
  // option is offered only when every chosen message is yours.
  const deleteForEveryoneAllowed = selectedChat?.kind !== "group"
    || (messageDeleteIds ?? []).every((id) => conversation.find((message) => message.id === id)?.fromUserId === user?.id);

  async function editMessage(text: string, changes: AttachmentChanges | undefined, onSaved: () => void) {
    if (!editingMessageId) return;
    setBusy(true);
    try {
      const target = messages.find((message) => message.id === editingMessageId);
      if (cloudChannel && selectedChat?.kind === "peer" && user && target && !changes && text.trim()) {
        await enqueueOperation({ ...mutationBase(user.id), type: "message.edit", message: {
          id: target.id, fromUserId: target.fromUserId, toUserId: target.toUserId, kind: "text", text, sentAt: target.sentAt,
        } });
      } else {
        const { message } = await request<{ message: ChatMessage }>(`/api/${selectedChat?.kind === "group" ? "group-messages" : "messages"}/${editingMessageId}`, {
          method: "PATCH",
          body: JSON.stringify({ text, ...changes }),
        });
        if (changes) {
          const saved = new Set(message.attachments?.map(file => file.id));
          if (changes.addedAttachmentIds.some(id => !saved.has(id)) ||
            Object.entries(changes.attachmentReplacements).some(([from, to]) => saved.has(from) || (to && !saved.has(to)))) {
            throw new Error("Сервер не подтвердил изменение вложений");
          }
          onSaved();
        }
      }
      setEditingMessage(current => current?.id === editingMessageId ? null : current);
      await refreshState();
      setNotice("Сообщение изменено");
    } catch (error) {
      setNotice((error as Error).message);
      throw error;
    } finally {
      setBusy(false);
    }
  }

  async function deleteConversation(mode: "hide" | "delete_history", scope?: "me" | "everyone") {
    if (selectedChat?.kind !== "peer") return;
    setBusy(true);
    try {
      await request(`/api/conversations/${selectedChat.id}`, {
        method: "DELETE",
        body: JSON.stringify({ mode, ...(scope ? { scope } : {}) }),
      });
      if (mode === "delete_history" && user) await hideCachedMessages(user.id, messages.filter((message) => [message.fromUserId, message.toUserId].includes(selectedChat.id)).map((message) => message.id)).catch(() => {});
      setDialogDeleteStage(null);
      setSelectedMessageIds(null);
      setSelectedChat(null);
      await refreshState();
      setNotice(mode === "hide" ? "Диалог скрыт" : "История удалена");
    } catch (error) {
      setNotice((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (phase === "loading") return <LoadingScreen />;
  if (phase === "restore-error") return <SessionRestoreError />;
  const installHelp = showInstallHelp ? <InstallHelpDialog onClose={() => setShowInstallHelp(false)} /> : null;
  if (phase === "welcome" || !user) {
    return <>
      <WelcomeScreen busy={busy} signInAgain={signInAgain} notice={notices.at(-1)?.text ?? ""} sharedLabel={sharedLabel} onRegister={register} onLogin={login} appInstalled={appInstalled} onInstall={installApplication} />
      {installHelp}
    </>;
  }

  return (
    <EmojiProvider>
    <main ref={viewportRef} className={`app-shell${embedded ? " tasks-embedded" : ""}`}>
      <div className={`messenger ${selectedEntry ? "has-conversation" : ""}`}>
        <aside className="sidebar">
          {(!embedded || (pushState === "disabled" && chats.length > 0)) && <header className="sidebar-header">
            {!embedded && <div className="sidebar-brand-row">
              <div className="brand">
                <button type="button" className="brand-mark brand-reload" onClick={reloadApplication} aria-label="Обновить Tiny Messenger" data-tooltip="Обновить Tiny Messenger" data-tooltip-position="bottom" data-tooltip-align="left">tm</button>
                <div className="brand-copy">
                  <button type="button" className="brand-title brand-reload" onClick={reloadApplication} data-tooltip="Обновить Tiny Messenger" data-tooltip-position="bottom">Tiny Messenger <small className="brand-version" aria-label={`Версия ${process.env.NEXT_PUBLIC_APP_VERSION}`}>v{process.env.NEXT_PUBLIC_APP_VERSION}</small></button>
                  {!appInstalled ? <button type="button" className="install-app-button install-app-text" onClick={() => { void installApplication(); }}><Glyph name="install" /> Установить как приложение</button> : null}
                </div>
              </div>
              <div className="sidebar-header-actions">
                <button className="icon-button" onClick={() => setShowSettings(true)} aria-label="Настройки" data-tooltip="Настройки" data-tooltip-position="bottom" data-tooltip-align="right"><Glyph name="settings" /></button>
              </div>
            </div>}
            {pushState === "disabled" && chats.length > 0 ? <PushNotificationSuggestion
              userId={user.id}
              chatOpen={Boolean(selectedEntry)}
              busy={pushBusy}
              onEnable={enablePushNotifications}
            /> : null}
          </header>}
          <div className="profile-strip">
            <Avatar name={user.name} avatarUrl={user.avatarUrl} avatarBackground={user.avatarBackground} className="avatar" />
            <div className="profile-details">
              <strong>{user.name}</strong>
              {user.nickname ? <span className="profile-nickname">@{user.nickname}</span> : null}
            </div>
            <div className="profile-strip-actions">
            <button type="button" className="profile-strip-share" onClick={() => { void shareOwnProfile(); }} aria-label="Поделиться своим профилем" data-tooltip="Поделиться"><Glyph name="share" /></button>
              {embedded && <button type="button" className="profile-strip-share" onClick={() => setShowSettings(true)} aria-label="Настройки" data-tooltip="Настройки"><Glyph name="settings" /></button>}
            </div>
          </div>
          <div className="contacts-title">
            <span>Диалоги</span>
            <span className="contacts-title-actions">
              <button className="small-icon-button" onClick={() => setShowGroupForm(true)} aria-label="Создать группу" data-tooltip="Создать группу" data-tooltip-position="bottom"><Glyph name="users" /></button>
              <button className="small-icon-button" onClick={() => setContactForm("search")} aria-label="Добавить контакт" data-tooltip="Добавить контакт" data-tooltip-position="bottom"><Glyph name="addContact" /></button>
            </span>
          </div>
          <div className="contact-list">
            {chats.length === 0 ? <div className="empty-sidebar"><Glyph name="user" /><p>Добавьте друга по нику или UUID, чтобы написать первым.</p></div> : chats.map((entry) => {
              const { ref, peer, group } = entry;
              const { last, unread } = chatSummaries.get(chatKey(ref)) ?? { last: undefined, unread: 0 };
              const sidebarMenuOpen = sameChat(sidebarActionsChat, ref);
              const lastText = last && plainMessage(last.text);
              const attachment = !lastText && last?.attachments?.[0];
              const summary = lastText || (attachment && attachment.originalName);
              const preview = last
                ? group ? `${last.fromUserId === user.id ? "Вы" : aliases.get(last.fromUserId) || last.senderName}: ${summary ?? ""}` : summary
                : group ? pluralize(group.members.length, ["участник", "участника", "участников"]) : peer && !peer.saved ? "Не сохранён" : null;
              const openActions = () => {
                setSelectedMessageIds(null);
                setShowConversationActions(false);
              };
              return <div
                key={chatKey(ref)}
                className={`contact-row-shell ${sidebarMenuOpen ? "menu-open" : ""}`}
                ref={sidebarMenuOpen ? sidebarActionsRef : undefined}
                onContextMenu={(event) => {
                  event.preventDefault();
                  openActions();
                  setSidebarActionsChat(ref);
                }}
              >
                <button className={`contact-row ${sameChat(selectedChat, ref) ? "selected" : ""}`} onClick={() => {
                  setSidebarActionsChat(null);
                  setSelectedMessageIds(null);
                  setSelectedChat(ref);
                }}>
                  <span className="contact-avatar-shell">
                    <Avatar name={entry.name} avatarUrl={entry.avatarUrl} avatarBackground={entry.avatarBackground} className={`contact-avatar ${group ? "group-avatar" : ""}`} />
                    {peer && voice.presence.get(peer.id)?.online ? <span className="presence-dot" aria-label={formatPresence(voice.presence.get(peer.id))} /> : null}
                  </span>
                  <span className="contact-copy">
                    <strong>{entry.name}</strong>
                    {!last && peer?.nickname ? <small className="contact-nickname">@{peer.nickname}</small> : null}
                    {preview ? <small className="contact-preview">
                      {attachment && <Paperclip size={12} aria-hidden="true" />}<EmojiText text={preview} />
                    </small> : null}
                  </span>
                  <span className="contact-meta">
                    <time className="contact-time">{last ? formatTime(last.sentAt) : ""}</time>
                    {unread > 0 && (
                      <span className="unread-badge" aria-label={`${unread} непрочитанных`}>
                        {unread > 99 ? "99+" : unread}
                      </span>
                    )}
                  </span>
                </button>
                <button
                  type="button"
                  className="contact-row-actions-button"
                  onClick={() => {
                    openActions();
                    setSidebarActionsChat((current) => sameChat(current, ref) ? null : ref);
                  }}
                  aria-label={`Действия с ${group ? "группой" : "диалогом"} ${entry.name}`}
                  aria-haspopup="menu"
                  aria-expanded={sidebarMenuOpen}
                  data-tooltip="Действия"
                  data-tooltip-position="bottom"
                  data-tooltip-align="right"
                >
                  <span className="contact-row-actions-chip"><Glyph name="more" /></span>
                </button>
                {sidebarMenuOpen ? <div className="conversation-actions-popover contact-row-actions-popover" role="menu">
                  {peer?.saved && <button type="button" role="menuitem" onClick={() => {
                    setSidebarActionsChat(null);
                    setContactForm(peer);
                  }}>
                    <Glyph name="edit" />Редактировать контакт
                  </button>}
                  <button type="button" role="menuitem" disabled={!last} onClick={() => {
                    setSidebarActionsChat(null);
                    setSelectedChat(ref);
                    setSelectedMessageIds([]);
                  }}>
                    <Glyph name="select" />
                    Выбрать сообщения
                  </button>
                  {group ? <>
                    <button type="button" role="menuitem" onClick={() => {
                      setSidebarActionsChat(null);
                      setMembersGroupId(group.id);
                    }}>
                      <Glyph name="users" />
                      Участники
                    </button>
                    <button type="button" role="menuitem" className="danger" onClick={() => {
                      setSidebarActionsChat(null);
                      setLeaveGroupId(group.id);
                    }}>
                      <Glyph name="logout" />
                      Покинуть группу
                    </button>
                  </> : <button type="button" role="menuitem" className="danger" onClick={() => {
                    setSidebarActionsChat(null);
                    setSelectedMessageIds(null);
                    setSelectedChat(ref);
                    setDialogDeleteStage("choice");
                  }}>
                    <Glyph name="trash" />
                    Удалить диалог
                  </button>}
                </div> : null}
              </div>;
            })}
          </div>
          <div className="sidebar-actions">
            <button className="add-contact-button" onClick={() => setContactForm("search")}><Glyph name="addContact" /> Новый контакт</button>
            <button className="add-contact-button" onClick={() => setShowGroupForm(true)}><Glyph name="users" /> Новая группа</button>
          </div>
        </aside>

        {selectedEntry ? (
          <ConversationPanel
            chat={selectedEntry.ref}
            request={request}
            busy={busy}
            sendCooldownSeconds={sendCooldownSeconds}
            allowChoice={Boolean(selectedPeer)}
            onSend={sendMessage}
            reply={replyTarget?.chat === chatKey(selectedEntry.ref) ? (() => {
              const original = conversation.find((message) => message.id === replyTarget.id);
              return original ? { id: original.id, available: true, senderName: aliases.get(original.fromUserId) || original.senderName, quoteStart: replyTarget.quote?.quoteStart,
                text: replyTarget.quote?.text ?? (plainMessage(original.text) || original.attachments?.[0]?.originalName || "Вложение") }
                : { id: replyTarget.id, available: false };
            })() : null}
            onCancelReply={() => setReplyTarget(null)}
            editing={editingMessage && conversation.some((message) => message.id === editingMessage.id) ? editingMessage : null}
            onEdit={editMessage}
            onCancelEdit={() => setEditingMessage(null)}
          >
            <header className="conversation-header">
              <button className="mobile-back" onClick={closeConversation} aria-label="Назад" data-tooltip="Назад" data-tooltip-position="bottom"><Glyph name="back" /></button>
              <Avatar name={selectedEntry.name} avatarUrl={selectedEntry.avatarUrl} avatarBackground={selectedEntry.avatarBackground} className={`contact-avatar large ${selectedGroup ? "group-avatar" : ""}`} />
              <div className="conversation-title">
                <strong>{selectedEntry.name}</strong>
                <span>{selectedGroup
                  ? pluralize(selectedGroup.members.length, ["участник", "участника", "участников"])
                  : formatPresence(voice.presence.get(selectedEntry.ref.id))}</span>
              </div>
              {selectedMessageIds !== null ? (
                <div className="selection-toolbar">
                  <strong>Выбрано: {selectedMessageIds.length}</strong>
                  <button type="button" className="text-button" onClick={() => setSelectedMessageIds(null)}>Отмена</button>
                  <button
                    type="button"
                    className="header-icon-button"
                    disabled={!editTarget.message}
                    onClick={() => {
                      if (!editTarget.message) return;
                      setSelectedMessageIds(null);
                      setEditingMessage(editTarget.message);
                    }}
                    aria-label="Изменить сообщение"
                    data-tooltip={editTarget.hint}
                    data-tooltip-position="bottom"
                    data-tooltip-align="right"
                  ><Glyph name="edit" /></button>
                  <button type="button" className="danger-icon-button" disabled={selectedMessageIds.length === 0} onClick={() => setMessageDeleteIds(selectedMessageIds)} aria-label="Удалить выбранные сообщения" data-tooltip="Удалить выбранные" data-tooltip-position="bottom" data-tooltip-align="right"><Glyph name="trash" /></button>
                </div>
              ) : (
                <div className="conversation-actions">
                  {selectedPeer && !selectedPeer.saved && <button
                    type="button"
                    className="header-icon-button"
                    onClick={() => setContactForm(selectedPeer)}
                    aria-label="Добавить в контакты"
                    data-tooltip="Добавить в контакты"
                    data-tooltip-position="bottom"
                  ><Glyph name="addContact" /></button>}
                  {selectedPeer ? <button
                    type="button"
                    className="header-icon-button voice-call-button"
                    disabled={voice.setupBusy || Boolean(voice.session?.owner) || (Boolean(voice.session) && voice.session?.peerUserId !== selectedPeer.id)}
                    onClick={() => {
                      if (voice.session?.peerUserId === selectedPeer.id && !voice.session.owner) voice.requestJoin(voice.session.id);
                      else if (!voice.session) voice.requestStart({ id: selectedPeer.id, name: selectedPeer.name });
                    }}
                    aria-label={voice.session?.owner ? "Голосовой чат активен" : voice.session?.peerUserId === selectedPeer.id ? "Вернуться в голосовой чат" : "Позвонить"}
                    data-tooltip={voice.session?.owner ? "В голосовом чате" : voice.session?.peerUserId === selectedPeer.id ? "Вернуться" : "Позвонить"}
                    data-tooltip-position="bottom"
                  ><Glyph name="phone" /></button> : null}
                  {selectedGroup ? <button
                    type="button"
                    className="header-icon-button"
                    onClick={() => setMembersGroupId(selectedGroup.id)}
                    aria-label="Участники группы"
                    data-tooltip="Участники"
                    data-tooltip-position="bottom"
                  ><Glyph name="users" /></button> : null}
                  <div className="conversation-actions-menu" ref={conversationActionsRef}>
                    <button
                      type="button"
                      className="header-icon-button"
                      onClick={() => setShowConversationActions((current) => !current)}
                      aria-label={selectedGroup ? "Действия с группой" : "Действия с диалогом"}
                      aria-haspopup="menu"
                      aria-expanded={showConversationActions}
                      data-tooltip="Действия"
                      data-tooltip-position="bottom"
                    >
                      <Glyph name="more" />
                    </button>
                    {showConversationActions ? <div className="conversation-actions-popover" role="menu">
                      {selectedPeer?.saved && <button type="button" role="menuitem" onClick={() => {
                        setShowConversationActions(false);
                        setContactForm(selectedPeer);
                      }}>
                        <Glyph name="edit" />Редактировать контакт
                      </button>}
                      {selectedPeer && <button type="button" role="menuitem" disabled={voice.setupBusy} onClick={() => {
                        setShowConversationActions(false);
                        voice.openSetup();
                      }}>
                        <Glyph name="audio" />Настройки звука
                      </button>}
                      <button
                        type="button"
                        role="menuitem"
                        disabled={conversation.length === 0}
                        onClick={() => {
                          setShowConversationActions(false);
                          setSelectedMessageIds([]);
                        }}
                      >
                        <Glyph name="select" />
                        Выбрать сообщения
                      </button>
                      {selectedGroup ? <button
                        type="button"
                        role="menuitem"
                        className="danger"
                        onClick={() => {
                          setShowConversationActions(false);
                          setLeaveGroupId(selectedGroup.id);
                        }}
                      >
                        <Glyph name="logout" />
                        Покинуть группу
                      </button> : <button
                        type="button"
                        role="menuitem"
                        className="danger"
                        onClick={() => {
                          setShowConversationActions(false);
                          setDialogDeleteStage("choice");
                        }}
                      >
                        <Glyph name="trash" />
                        Удалить диалог
                      </button>}
                    </div> : null}
                  </div>
                </div>
              )}
            </header>
            <div className="message-history">
            <div className="message-stream" ref={messageStreamRef}>
              <div className="message-stream-content">
              {conversation.length === 0 && <div className="conversation-empty"><div className="tiny-device"><span>160 × 80</span><i /></div><h2>Начните разговор</h2><p>Напишите сообщение или прикрепите файл.</p></div>}
              {conversationDays.map((day) => <section className="message-day" data-message-day={day.day} key={day.key}>
              <MessageDateSeparator value={day.value} today={today} />
              {day.items.map(({ message, index, answer: isAnswer }) => {
                const outgoing = message.fromUserId === user.id;
                const previous = conversation[index - 1];
                const previousDate = previous && isDirectMessage(previous) && previous.answer
                  ? previous.answer.answeredAt : previous?.sentAt;
                const startsDay = !previousDate || localDateKey(previousDate) !== localDateKey(message.sentAt);
                // A choice answer is rendered as a separate bubble after its
                // question, so it can interrupt a run by the original sender.
                const previousSenderId = previous && isDirectMessage(previous) && previous.answer
                  ? previous.toUserId : previous?.fromUserId;
                const showSender = !outgoing && (startsDay || previousSenderId !== message.fromUserId);
                const selected = selectedMessageIds?.includes(message.id) ?? false;
                const localSend = message.queuedAt !== undefined ? message.localState : undefined;
                const selectionMode = selectedMessageIds !== null && !localSend;
                const toggleSelection = () => toggleMessageSelection(message.id);
                const direct = isDirectMessage(message) ? message : null;
                const replyAlias = message.reply?.available && senderAliases.get(message.reply.id);
                if (isAnswer) return direct && selectedPeer ? <AnswerBubble key={`${message.id}:answer`} message={direct} currentUserId={user.id} currentUserName={user.name} peerName={selectedPeer.name} selectionMode={selectionMode} selected={selected} onToggle={toggleSelection} /> : null;
                const plainText = !direct || direct.kind === "text";
                const reactionsByEmoji = reactionGroups.get(message.id);
                const singleImage = !localSend && message.attachments?.filter(file => file.preview === "image").length === 1;
                const status = outgoing && (localSend
                  ? <MessageSendStatus state={localSend} queuedAt={message.queuedAt!} onRetry={() => handleFailedSend(message.id, "retry")} />
                  : message.localState ? <span className="message-local-state">{message.localState === "failed" ? "Не отправлено" : "В очереди"}</span>
                  : <StatusTicks status={message.status} />);
                const metadata = <>{message.editedAt ? <span className="edited-mark" role="img" aria-label="Изменено" data-tooltip="Изменено"><Glyph name="edit" /></span> : null}<time>{formatTime(message.sentAt)}</time>{status}</>;
                const messageMeta = <span className="inline-message-meta">{metadata}</span>;
                return <article key={message.id}
                    data-message-id={message.id}
                    data-message-date={message.sentAt}
                    className={`message-row ${outgoing ? "outgoing" : "incoming"} ${selectionMode ? "message-selectable" : ""} ${selected ? "message-selected" : ""}`}
                    role={selectionMode ? "button" : undefined}
                    tabIndex={selectionMode ? 0 : undefined}
                    onClick={selectionMode ? toggleSelection : undefined}
                    onContextMenu={selectedMessageIds !== null || localSend === "queued" ? undefined : (event) => {
                      const target = event.target as HTMLElement;
                      if (target.closest("a") || (target.closest(".message-text") && window.matchMedia("(hover: none), (any-pointer: coarse)").matches)) return;
                      event.preventDefault();
                      openMessageMenu(message.id, event.currentTarget.querySelector(".message-bubble") as HTMLElement);
                    }}
                    onPointerDown={selectedMessageIds !== null || localSend === "queued" ? undefined : (event) => {
                      if (event.pointerType === "mouse" || (event.target as HTMLElement).closest("button, a, .message-text")) return;
                      const bubble = event.currentTarget.querySelector(".message-bubble") as HTMLElement;
                      cancelLongPress();
                      longPressRef.current = {
                        x: event.clientX,
                        y: event.clientY,
                        timer: window.setTimeout(() => { longPressRef.current = null; openMessageMenu(message.id, bubble); }, 450),
                      };
                    }}
                    onPointerMove={(event) => {
                      const press = longPressRef.current;
                      if (!press) return;
                      // A scroll of the stream starts as a press; let it win.
                      if (Math.abs(event.clientX - press.x) > 8 || Math.abs(event.clientY - press.y) > 8) cancelLongPress();
                    }}
                    onPointerUp={cancelLongPress}
                    onPointerCancel={cancelLongPress}
                    onKeyDown={selectionMode ? (event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        toggleSelection();
                      }
                    } : undefined}
                  >
                    <div className="message-bubble">
                      {selectedMessageIds === null && localSend !== "queued" ? <button
                        type="button"
                        className="message-reaction-trigger"
                        aria-label={localSend ? "Действия с отправкой" : "Реакции и действия"}
                        data-tooltip={localSend ? "Действия с отправкой" : "Реакции и действия"}
                        aria-haspopup="menu"
                        aria-expanded={messageMenu?.id === message.id}
                        onClick={(event) => openMessageMenu(message.id, event.currentTarget.closest(".message-bubble") as HTMLElement, event.currentTarget)}
                      ><Glyph name={localSend ? "more" : "smile"} /></button> : null}
                      {selectionMode ? <span className="message-selection-mark">{selected && <Glyph name="check" />}</span> : null}
                      {showSender && <span className="message-sender">{aliases.get(message.fromUserId) || message.senderName}</span>}
                      {message.replyToId && <ReplyPreview reply={replyAlias && message.reply ? { ...message.reply, senderName: replyAlias } : message.reply} disabled={selectionMode} onOpen={() => {
                        const id = message.replyToId!;
                        const quote = message.reply?.quoteStart !== undefined && message.reply.text
                          ? { id, text: message.reply.text, quoteStart: message.reply.quoteStart } : undefined;
                        const nonce = ++notificationNonce.current;
                        if (conversation.some(item => item.id === id)) {
                          setFocusedNotification({ chat: chatKey(selectedEntry.ref), id, nonce, quote });
                        } else setPendingNotification({ messageId: id, accountId: user.id, chat: selectedEntry.ref, nonce, quote });
                      }} />}
                      {localSend ? message.attachments?.map(file => <div className="message-pending-file" key={file.id}>{file.originalName}</div>) : message.attachments?.length ? (
                        <MessageAttachments userId={user.id} attachments={message.attachments} request={request} disabled={selectionMode} meta={messageMeta} />
                      ) : null}
                      {message.text || !singleImage ? <p data-quotable={!localSend && !selectionMode ? "" : undefined}><MessageText text={message.text} disabled={selectionMode} />{plainText && !singleImage ? messageMeta : null}</p> : null}
                      {direct ? <QuestionOptions message={direct} outgoing={outgoing} selectionMode={selectionMode} onAnswer={answer} /> : null}
                      {!plainText && !singleImage ? <footer>{metadata}</footer> : null}
                      {reactionsByEmoji ? <div className="message-reactions" aria-label="Реакции на сообщение">
                        {[...reactionsByEmoji].map(([emoji, authors]) => {
                          const label = reactionLabel(emoji);
                          const own = authors.includes(user.id);
                          return <button
                            key={emoji}
                            type="button"
                            className={`message-reaction ${own ? "own" : ""}`}
                            aria-pressed={own}
                            aria-label={`${label}: ${authors.length}. ${own ? "Снять реакцию" : "Отправить реакцию"}`}
                            disabled={selectionMode || reactingMessageIds.includes(message.id)}
                            onClick={() => void reactToMessage(message, emoji)}
                          ><Emoji value={emoji} decorative />
                            {authors.length > MAX_INLINE_REACTION_AVATARS ? <span>{authors.length}</span> : <span className="reaction-avatar-stack" aria-hidden="true">
                              {authors.map((id) => <Avatar key={id} className="contact-avatar" {...reactionAuthor(id)} />)}
                            </span>}
                          </button>;
                        })}
                      </div> : null}
                    </div>
                  </article>;
              })}
              </section>)}
              </div>
            </div>
            <MessageDatePinning streamRef={messageStreamRef} scope={chatKey(selectedEntry.ref)} />
            </div>
            {!messageMenu && selectedMessageIds === null && <QuoteAction key={chatKey(selectedEntry.ref)} stream={messageStreamRef} onQuote={quote => startReply(quote.id, quote)} />}
            {messageMenu && menuMessage ? (() => {
              const target = menuMessage;
              if (target.localState && target.queuedAt !== undefined) return target.localState === "failed" ? (
                <div ref={messageMenuRef} className="conversation-actions-popover message-menu" style={messageMenu.style}
                  role="menu" aria-label="Действия с отправкой" onPointerDown={(event) => event.stopPropagation()}>
                  <button type="button" role="menuitem" onClick={() => handleFailedSend(target.id, "retry")}><Glyph name="retry" />Повторить отправку</button>
                  <button type="button" role="menuitem" className="danger" onClick={() => handleFailedSend(target.id, "cancel")}><Glyph name="close" />Отменить отправку</button>
                </div>
              ) : null;
              const editable = target.fromUserId === user.id && (!isDirectMessage(target) || target.kind === "text");
              return <div
                ref={messageMenuRef}
                className="conversation-actions-popover message-menu"
                style={messageMenu.style}
                role="menu"
                aria-label="Действия с сообщением"
                onPointerDown={(event) => event.stopPropagation()}
                onKeyDown={(event) => {
                  if (event.key === "Tab") {
                    setMessageMenu(null);
                    messageMenuTriggerRef.current?.focus();
                    return;
                  }
                  const keys = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"];
                  if (!keys.includes(event.key)) return;
                  const authorList = event.currentTarget.querySelector(".reaction-details-list");
                  if (event.target === authorList && ["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
                  event.preventDefault();
                  const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled, [hidden] *), .reaction-details-list"));
                  const index = controls.indexOf(document.activeElement as HTMLElement);
                  const backwards = event.key === "ArrowLeft" || event.key === "ArrowUp";
                  const next = event.key === "Home" ? 0 : event.key === "End" ? controls.length - 1
                    : (index + (backwards ? -1 : 1) + controls.length) % controls.length;
                  controls[next]?.focus();
                }}
              >
                <ReactionPicker
                  key={target.id}
                  ownEmoji={target.reactions.find((reaction) => reaction.userId === user.id)?.emoji}
                  disabled={reactingMessageIds.includes(target.id)}
                  onSelect={(emoji) => void reactToMessage(target, emoji)}
                />
                {target.reactions.length > 0 && <ul className="reaction-details-list" role="list" aria-label="Кто отреагировал" tabIndex={0}>
                  {target.reactions.map(({ userId, emoji }) => {
                    const author = reactionAuthor(userId);
                    const detail = userId === user.id ? "Вы" : author.nickname && `@${author.nickname}`;
                    return <li key={userId}>
                      <Avatar className="contact-avatar" {...author} />
                      <span className="reaction-details-person"><strong>{author.name}</strong>{detail && <small>{detail}</small>}</span>
                      <span className="reaction-details-emoji" role="img" aria-label={reactionLabel(emoji)}><Emoji value={emoji} decorative /></span>
                    </li>;
                  })}
                </ul>}
                {messageMenu.quote && <button type="button" role="menuitem" onClick={() => startReply(target.id, messageMenu.quote)}><QuoteIcon />Цитировать</button>}
                <button type="button" role="menuitem" onClick={() => startReply(target.id)}><Glyph name="reply" />Ответить</button>
                <button type="button" role="menuitem" onClick={() => {
                  setMessageMenu(null);
                  void navigator.clipboard.writeText(messageMenu.quote?.text || target.text)
                    .then(() => setNotice("Текст скопирован"))
                    .catch(() => setNotice("Не удалось скопировать"));
                }}>
                  <Glyph name="copy" />
                  Скопировать
                </button>
                {editable ? <button type="button" role="menuitem" onClick={() => { setMessageMenu(null); setSelectedMessageIds(null); setEditingMessage(target); }}>
                  <Glyph name="edit" />
                  Изменить
                </button> : null}
                <button type="button" role="menuitem" className="danger" onClick={() => { setMessageMenu(null); setMessageDeleteIds([target.id]); }}>
                  <Glyph name="trash" />
                  Удалить
                </button>
              </div>;
            })() : null}
          </ConversationPanel>
        ) : (
          <section className="conversation-panel">
            <div className="no-conversation"><span className="brand-mark big">tm</span><h2>Ваши сообщения</h2><p>Выберите диалог или добавьте контакт.</p></div>
          </section>
        )}
      </div>

      <VoiceExperienceUi voice={voice} />
      {installHelp}

      {contactForm && <ContactDialog initial={contactForm} contacts={contacts} busy={busy} request={request} onClose={() => setContactForm(null)} onSubmit={addContact} onRemove={removeContact} />}
      {showGroupForm && <GroupDialog busy={busy} request={request} contacts={contacts} onClose={() => setShowGroupForm(false)} onSubmit={createGroup} />}
      {membersGroup && <GroupMembersDialog
        group={membersGroup}
        userId={user.id}
        request={request}
        contacts={contacts}
        setNotice={setNotice}
        onChanged={async () => { await refreshState(); }}
        onLeave={() => setLeaveGroupId(membersGroup.id)}
        onClose={() => setMembersGroupId(null)}
      />}
      {leaveGroupId && <ActionDialog
        title="Покинуть группу?"
        description={(groups.find((group) => group.id === leaveGroupId)?.members.length ?? 0) <= 1
          ? "Вы последний участник: группа и вся её переписка будут удалены.\nЭто действие нельзя будет отменить."
          : "Вы перестанете получать сообщения этой группы. Переписка останется у остальных участников."}
        actions={[
          { label: "Покинуть группу", kind: "danger-outline", icon: "logout", onClick: () => { void leaveGroup(); } },
        ]}
        busy={busy}
        illustration={deleteDialogIllustration}
        illustrationAlt="Ёжик убирает диалог в архив"
        onClose={() => setLeaveGroupId(null)}
      />}
      {showSettings && <SettingsDialog
        embedded={embedded}
        user={user}
        token={token}
        request={request}
        onUser={setUser}
        onToken={(value) => { restoreAttemptRef.current++; activeTokenRef.current = value; window.localStorage.setItem(TOKEN_KEY, value); setToken(value); void cacheProfile(value,user).catch(()=>{}); }}
        onLogout={logout}
        onClose={() => setShowSettings(false)}
        setNotice={setNotice}
        pushState={pushState}
        pushBusy={pushBusy}
        onEnablePush={enablePushNotifications}
        onCheckPush={checkPushPermission}
        onTestPush={sendTestPush}
        pushTestFeedback={pushTestFeedback}
        onDisablePush={() => disablePushNotifications()}
        appInstalled={appInstalled}
        canInstall={Boolean(installPrompt)}
        onInstall={installApplication}
        theme={themePreference}
        onTheme={chooseTheme}
        messageSoundEnabled={messageSoundEnabled}
        onMessageSound={chooseMessageSound}
        onPreviewMessageSound={previewMessageSound}
      />}
      {showRateLimit && <RateLimitDialog onClose={() => setShowRateLimit(false)} />}
      {messageDeleteIds && <ActionDialog
        title={messageDeleteIds.length === 1 ? "Удалить сообщение" : "Удалить сообщения"}
        description={`${messageDeleteIds.length === 1
          ? "Выберите, у кого исчезнет выбранное сообщение."
          : "Выберите, у кого исчезнут выбранные сообщения."}\nЭто действие нельзя будет отменить.`}
        actions={[
          { label: "Удалить только у меня", kind: "danger-outline", onClick: () => { void deleteMessages("me"); } },
          ...(deleteForEveryoneAllowed ? [{
            label: selectedChat?.kind === "group" ? "Удалить у всех участников" : "Удалить у меня и у собеседника",
            kind: "danger-outline" as const,
            onClick: () => { void deleteMessages("everyone"); },
          }] : []),
        ]}
        busy={busy}
        illustration={deleteMessagesIllustration}
        illustrationAlt="Лис удаляет выбранные сообщения"
        onClose={() => setMessageDeleteIds(null)}
      />}
      {dialogDeleteStage === "choice" && <ActionDialog
        title="Удалить диалог?"
        description="Можно убрать диалог из списка, сохранив сообщения, или перейти к удалению всей истории."
        actions={[
          { label: "Отправить в архив", kind: "secondary", icon: "archive", onClick: () => { void deleteConversation("hide"); } },
          { label: "Удалить историю", kind: "danger-outline", onClick: () => setDialogDeleteStage("history") },
        ]}
        busy={busy}
        illustration={deleteDialogIllustration}
        illustrationAlt="Ёжик убирает диалог в архив"
        onClose={() => setDialogDeleteStage(null)}
      />}
      {dialogDeleteStage === "history" && <ActionDialog
        title="Удалить историю?"
        description={"Все сообщения в этом диалоге исчезнут. Выберите, удалить их только у вас или у обоих участников чата.\nЭто действие нельзя будет отменить."}
        actions={[
          { label: "Удалить только у меня", kind: "danger-outline", onClick: () => { void deleteConversation("delete_history", "me"); } },
          { label: "Удалить у меня и у собеседника", kind: "danger-outline", onClick: () => { void deleteConversation("delete_history", "everyone"); } },
        ]}
        busy={busy}
        illustration={deleteHistoryIllustration}
        illustrationAlt="Слон удаляет историю сообщений"
        onClose={() => setDialogDeleteStage(null)}
      />}
      <ToastStack notices={notices} onDismiss={dismissNotice} />
    </main>
    </EmojiProvider>
  );
}

async function tearDownServiceWorker() {
  let removed = false;
  if ("serviceWorker" in navigator) {
    const registrations = await navigator.serviceWorker.getRegistrations();
    await Promise.all(registrations.map((registration) => registration.unregister()));
    removed = registrations.length > 0;
  }
  if ("caches" in window) {
    const keys = await caches.keys();
    await Promise.all(keys.map((key) => caches.delete(key)));
    removed = removed || keys.length > 0;
  }
  return removed;
}

async function readServiceWorkerVersion() {
  if (!("serviceWorker" in navigator)) return "не поддерживается";
  const registration = await navigator.serviceWorker.getRegistration();
  const worker = navigator.serviceWorker.controller || registration?.active;
  if (!worker) return "не активен";

  const channel = new MessageChannel();
  const answered = new Promise<string>((resolve) => {
    channel.port1.onmessage = (event) => resolve(String(event.data?.version || "неизвестна"));
  });
  worker.postMessage({ type: "version" }, [channel.port2]);
  return Promise.race([
    answered,
    new Promise<string>((resolve) => { window.setTimeout(() => resolve("не отвечает"), 1500); }),
  ]);
}

type Notice = { id: number; text: string };

const NOTICE_TIMEOUT_MS = 4500;

function ToastStack({ notices, onDismiss }: { notices: Notice[]; onDismiss: (id: number) => void }) {
  const stackRef = useRef<HTMLDivElement>(null);
  const [paused, setPaused] = useState(false);

  // The delete dialogs are native <dialog>s opened with showModal(), so they sit
  // in the top layer where no z-index can reach them. A popover joins that layer.
  useEffect(() => {
    const stack = stackRef.current;
    if (!stack || typeof stack.showPopover !== "function") return;
    const open = stack.matches(":popover-open");
    if (notices.length && !open) stack.showPopover();
    if (!notices.length && open) stack.hidePopover();
  }, [notices.length]);

  useEffect(() => {
    if (paused || notices.length === 0) return;
    const oldest = notices[0].id;
    const timer = window.setTimeout(() => onDismiss(oldest), NOTICE_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [paused, notices, onDismiss]);

  return (
    <div
      ref={stackRef}
      popover="manual"
      className="toast-stack"
      role="status"
      aria-live="polite"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocusCapture={() => setPaused(true)}
      onBlurCapture={() => setPaused(false)}
    >
      {notices.map((item) => (
        <div key={item.id} className="toast">
          <span>{item.text}</span>
          <button type="button" className="toast-close" onClick={() => onDismiss(item.id)} aria-label="Закрыть уведомление">
            <Glyph name="close" />
          </button>
        </div>
      ))}
    </div>
  );
}

function SessionRestoreError() {
  return (
    <main className="fatal-error">
      <section className="fatal-card">
        <span className="brand-mark big">tm</span>
        <h1>Сервер временно недоступен</h1>
        <p>Сохранённый токен не удалён. Проверьте соединение и попробуйте ещё раз.</p>
        <ApiChannelSelector /><button type="button" className="primary-button wide" onClick={() => window.location.reload()}>Повторить</button>
      </section>
    </main>
  );
}

function LoadingScreen() {
  const [swVersion, setSwVersion] = useState("проверяем...");
  const [resetting, setResetting] = useState(false);

  useEffect(() => {
    let active = true;
    readServiceWorkerVersion()
      .then((version) => { if (active) setSwVersion(version); })
      .catch(() => { if (active) setSwVersion("ошибка проверки"); });
    return () => { active = false; };
  }, []);

  const resetServiceWorker = async () => {
    setResetting(true);
    try {
      await tearDownServiceWorker();
    } finally {
      window.location.reload();
    }
  };

  return (
    <main className="loading-screen">
      <span className="brand-mark big pulse">tm</span>
      <p>Загрузка...</p>
      <footer className="loading-footer">
        <div className="loading-diagnostics">
          <span>Версия: <span className="loading-mono loading-version">{process.env.NEXT_PUBLIC_APP_VERSION || "неизвестна"}</span></span>
          <span className="loading-mono">{swVersion}</span>
        </div>
        <button type="button" className="loading-reset" disabled={resetting} onClick={() => { void resetServiceWorker(); }}>
          {resetting ? "Обновляем..." : "Обновить service worker"}
        </button>
      </footer>
    </main>
  );
}

function WelcomeScreen({ busy, signInAgain, notice, sharedLabel, onRegister, onLogin, appInstalled, onInstall }: { busy: boolean; signInAgain: string; notice: string; sharedLabel: string; onRegister: (name: string, nickname: string) => void; onLogin: (token: string) => void; appInstalled: boolean; onInstall: () => Promise<void> }) {
  const [mode, setMode] = useState<"new" | "login">(signInAgain ? "login" : "new");
  const [name, setName] = useState("");
  const [nickname, setNickname] = useState("");
  const [loginToken, setLoginToken] = useState("");
  const [suggestion, setSuggestion] = useState<string>(animalNames[0]);
  const registrationName = cleanString(name) || suggestion;
  const avatarUrl = useMemo(() => animalProfileByName(registrationName)?.avatarUrl, [registrationName]);

  useEffect(() => {
    setSuggestion(randomAnimalName());
  }, []);

  function generateName() {
    const generated = randomAnimalName(registrationName);
    setSuggestion(generated);
    setName(generated);
  }

  return <main className="welcome-shell">
    <section className="welcome-copy">
      <div className="welcome-brand-header">
        <div className="brand light">
          <span className="brand-mark">tm</span>
          <div className="brand-copy">
            <span className="brand-title">Tiny Messenger <small className="brand-version" aria-label={`Версия ${process.env.NEXT_PUBLIC_APP_VERSION}`}>v{process.env.NEXT_PUBLIC_APP_VERSION}</small></span>
            {!appInstalled ? <button type="button" className="install-app-button install-app-text" onClick={() => { void onInstall(); }}><Glyph name="install" /> Установить как приложение</button> : null}
          </div>
        </div>
      </div>
      <div className="welcome-hero">
        <h1>Общение<br />начинается<br />здесь</h1>
        <p>Добавляйте друзей, пишите сообщения и оставайтесь на связи.</p>
      </div>
    </section>
    <section className="welcome-card">
      <div className="mode-tabs"><button className={mode === "new" ? "active" : ""} onClick={() => setMode("new")}>Регистрация</button><button className={mode === "login" ? "active" : ""} onClick={() => setMode("login")}>Вход</button></div>
      {sharedLabel ? <div className="shared-link-invite"><Glyph name="user" /><span><strong>{sharedLabel}</strong> приглашает вас в диалог. После входа чат откроется автоматически.</span></div> : null}
      {mode === "new" ? (
        <form onSubmit={(event) => { event.preventDefault(); void onRegister(registrationName, nickname); }}>
          <h2>Как вас представить?</h2>
          <p className="form-hint">Если имя оставить пустым, мы придумаем его сами</p>
          <div className="field-label welcome-name-field">
            <div className="field-label-row">
              <label htmlFor="welcome-name">Имя</label>
              <button className="generate-name-button" type="button" onClick={generateName}>
                <Glyph name="refresh" /> Другое имя
              </button>
            </div>
            <Avatar className="avatar" name={registrationName} avatarUrl={avatarUrl} />
            <input id="welcome-name" autoFocus value={name} onChange={(event) => setName(limitCharacters(event.target.value, LIMITS.name))} placeholder={suggestion} />
          </div>
          <div className="character-count">{Array.from(name).length} / {LIMITS.name}</div>
          <label className="field-label">Ник <span className="optional-label">необязательно</span>
            <input value={nickname} maxLength={LIMITS.nickname} pattern="[a-z0-9_.-]+" autoCapitalize="none" autoComplete="off" spellCheck={false} onChange={(event) => setNickname(event.target.value.toLowerCase())} />
          </label>
          <p className="input-hint">По нику вас будет проще найти</p>
          <button className="primary-button wide" disabled={busy}>{busy ? "Регистрируем…" : "Зарегистрироваться"}</button>
        </form>
      ) : (
        <form onSubmit={(event) => { event.preventDefault(); void onLogin(loginToken); }}>
          <h2>Продолжите общение</h2>
          {signInAgain ? <p className="inline-error" role="alert">{signInAgain}</p> : <p className="form-hint">Введите ваш секретный токен.</p>}
          <label className="field-label">Секретный токен<input type="password" autoFocus required value={loginToken} onChange={(event) => setLoginToken(event.target.value)} placeholder="***" autoComplete="off" /></label>
          <button className="primary-button wide login-button" disabled={busy}>{busy ? "Проверяем…" : "Войти по токену"}</button>
        </form>
      )}
      {mode === "login" && <>
        <YandexAccount disabled={busy} />
        <OidcAccount disabled={busy} />
      </>}
      <ApiChannelSelector collapsible />
      {notice && <p className="inline-error">{notice}</p>}
    </section>
  </main>;
}

function ConversationPanel({ children, chat, request, busy, sendCooldownSeconds, allowChoice, onSend, reply, onCancelReply, editing, onEdit, onCancelEdit }: {
  children: React.ReactNode;
  chat: ChatRef;
  request: AttachmentRequest;
  busy: boolean;
  sendCooldownSeconds: number;
  allowChoice: boolean;
  onSend: (input: SendInput) => Promise<void>;
  reply: MessageReply | null;
  onCancelReply: () => void;
  editing: EditingMessage | null;
  onEdit: (text: string, changes: AttachmentChanges | undefined, onSaved: () => void) => Promise<void>;
  onCancelEdit: () => void;
}) {
  const draft = useAttachmentDraft(chat, request);
  const editDraft = useAttachmentDraft(chat, request, editing);
  const activeDraft = editing ? editDraft : draft;
  const replyRef = useRef(reply);
  replyRef.current = reply;
  const [limits, setLimits] = useState<AttachmentLimits | null>(null);
  const submitting = useRef(false);
  const sendAttempt = useRef<{ fingerprint: string; id: string; sentAt: string } | null>(null);
  const currentChat = useRef(chatKey(chat));
  currentChat.current = chatKey(chat);
  useEffect(() => {
    const controller = new AbortController();
    void request<{ limits: AttachmentLimits }>("/api/attachments/config", { signal: controller.signal })
      .then((data) => { if (!controller.signal.aborted) setLimits(data.limits); }).catch(() => {});
    return () => controller.abort();
  }, [request]);
  const [text, setText] = useState("");
  const formatting = useComposerFormat(text, setText, Boolean(editing));
  const focusEditor = formatting.focus;
  useEffect(() => { if (reply?.id) focusEditor(); }, [reply?.id, reply?.quoteStart, reply?.text, focusEditor]);
  const [kind, setKind] = useState<"text" | "choice">("text");
  const [left, setLeft] = useState("Да");
  const [right, setRight] = useState("Нет");
  const draftRef = useRef<string | null>(null);
  const latestTextRef = useRef(text);
  // Not inside the setText updater: React calls updaters twice in development,
  // and the second pass would park the message text as if it were the draft.
  useEffect(() => { latestTextRef.current = text; }, [text]);
  // Questions are a two-button device affordance; a group has no such target.
  useEffect(() => { if (!allowChoice) setKind("text"); }, [allowChoice]);

  // Entering edit mode borrows the composer, so park the draft and hand it back
  // when the edit is finished or dropped.
  useEffect(() => {
    if (editing) {
      draftRef.current ??= latestTextRef.current;
      setText(editing.text);
      setKind("text");
    } else if (draftRef.current !== null) {
      setText(draftRef.current);
      draftRef.current = null;
    }
  }, [editing]);

  const cooling = !editing && sendCooldownSeconds > 0;
  const blocked = busy || cooling || activeDraft.blocked || (!text.trim() && !activeDraft.fileCount);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const canAttach = !busy && limits?.enabled;

  function dragFiles(event: DragEvent<HTMLElement>) {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = canAttach ? "copy" : "none";
    setDraggingFiles(true);
  }

  function dropFiles(event: DragEvent<HTMLElement>) {
    setDraggingFiles(false);
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    if (!canAttach) return;
    activeDraft.select(Array.from(event.dataTransfer.files), limits, "media");
  }

  function pasteFiles(event: ClipboardEvent<HTMLDivElement>) {
    if (!canAttach || !event.clipboardData) return;
    const files = clipboardFiles(event.clipboardData);
    if (!files.length) return;
    event.preventDefault();
    event.stopPropagation();
    activeDraft.select(files, limits, "media");
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (submitting.current || blocked) return;
    if (editing) {
      const filesChanged = editDraft.files.length || editDraft.removed.length;
      if (text.trim() === editing.text && !filesChanged) { onCancelEdit(); return; }
      const changes: AttachmentChanges = { attachmentReplacements: {}, addedAttachmentIds: [] };
      for (const id of editDraft.removed) changes.attachmentReplacements[id] = null;
      for (const file of editDraft.files) {
        if (!file.id) return;
        if (file.replaces) changes.attachmentReplacements[file.replaces] = file.id;
        else changes.addedAttachmentIds.push(file.id);
      }
      submitting.current = true;
      try { await onEdit(text, filesChanged ? changes : undefined, editDraft.clearSent); }
      catch { /* Keep the edited attachments available for retry. */ }
      finally { submitting.current = false; }
      return;
    }
    submitting.current = true;
    try {
      const fingerprint = JSON.stringify({ chat, text, kind, left, right, files: draft.ids, replyToId: reply?.id,
        quote: reply?.quoteStart !== undefined ? [reply.quoteStart, reply.text] : undefined });
      if (sendAttempt.current?.fingerprint !== fingerprint) sendAttempt.current = { fingerprint, id: crypto.randomUUID(), sentAt: new Date().toISOString() };
      const scope = chatKey(chat);
      const replyingTo = reply?.id;
      const attachments = draft.files.flatMap(({ id, file, state }) => state === "ready" && id ? [{
        id, originalName: file.name, size: file.size, contentType: file.type, preview: attachmentPreview(file.type),
      }] : []);
      await onSend({ text, kind, left, right, attachments, clientRequestId: sendAttempt.current.id, clientSentAt: sendAttempt.current.sentAt, reply: reply ?? undefined });
      if (currentChat.current === scope && replyRef.current?.id === replyingTo) onCancelReply();
      if (currentChat.current === scope) { formatting.close(); setText(""); setKind("text"); draft.clearSent(); sendAttempt.current = null; }
    } catch { /* The parent displays the local storage error. */ }
    finally { submitting.current = false; }
  }
  const composer = <form className="composer" onSubmit={submit}>
    {!editing && reply ? <div className="editing-banner reply-banner">
      {reply.quoteStart !== undefined ? <QuoteIcon /> : <Glyph name="reply" />}
      <div className="editing-copy">
        <strong><span className="reply-label">{reply.quoteStart !== undefined ? "Цитата" : "Ответ"}{reply.available && " · "}</span>{reply.senderName}</strong>
        <small>{reply.available ? <EmojiText text={reply.text ?? ""} /> : "Сообщение удалено или недоступно"}</small>
      </div>
      <button type="button" className="small-icon-button" onClick={onCancelReply} aria-label="Отменить ответ"><Glyph name="close" /></button>
    </div> : null}
    {editing ? (
      <div className="editing-banner">
        <Glyph name="edit" />
        <div className="editing-copy"><strong>Изменение сообщения</strong></div>
        {editDraft.removed.length > 0 && <button type="button" className="restore-attachment" onClick={editDraft.restoreLast}
          disabled={busy || Boolean(limits && editDraft.fileCount >= limits.maxFilesPerMessage)}>Вернуть вложение</button>}
        <button type="button" className="small-icon-button" disabled={busy} onClick={onCancelEdit} aria-label="Отменить изменение" data-tooltip="Отменить"><Glyph name="close" /></button>
      </div>
    ) : kind === "choice" ? (
      <div className="composer-poll-heading"><strong>Опрос</strong><span>Два варианта ответа</span><button type="button" className="small-icon-button" aria-label="Отменить опрос" onClick={() => setKind("text")}><Glyph name="close" /></button></div>
    ) : null}
    {formatting.panel}
    <div className="composer-line">
      <ComposerTools key={`${chatKey(chat)}:${Boolean(editing)}`} limits={limits} fileCount={activeDraft.fileCount} disabled={busy} editing={Boolean(editing)} allowChoice={allowChoice} onFiles={(files, mode) => { if (limits) activeDraft.select(files, limits, mode); }} onPoll={() => { setKind("choice"); focusEditor(); }} onEmoji={formatting.insertEmoji} />
      {formatting.toggle}
      <div ref={formatting.host} className="message-editor" data-empty={!text} onPasteCapture={pasteFiles} onKeyDownCapture={event => {
        if (event.nativeEvent.isComposing) return;
        formatting.shortcut(event);
        if (event.defaultPrevented) { event.stopPropagation(); return; }
        if (event.key === "Escape" && (editing || reply)) {
          event.preventDefault();
          if (!editing) onCancelReply();
          else if (!busy) onCancelEdit();
        }
        if (event.key === "Enter" && !event.shiftKey) {
          event.preventDefault();
          event.stopPropagation();
          event.currentTarget.closest("form")?.requestSubmit();
        }
      }} data-placeholder={editing ? "Новый текст сообщения…" : kind === "choice" ? "Задайте вопрос…" : "Сообщение…"} />
      <button className={`send-button ${cooling ? "cooldown" : ""}`} disabled={blocked} aria-label={editing ? "Сохранить изменение" : cooling ? `Отправка будет доступна через ${sendCooldownSeconds} с` : "Отправить"} data-tooltip={editing ? "Сохранить" : cooling ? "Слишком быстро" : "Отправить"}>{editing ? <Glyph name="check" /> : cooling ? <span className="send-countdown" aria-hidden="true">{sendCooldownSeconds}</span> : <Glyph name="send" />}</button>
    </div>
    <AttachmentDrafts key={editing?.id ?? "compose"} draft={activeDraft} disabled={busy}
      editing={editing ? { userId: editing.fromUserId, request, limits } : undefined} />
    {!editing && kind === "choice" && <div className="option-fields"><label><span>Вариант 1 <small>{Array.from(left).length}/{LIMITS.option}</small></span><input required value={left} maxLength={LIMITS.option} onChange={(event) => setLeft(event.target.value)} /></label><label><span>Вариант 2 <small>{Array.from(right).length}/{LIMITS.option}</small></span><input required value={right} maxLength={LIMITS.option} onChange={(event) => setRight(event.target.value)} /></label></div>}
  </form>;

  return <section
    className="conversation-panel"
    onDragEnter={dragFiles}
    onDragOver={dragFiles}
    onDragLeave={(event) => {
      if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
      setDraggingFiles(false);
    }}
    onDrop={dropFiles}
  >
    {children}
    {composer}
    {draggingFiles && canAttach ? <div className="conversation-drop-hint">
      <span>{activeDraft.fileCount >= limits.maxFilesPerMessage ? "Достигнут лимит вложений" : "Отпустите файлы, чтобы прикрепить"}</span>
    </div> : null}
  </section>;
}

function contactProfile(contact: PublicContact): PublicUser {
  return contact.alias ? { ...contact.user, name: contact.alias } : contact.user;
}

function ContactDialog({ initial, contacts, busy, request, onClose, onSubmit, onRemove }: {
  initial: Peer | "search";
  contacts: PublicContact[];
  busy: boolean;
  request: <T>(path: string, init?: RequestInit) => Promise<T>;
  onClose: () => void;
  onSubmit: (id: string, alias: string) => void;
  onRemove: (id: string) => void;
}) {
  const [candidate, setCandidate] = useState<Peer | PublicUser | null>(initial === "search" ? null : initial);
  const [confirmRemoval, setConfirmRemoval] = useState(false);
  const [value, setValue] = useState("");
  const [results, setResults] = useState<PublicUser[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const query = value.trim();

  useEffect(() => {
    if (candidate) return;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => {
      setSearching(true);
      setSearchError("");
      void request<{ users: PublicUser[] }>(
        `/api/users?query=${encodeURIComponent(query)}`,
        { signal: controller.signal },
      )
        .then((data) => setResults(data.users))
        .catch((error: Error) => {
          if (error.name !== "AbortError") {
            setResults([]);
            setSearchError(error.message);
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) setSearching(false);
        });
    }, query ? 300 : 0);

    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [candidate, query, request]);

  if (candidate) {
    const existing = contacts.find(contact => contact.userId === candidate.id);
    const profile = existing?.user ?? candidate;
    const removing = confirmRemoval && !!existing;
    return <div className="modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget && !busy) onClose(); }}>
      <form className="modal-card contact-name-card" role="dialog" aria-modal="true" aria-labelledby="contact-name-title"
        onSubmit={event => {
          event.preventDefault();
          if (!busy && !removing) onSubmit(profile.id, String(new FormData(event.currentTarget).get("alias") ?? "").trim());
        }}>
        <div className="modal-header">
          {!removing && initial === "search" && <button type="button" className="modal-back" aria-label="Назад к поиску" disabled={busy} onClick={() => setCandidate(null)}><Glyph name="back" /></button>}
          <h2 id="contact-name-title">{removing ? "Удалить из контактов?" : existing ? "Редактировать контакт" : "Добавить в контакты"}</h2>
          <button type="button" className="modal-close" disabled={busy} onClick={onClose} aria-label="Закрыть"><Glyph name="close" /></button>
        </div>
        <div className="contact-identity">
          <Avatar name={profile.name} avatarUrl={profile.avatarUrl} avatarBackground={profile.avatarBackground} className="contact-search-avatar" />
          <div><strong>{profile.name}</strong><small>{profile.nickname ? "@" + profile.nickname : profile.id}</small></div>
        </div>
        <div hidden={removing}>
          <label className="field-label">Имя в моих контактах
            <input autoFocus name="alias" autoComplete="off" maxLength={LIMITS.contactAlias} defaultValue={existing?.alias || ""}
              placeholder={profile.name} aria-describedby="contact-name-hint" />
          </label>
          <p className="form-hint" id="contact-name-hint">Это имя видно только вам. Оставьте поле пустым, чтобы использовать имя из профиля.</p>
          <button type="submit" className="primary-button wide" disabled={busy}>{existing ? "Сохранить" : "Добавить в контакты"}</button>
          {existing && <button type="button" className="danger-outline-button wide" disabled={busy} onClick={() => setConfirmRemoval(true)}>
            <Glyph name="removeContact" />Удалить из контактов
          </button>}
        </div>
        {removing && <>
          <p className="form-hint">{existing.alias && `Имя «${existing.alias}» удалится. `}Переписка сохранится.</p>
          <div className="action-dialog-buttons">
            <button type="button" className="cancel-button" autoFocus disabled={busy} onClick={() => setConfirmRemoval(false)}>Отмена</button>
            <button type="button" className="danger-outline-button" disabled={busy} onClick={() => onRemove(existing.userId)}>
              <Glyph name="removeContact" />Удалить из контактов
            </button>
          </div>
        </>}
      </form>
    </div>;
  }

  return (
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <form className="modal-card contact-card" onSubmit={(event) => event.preventDefault()}>
        <div className="modal-header">
          <h2>Добавить контакт</h2>
          <button type="button" className="modal-close" onClick={onClose} aria-label="Закрыть" data-tooltip="Закрыть" data-tooltip-position="bottom"><Glyph name="close" /></button>
        </div>
        <div className="contact-search-panel">
          <label className="field-label">Поиск
            <input autoFocus value={value} autoComplete="off" spellCheck={false} onChange={(event) => setValue(limitCharacters(event.target.value, MAX_SEARCH_QUERY_LENGTH))} placeholder="Имя, @ник или UUID" />
          </label>
          <div className="contact-search-results" aria-live="polite">
            {!searching && !query && !searchError && results.length === 0 ? (
              <div className="contact-search-placeholder">
                <svg viewBox="0 0 120 72" aria-hidden="true">
                  <rect className="contact-placeholder-card back" x="15" y="14" width="48" height="42" rx="13" />
                  <circle className="contact-placeholder-avatar back" cx="39" cy="29" r="8" />
                  <path className="contact-placeholder-person back" d="M26 48c2-8 8-12 13-12s11 4 13 12" />
                  <rect className="contact-placeholder-card front" x="48" y="8" width="48" height="42" rx="13" />
                  <circle className="contact-placeholder-avatar front" cx="72" cy="23" r="8" />
                  <path className="contact-placeholder-person front" d="M59 42c2-8 8-12 13-12s11 4 13 12" />
                  <circle className="contact-placeholder-search" cx="91" cy="48" r="14" />
                  <path className="contact-placeholder-handle" d="m101 58 10 10" />
                </svg>
                <strong>Пока некого показать</strong>
                <span>Здесь появятся пользователи с ником</span>
              </div>
            ) : null}
            {searching ? <p className="contact-search-status">{query ? "Ищем пользователей…" : "Подбираем пользователей…"}</p> : null}
            {!searching && query && !searchError && results.length === 0 ? <p className="contact-search-status">Никого не нашли</p> : null}
            {searchError ? <p className="contact-search-status error">{searchError}</p> : null}
            {!searching && results.map((candidate) => (
              <button key={candidate.id} type="button" className="contact-search-result" disabled={busy} onClick={() => setCandidate(candidate)}>
                <Avatar name={candidate.name} avatarUrl={candidate.avatarUrl} avatarBackground={candidate.avatarBackground} className="contact-search-avatar" />
                <span>
                  <strong>{candidate.name}</strong>
                  <small>{candidate.nickname ? `@${candidate.nickname} · ` : ""}{candidate.id}</small>
                </span>
                <span className="contact-add-label">Выбрать</span>
              </button>
            ))}
          </div>
        </div>
      </form>
    </div>
  );
}

// Contacts are offered up front; typing switches to the server-side search the
// contact dialog uses. `exclude` hides people already picked or in the group.
function UserSearch({ request, contacts, exclude, disabled, pickLabel, onPick }: {
  request: <T>(path: string, init?: RequestInit) => Promise<T>;
  contacts: PublicUser[];
  exclude: Set<string>;
  disabled: boolean;
  pickLabel: string;
  onPick: (user: PublicUser) => void;
}) {
  const [value, setValue] = useState("");
  const [results, setResults] = useState<PublicUser[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const query = value.trim();

  useEffect(() => {
    if (!query) {
      setResults([]);
      setSearching(false);
      setSearchError("");
      return;
    }
    const controller = new AbortController();
    const timeout = window.setTimeout(() => {
      setSearching(true);
      setSearchError("");
      void request<{ users: PublicUser[] }>(
        `/api/users?query=${encodeURIComponent(query)}`,
        { signal: controller.signal },
      )
        .then((data) => setResults(data.users))
        .catch((error: Error) => {
          if (error.name !== "AbortError") {
            setResults([]);
            setSearchError(error.message);
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) setSearching(false);
        });
    }, 300);
    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [query, request]);

  const saved = new Map(contacts.map(contact => [contact.id, contact]));
  const matches = new Map(contacts.filter(contact => contact.name.toLowerCase().includes(query.toLowerCase()))
    .map(contact => [contact.id, contact]));
  if (query) for (const result of results) matches.set(result.id, saved.get(result.id) ?? result);
  const candidates = [...matches.values()].filter(candidate => !exclude.has(candidate.id));

  return (
    <div className="user-search">
      <label className="field-label">Поиск
        <input value={value} autoComplete="off" spellCheck={false} onChange={(event) => setValue(limitCharacters(event.target.value, MAX_SEARCH_QUERY_LENGTH))} placeholder="Имя, @ник или UUID" />
      </label>
      <div className="contact-search-results user-search-results" aria-live="polite">
        {searching ? <p className="contact-search-status">Ищем пользователей…</p> : null}
        {!searching && !searchError && candidates.length === 0 ? <p className="contact-search-status">{query ? "Никого не нашли" : "Здесь появятся ваши контакты"}</p> : null}
        {searchError ? <p className="contact-search-status error">{searchError}</p> : null}
        {!searching && candidates.map((candidate) => (
          <button key={candidate.id} type="button" className="contact-search-result" disabled={disabled} onClick={() => onPick(candidate)}>
            <Avatar name={candidate.name} avatarUrl={candidate.avatarUrl} avatarBackground={candidate.avatarBackground} className="contact-search-avatar" />
            <span>
              <strong>{candidate.name}</strong>
              <small>{candidate.nickname ? `@${candidate.nickname} · ` : ""}{candidate.id}</small>
            </span>
            <span className="contact-add-label">{pickLabel}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function AvatarEditor({ name, avatarUrl, avatarBackground, onAvatarUrl, onAvatarBackground, onDone, imageGroupLabel = "Готовые изображения профиля", yandexAvatarUrl }: {
  name: string;
  avatarUrl: string;
  avatarBackground: string;
  onAvatarUrl: (value: string) => void;
  onAvatarBackground: (value: string) => void;
  onDone: () => void;
  imageGroupLabel?: string;
  yandexAvatarUrl?: string;
}) {
  return <div className="settings-section avatar-editor-section">
    <div className="avatar-editor-current">
      <Avatar name={name} avatarUrl={avatarUrl.trim() || undefined} avatarBackground={avatarBackground || undefined} className="avatar avatar-editor-preview" />
      <div><strong>{name}</strong><span>Выберите изображение и фон</span></div>
    </div>
    <div className="field-label avatar-field">Изображение
      <div className="avatar-presets" role="group" aria-label={imageGroupLabel}>
        {(yandexAvatarUrl ? [{name: "Фото из Яндекс ID", url: yandexAvatarUrl}, ...AVATAR_PRESETS] : AVATAR_PRESETS).map((preset) => (
          <button
            key={preset.name}
            type="button"
            className={`${avatarUrl.trim() === preset.url ? "selected" : ""} ${preset.url ? "" : "no-image"}`}
            aria-pressed={avatarUrl.trim() === preset.url}
            aria-label={preset.name}
            data-tooltip={preset.name}
            onClick={() => onAvatarUrl(preset.url)}
          >
            {preset.url ? <Avatar name={name} avatarUrl={preset.url} avatarBackground={avatarBackground || undefined} className="avatar avatar-preset" /> : <span className="avatar avatar-preset avatar-no-image" aria-hidden="true" />}
          </button>
        ))}
      </div>
      <span className="avatar-custom-label">Фон</span>
      <div className="avatar-background-presets" role="group" aria-label="Цвет фона аватарки">
        {AVATAR_BACKGROUND_PRESETS.map((preset) => (
          <button
            key={preset.name}
            type="button"
            className={`${avatarBackground === preset.value ? "selected" : ""} ${preset.value ? "" : "default"}`}
            style={preset.value ? { backgroundColor: preset.value } : undefined}
            aria-pressed={avatarBackground === preset.value}
            aria-label={preset.name}
            data-tooltip={preset.name}
            onClick={() => onAvatarBackground(preset.value)}
          />
        ))}
      </div>
      <span className="avatar-custom-label">Своя ссылка</span>
      <div className="inline-field avatar-url-field">
        <input aria-label="Ссылка на своё изображение" type="url" value={avatarUrl} maxLength={LIMITS.avatarUrl} onChange={(event) => onAvatarUrl(event.target.value)} placeholder="https://example.com/avatar.jpg" />
      </div>
    </div>
    <button type="button" className="primary-button wide avatar-editor-done" onClick={onDone}>Готово</button>
  </div>;
}

function GroupDialog({ busy, request, contacts, onClose, onSubmit }: {
  busy: boolean;
  request: <T>(path: string, init?: RequestInit) => Promise<T>;
  contacts: PublicContact[];
  onClose: () => void;
  onSubmit: (name: string, memberIds: string[]) => void;
}) {
  const [name, setName] = useState("");
  const [members, setMembers] = useState<PublicUser[]>([]);
  const contactUsers = useMemo(() => contacts.map(contactProfile), [contacts]);
  const exclude = useMemo(() => new Set(members.map((member) => member.id)), [members]);
  const ready = Boolean(name.trim()) && members.length > 0;

  return (
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <form className="modal-card group-card" onSubmit={(event) => { event.preventDefault(); if (!busy && ready) onSubmit(name.trim(), members.map((member) => member.id)); }}>
        <div className="modal-header">
          <h2>Новая группа</h2>
          <button type="button" className="modal-close" onClick={onClose} aria-label="Закрыть" data-tooltip="Закрыть" data-tooltip-position="bottom"><Glyph name="close" /></button>
        </div>
        <label className="field-label">Название
          <input autoFocus value={name} maxLength={LIMITS.groupName} onChange={(event) => setName(event.target.value)} placeholder="Например, Семья" />
        </label>
        {members.length > 0 ? (
          <div className="member-chips">
            {members.map((member) => (
              <button key={member.id} type="button" className="member-chip" onClick={() => setMembers((current) => current.filter((item) => item.id !== member.id))} aria-label={`Убрать ${member.name}`}>
                <span>{member.name}</span>
                <Glyph name="close" />
              </button>
            ))}
          </div>
        ) : <p className="input-hint">Выберите участников из контактов или найдите по нику</p>}
        <UserSearch
          request={request}
          contacts={contactUsers}
          exclude={exclude}
          disabled={busy || members.length >= LIMITS.groupMembersMax - 1}
          pickLabel="Добавить"
          onPick={(user) => setMembers((current) => [...current, user])}
        />
        <button className="primary-button wide" disabled={busy || !ready}>{busy ? "Создаём…" : "Создать группу"}</button>
      </form>
    </div>
  );
}

function GroupMembersDialog({ group, userId, request, contacts, setNotice, onChanged, onLeave, onClose }: {
  group: PublicGroup;
  userId: string;
  request: <T>(path: string, init?: RequestInit) => Promise<T>;
  contacts: PublicContact[];
  setNotice: (message: string) => void;
  onChanged: () => Promise<void>;
  onLeave: () => void;
  onClose: () => void;
}) {
  const owner = group.ownerId === userId;
  const [name, setName] = useState(group.name);
  const [avatarUrl, setAvatarUrl] = useState(group.avatarUrl ?? "");
  const [avatarBackground, setAvatarBackground] = useState(group.avatarBackground ?? "");
  const [editingAvatar, setEditingAvatar] = useState(false);
  const [busy, setBusy] = useState(false);
  const contactUsers = useMemo(() => contacts.map(contactProfile), [contacts]);
  const exclude = useMemo(() => new Set(group.members.map((member) => member.id)), [group.members]);

  async function run(action: () => Promise<unknown>, done: string) {
    setBusy(true);
    try {
      await action();
      await onChanged();
      setNotice(done);
    } catch (error) {
      setNotice((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const groupChanged = name.trim() !== group.name
    || avatarUrl.trim() !== (group.avatarUrl ?? "")
    || avatarBackground !== (group.avatarBackground ?? "");
  const updateGroup = () => run(
    async () => {
      const { group: updated } = await request<{ group: PublicGroup }>(`/api/groups/${group.id}`, {
        method: "PATCH",
        body: JSON.stringify({ name: name.trim(), avatarUrl: avatarUrl.trim(), avatarBackground }),
      });
      setName(updated.name);
      setAvatarUrl(updated.avatarUrl ?? "");
      setAvatarBackground(updated.avatarBackground ?? "");
    },
    "Группа обновлена",
  );
  const addMember = (user: PublicUser) => run(
    () => request(`/api/groups/${group.id}/members`, { method: "POST", body: JSON.stringify({ userId: user.id }) }),
    `${user.name} добавлен в группу`,
  );
  const removeMember = (user: PublicUser) => run(
    () => request(`/api/groups/${group.id}/members`, { method: "DELETE", body: JSON.stringify({ userId: user.id }) }),
    `${user.name} исключён из группы`,
  );

  return (
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="modal-card group-card" role="dialog" aria-modal="true" aria-labelledby="group-members-title">
        <div className="modal-header">
          <div className="modal-title-row">
            {editingAvatar ? <button type="button" className="modal-back" onClick={() => setEditingAvatar(false)} aria-label="Назад к группе"><Glyph name="back" /></button> : null}
            <h2 id="group-members-title">{editingAvatar ? "Изображение группы" : group.name}</h2>
          </div>
          <button type="button" className="modal-close" onClick={onClose} aria-label="Закрыть" data-tooltip="Закрыть" data-tooltip-position="bottom"><Glyph name="close" /></button>
        </div>
        {editingAvatar && owner ? <AvatarEditor
          name={name.trim() || group.name}
          avatarUrl={avatarUrl}
          avatarBackground={avatarBackground}
          onAvatarUrl={setAvatarUrl}
          onAvatarBackground={setAvatarBackground}
          onDone={() => setEditingAvatar(false)}
          imageGroupLabel="Готовые изображения группы"
        /> : <>
        {owner ? (
          <form className="settings-profile-card group-profile-card" onSubmit={(event) => { event.preventDefault(); if (!busy && name.trim() && groupChanged) void updateGroup(); }}>
            <div className="settings-avatar-column">
              <Avatar name={name.trim() || group.name} avatarUrl={avatarUrl.trim() || undefined} avatarBackground={avatarBackground || undefined} className="avatar settings-profile-avatar" />
              <button type="button" className="avatar-edit-button" disabled={busy} onClick={() => setEditingAvatar(true)} aria-label="Изменить изображение группы">Изменить</button>
            </div>
            <div className="profile-identity-fields">
              <label className="field-label">Название
                <input value={name} disabled={busy} maxLength={LIMITS.groupName} onChange={(event) => setName(event.target.value)} />
              </label>
              <div className="profile-form-actions">
                <button type="submit" className={`${groupChanged ? "primary-button" : "secondary-button"} profile-save-button`} disabled={busy || !name.trim() || !groupChanged}>{busy ? "Сохраняем…" : "Сохранить"}</button>
              </div>
            </div>
          </form>
        ) : <div className="avatar-editor-current group-profile-card">
          <Avatar name={group.name} avatarUrl={group.avatarUrl} avatarBackground={group.avatarBackground} className="avatar avatar-editor-preview" />
          <div><strong>{group.name}</strong><span>Изображение меняет владелец группы</span></div>
        </div>}
        <p className="group-section-title">{pluralize(group.members.length, ["участник", "участника", "участников"])}</p>
        <div className="member-list">
          {group.members.map(profile => contactUsers.find(contact => contact.id === profile.id) ?? profile).map((member) => (
            <div key={member.id} className="contact-search-result member-row">
              <Avatar name={member.name} avatarUrl={member.avatarUrl} avatarBackground={member.avatarBackground} className="contact-search-avatar" />
              <span>
                <strong>{member.name}{member.id === userId ? " (вы)" : ""}</strong>
                <small>{member.id === group.ownerId ? "Владелец" : member.nickname ? `@${member.nickname}` : member.id}</small>
              </span>
              {owner && member.id !== userId ? (
                <button type="button" className="member-remove" disabled={busy} onClick={() => { void removeMember(member); }}>Исключить</button>
              ) : null}
            </div>
          ))}
        </div>
        <p className="group-section-title">Добавить участника</p>
        <UserSearch
          request={request}
          contacts={contactUsers}
          exclude={exclude}
          disabled={busy || group.members.length >= LIMITS.groupMembersMax}
          pickLabel="Добавить"
          onPick={(user) => { void addMember(user); }}
        />
        <button type="button" className="danger-outline-button wide" disabled={busy} onClick={onLeave}><Glyph name="logout" /> Покинуть группу</button>
        </>}
      </section>
    </div>
  );
}

function SettingsDialog({
  embedded,
  user,
  token,
  request,
  onUser,
  onToken,
  onLogout,
  onClose,
  setNotice,
  pushState,
  pushBusy,
  onEnablePush,
  onCheckPush,
  onTestPush,
  pushTestFeedback,
  onDisablePush,
  appInstalled,
  canInstall,
  onInstall,
  theme,
  onTheme,
  messageSoundEnabled,
  onMessageSound,
  onPreviewMessageSound,
}: {
  embedded: boolean;
  user: PublicUser;
  token: string;
  request: <T>(path: string, init?: RequestInit) => Promise<T>;
  onUser: (user: PublicUser) => void;
  onToken: (token: string) => void;
  onLogout: () => Promise<void>;
  onClose: () => void;
  setNotice: (message: string) => void;
  pushState: PushState;
  pushBusy: boolean;
  onEnablePush: () => Promise<void>;
  onCheckPush: () => Promise<void>;
  onTestPush: () => Promise<void>;
  pushTestFeedback: string;
  onDisablePush: () => Promise<void>;
  appInstalled: boolean;
  canInstall: boolean;
  onInstall: () => Promise<void>;
  theme: ThemePreference;
  onTheme: (theme: ThemePreference) => void;
  messageSoundEnabled: boolean;
  onMessageSound: (enabled: boolean) => void;
  onPreviewMessageSound: () => Promise<boolean>;
}) {
  const [name, setName] = useState(user.name);
  const [nickname, setNickname] = useState(user.nickname ?? "");
  const [avatarUrl, setAvatarUrl] = useState(user.avatarUrl ?? "");
  const [avatarBackground, setAvatarBackground] = useState(user.avatarBackground ?? "");
  const [yandexAvatarUrl, setYandexAvatarUrl] = useState<string>();
  const [view, setView] = useState<"profile" | "avatar" | "notifications">("profile");
  const [showToken, setShowToken] = useState(false);
  const webSession = token.startsWith("tmw_");
  const [tokenError, setTokenError] = useState("");
  const [confirmTokenReset, setConfirmTokenReset] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [adminAccess, setAdminAccess] = useState(false);
  useEffect(() => {
    if (embedded) return;
    const controller = new AbortController();
    void request<{admin: boolean}>("/api/admin/access", {signal: controller.signal}).then(data => {if (!controller.signal.aborted) setAdminAccess(data.admin);}).catch(() => {});
    return () => controller.abort();
  }, [embedded, request]);
  const [busy, setBusy] = useState(false);

  async function updateProfile() {
    setBusy(true);
    try {
      const data = await request<{ user: PublicUser }>("/api/me", {
        method: "PATCH",
        body: JSON.stringify({ name, nickname, avatarUrl, avatarBackground }),
      });
      onUser(data.user);
      setNickname(data.user.nickname ?? "");
      setAvatarUrl(data.user.avatarUrl ?? "");
      setAvatarBackground(data.user.avatarBackground ?? "");
      setNotice("Профиль обновлён");
    } catch (error) {
      setNotice((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function saveExistingToken(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || embedded || !webSession) return;
    const candidate = String(new FormData(event.currentTarget).get("token") || "").trim();
    if (!candidate.startsWith("msg_")) {
      setTokenError("Введите секретный токен, который начинается с msg_.");
      return;
    }
    setBusy(true);
    setTokenError("");
    try {
      const result = await fetchApi<{ user: PublicUser }>("/api/auth/session", {
        method: "POST", body: JSON.stringify({ token: candidate }),
      }, candidate);
      if (result.user.id !== user.id) throw new Error("Этот токен принадлежит другому аккаунту.");
      if (currentCredential() !== token) return;
      onToken(candidate);
      setShowToken(false);
      setNotice("Токен сохранён в этом браузере.");
    } catch (error) {
      setTokenError(isInvalidToken(error) ? "Проверьте токен и попробуйте ещё раз." : (error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function resetToken() {
    setBusy(true);
    try {
      const attempt=await pendingTokenChange(token,true);
      const data = await request<{ token: string }>("/api/me/token", { method: "POST", body: JSON.stringify(attempt) });
      onToken(data.token);
      clearTokenChange();
      setShowToken(true);
      setConfirmTokenReset(false);
      setNotice("Новый токен создан. Обновите его на остальных устройствах.");
    } catch (error) {
      if(error instanceof ApiClientError&&error.status===409)clearTokenChange();
      setNotice((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function shareProfile() {
    try {
      const copied = await shareProfileLink(user);
      if (copied) setNotice("Ссылка на профиль скопирована");
    } catch (error) {
      setNotice((error as Error).message);
    }
  }

  const profileChanged = name.trim() !== user.name
    || nickname.trim() !== (user.nickname ?? "")
    || avatarUrl.trim() !== (user.avatarUrl ?? "")
    || avatarBackground !== (user.avatarBackground ?? "");
  const pushCopy: Record<PushState, string> = {
    checking: "Проверяем поддержку браузера…",
    disabled: "Включите уведомления, чтобы не пропускать новые сообщения",
    enabled: "Подписка включена. Для доставки также нужны разрешения браузера и устройства.",
    denied: "Уведомления запрещены браузером или устройством. Откройте инструкцию, чтобы разрешить их.",
    unsupported: "Этот браузер не поддерживает push-уведомления.",
    unconfigured: "Push-уведомления пока не настроены на сервере.",
    error: "Не удалось проверить подписку. Попробуйте ещё раз позже.",
  };

  return (
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="modal-card settings-card" role="dialog" aria-modal="true" aria-labelledby="settings-title">
        <div className="modal-header">
          <div className="modal-title-row">
            {view !== "profile" ? (
              <button type="button" className="modal-back" onClick={() => setView("profile")} aria-label="Назад к настройкам" data-tooltip="Назад" data-tooltip-position="bottom">
                <Glyph name="back" />
              </button>
            ) : null}
            <h2 id="settings-title">{view === "avatar" ? "Выберите аватарку" : view === "notifications" ? "Как включить уведомления" : "Ваши настройки"}</h2>
          </div>
          <button type="button" className="modal-close" onClick={onClose} aria-label="Закрыть" data-tooltip="Закрыть" data-tooltip-position="bottom"><Glyph name="close" /></button>
        </div>

        {view === "notifications" ? <NotificationHelp
          status={pushCopy[pushState]}
          busy={pushBusy || pushState === "checking"}
          canEnable={["disabled", "error"].includes(pushState)}
          onCheck={onCheckPush}
          onEnable={onEnablePush}
          onBack={() => setView("profile")}
        /> : null}

        {view === "profile" ? (
          <form
            className="settings-section profile-settings-section"
            onSubmit={(event) => {
              event.preventDefault();
              if (!busy && profileChanged) void updateProfile();
            }}
          >
            <div className="settings-profile-card">
              <div className="settings-avatar-column">
                <Avatar name={name || user.name} avatarUrl={avatarUrl.trim() || undefined} avatarBackground={avatarBackground || undefined} className="avatar settings-profile-avatar" />
                <button type="button" className="avatar-edit-button" onClick={() => setView("avatar")}>Изменить</button>
              </div>
              <div className="profile-identity-fields">
                <label className="field-label">Имя
                  <input value={name} onChange={(event) => setName(limitCharacters(event.target.value, LIMITS.name))} />
                </label>
                <label className="field-label">
                  <span className="profile-field-label-row">
                    <span>Ник <span className="optional-label">необязательно</span></span>
                    <code className="profile-inline-uuid" data-tooltip={`UUID: ${user.id}`}>UUID: {user.id}</code>
                  </span>
                  <input value={nickname} maxLength={LIMITS.nickname} pattern="[a-z0-9_.-]+" autoCapitalize="none" autoComplete="off" spellCheck={false} onChange={(event) => setNickname(event.target.value.toLowerCase())} />
                </label>
                <div className="profile-form-actions">
                  <button
                    type="button"
                    className="profile-share-icon"
                    onClick={() => { void shareProfile(); }}
                    aria-label={user.nickname ? `Поделиться ссылкой на @${user.nickname}` : "Поделиться ссылкой по UUID"}
                    data-tooltip={user.nickname ? `Поделиться ссылкой на @${user.nickname}` : "Поделиться по UUID"}
                  >
                    <Glyph name="share" />
                  </button>
                  <button
                    type="submit"
                    className={`${!busy && profileChanged ? "primary-button" : "secondary-button"} profile-save-button`}
                    disabled={busy || !profileChanged}
                  >
                    Сохранить
                  </button>
                </div>
              </div>
            </div>
          </form>
        ) : view === "avatar" ? (
          <AvatarEditor
            name={name || user.name}
            yandexAvatarUrl={yandexAvatarUrl}
            avatarUrl={avatarUrl}
            avatarBackground={avatarBackground}
            onAvatarUrl={setAvatarUrl}
            onAvatarBackground={setAvatarBackground}
            onDone={() => setView("profile")}
          />
        ) : null}

        {view === "profile" ? <div className="settings-section theme-section">
          <span className="field-label">Тема</span>
          <div className="theme-switch" role="radiogroup" aria-label="Тема">
            {THEME_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={theme === option.value}
                className={theme === option.value ? "active" : ""}
                onClick={() => onTheme(option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
          <EmojiStylePicker />
        </div> : null}

        {view === "profile" ? <div className="settings-section capability-section">
          <div className="capability-row">
            <button type="button" className={`capability-icon capability-icon-button ${messageSoundEnabled ? "active" : ""}`} aria-label="Прослушать звук новых сообщений" data-tooltip="Прослушать звук" onClick={() => { void onPreviewMessageSound().then((played) => { if (!played) setNotice("Не удалось воспроизвести звук. Проверьте настройки звука в браузере."); }); }}><Glyph name={messageSoundEnabled ? "volume" : "volumeOff"} /></button>
            <div className="capability-copy">
              <strong id="message-sound-label">Звук новых сообщений</strong>
              <p id="message-sound-description">Личные и групповые сообщения. Настройка сохраняется в этом браузере.</p>
            </div>
            <button type="button" role="switch" aria-checked={messageSoundEnabled} aria-labelledby="message-sound-label" aria-describedby="message-sound-description" className="secondary-button capability-button" onClick={() => onMessageSound(!messageSoundEnabled)}>{messageSoundEnabled ? "Отключить" : "Включить"}</button>
          </div>
          {!embedded && <div className="capability-row">
            <span className={`capability-icon ${pushState === "enabled" ? "active" : ""}`}><Glyph name={pushState === "denied" ? "bellOff" : "bell"} /></span>
            <div className="capability-copy">
              <strong>Уведомления</strong>
              <p>{pushCopy[pushState]}</p>
              <div className="notification-inline-actions">
                {pushState !== "denied" ? <button type="button" className="notification-help-link" onClick={() => setView("notifications")}>Как настроить?</button> : null}
                <button type="button" className="notification-help-link" disabled={pushBusy || pushState === "checking"}
                  onClick={() => { void (pushState === "enabled" ? onTestPush() : onCheckPush()); }}>
                  {pushBusy || pushState === "checking" ? "Проверяем…" : pushState === "enabled" ? "Отправить тестовое уведомление" : "Проверить разрешение"}
                </button>
              </div>
              <p role="status">{pushTestFeedback}</p>
            </div>
            {pushState === "denied" ? (
              <button type="button" className="primary-button capability-button" onClick={() => setView("notifications")}>Как разрешить</button>
            ) : pushState === "enabled" ? (
              <button type="button" className="secondary-button capability-button" disabled={pushBusy} onClick={() => { void onDisablePush(); }}>Отключить</button>
            ) : (
              <button type="button" className="primary-button capability-button" disabled={pushBusy || !["disabled", "error"].includes(pushState)} onClick={() => { void onEnablePush(); }}>Включить</button>
            )}
          </div>}
          <div className="capability-row install-row">
            <span className={`capability-icon ${appInstalled ? "active" : ""}`}><Glyph name="install" /></span>
            <div className="capability-copy">
              <strong>Приложение</strong>
              <p>{appInstalled ? "Tiny Messenger установлен на этом устройстве." : canInstall ? "Установите Tiny Messenger, чтобы открывать его как отдельное приложение." : "Установить приложение можно через меню браузера."}</p>
            </div>
            {!appInstalled ? <button type="button" className="secondary-button capability-button" onClick={() => { void onInstall(); }}>Установить</button> : null}
          </div>
        </div> : null}

        {view === "profile" && adminAccess ? <div className="settings-section"><a className="notification-help-link" href="/admin/">Администрирование</a></div> : null}
        {view === "profile" && !embedded ? <YandexAccount token={token} userId={user.id} selectedAvatar={avatarUrl} onAvatarAvailable={setYandexAvatarUrl} disabled={busy} onSelectAvatar={(url) => {setAvatarUrl(url);setNotice("Фото Яндекса выбрано. Нажмите «Сохранить», чтобы обновить профиль.");}} /> : null}
        {view === "profile" && !embedded && <OidcAccount token={token} disabled={busy} />}
        {view === "profile" && embedded && <div className="settings-section token-section">
          <strong>Вход через «Задачи»</strong>
          <p className="form-hint">Это окно работает независимо от основного мессенджера.</p>
          <button type="button" className="danger-link logout-link" onClick={() => { void onLogout(); }}><Glyph name="logout" /> Выйти из этого окна</button>
        </div>}
        {view === "profile" && !embedded ? <div className="settings-section token-section">
          {/* Not a <label>: it wraps no input, so the first button became its
              implicit labelled control and inherited :hover from the whole block. */}
          {webSession ? <>
            <div className="field-label">Секретный токен</div>
            <p className="form-hint">При входе через привязанный аккаунт новая сессия действует 365 дней. Для постоянного входа сохраните действующий токен в этом браузере. На других устройствах ничего не изменится.</p>
            {!confirmTokenReset && !confirmLogout && <form onSubmit={saveExistingToken}>
              <label className="field-label">Действующий токен
                <input name="token" type="password" placeholder="msg_…" autoComplete="off" required disabled={busy} onChange={() => setTokenError("")} />
              </label>
              {tokenError && <p className="inline-error" role="alert">{tokenError}</p>}
              <button className="secondary-button wide" disabled={busy}>Сохранить токен</button>
            </form>}
            <p className="form-hint">Если токен потерян, его можно заменить. Старый токен перестанет работать.</p>
          </> : <><div className="field-label">Секретный токен
            <div className="copy-field">
              <code>{showToken ? token : "•".repeat(Math.min(token.length, 20))}</code>
              <button type="button" onClick={() => setShowToken((visible) => !visible)} aria-label={showToken ? "Скрыть токен" : "Показать токен"} data-tooltip={showToken ? "Скрыть токен" : "Показать токен"}><Glyph name={showToken ? "eyeOff" : "eye"} /></button>
              <button type="button" onClick={() => { void navigator.clipboard.writeText(token); setNotice("Токен скопирован"); }} aria-label="Скопировать токен" data-tooltip="Скопировать токен"><Glyph name="copy" /></button>
            </div>
          </div>
          <p className="form-hint">Он работает как пароль и API-ключ. Сохраните его и никому не показывайте.</p></>}

          <div className="account-actions">
            <button type="button" className="danger-link token-reset-link" disabled={busy} onClick={() => { setTokenError(""); setConfirmLogout(false); setConfirmTokenReset(true); }}><Glyph name="refresh" /> {webSession ? "Заменить токен" : "Сбросить токен"}</button>
            <button type="button" className="danger-link logout-link" disabled={busy} onClick={() => { setTokenError(""); setConfirmTokenReset(false); setConfirmLogout(true); }}><Glyph name="logout" /> Выйти из этого браузера</button>
          </div>

          {confirmTokenReset ? (
            <div className="account-confirmation" role="alert">
              <strong>Сбросить секретный токен?</strong>
              <p>Старый токен сразу перестанет работать. Устройство и другие браузеры потеряют доступ. В них можно будет войти по новому токену или через привязанный аккаунт. В этом браузере новый токен сохранится автоматически.</p>
              <div>
                <button type="button" className="cancel-button" disabled={busy} onClick={() => setConfirmTokenReset(false)}>Отмена</button>
                <button type="button" className="danger-button" disabled={busy} onClick={resetToken}>{busy ? "Сбрасываем…" : "Да, сбросить"}</button>
              </div>
            </div>
          ) : null}

          {confirmLogout ? (
            <div className="account-confirmation" role="alert">
              <strong>Выйти из этого браузера?</strong>
              <p>Данные входа будут удалены из этого браузера. Чтобы снова открыть диалоги, используйте привязанный аккаунт или резервный токен.</p>
              <div>
                {!webSession ? <button type="button" className="copy-token-button" onClick={() => { void navigator.clipboard.writeText(token); setNotice("Токен скопирован"); }}><Glyph name="copy" /> Скопировать токен</button> : null}
                <button type="button" className="cancel-button" onClick={() => setConfirmLogout(false)}>Отмена</button>
                <button type="button" className="danger-button" onClick={() => { void onLogout(); }}>Выйти</button>
              </div>
            </div>
          ) : null}
        </div> : null}
        <ApiChannelSelector userId={user.id} credential={token} autoCheck hidden={view !== "profile"} />
        {view === "profile" ? <p className="emoji-credit">Эмодзи © <a href="/emoji/NOTICE.txt" target="_blank" rel="noreferrer">Apple и Microsoft</a> · <a href="/emoji/twemoji-17.0.3/NOTICE.txt" target="_blank" rel="noreferrer">Twemoji</a> · <a href="/emoji/twemoji-17.0.3/LICENSE-GRAPHICS.txt" target="_blank" rel="noreferrer">CC BY 4.0</a></p> : null}
      </section>
    </div>
  );
}
