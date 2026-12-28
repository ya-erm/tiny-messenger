import { withReplies, resolveReplyQuote, replyId, replyQuoteInput } from "@/lib/message-replies";
import { randomUUID } from "node:crypto";
import { journalLegacyCreation, applyLegacyChange } from "@/lib/mutations/legacy";
import { ApiError, ok, readJson, route } from "@/lib/api";
import { authenticate } from "@/lib/auth";
import { attachFiles, attachmentIds, messageRequestId, messageRequestHash } from "@/lib/attachments";
import { LIMITS } from "@/lib/constants";
import { read, write } from "@/lib/db";
import { publicMessage } from "@/lib/domain";
import { queueMessagePush } from "@/lib/push-queue";
import { assertMessageRateLimit, assertRateLimit } from "@/lib/rate-limit";
import {
  deleteMessagesForUser,
  involving,
  messageInclude,
  readStatesAround,
  readStatesForChat,
  showConversation,
  toMessageRecord,
  visibleTo,
} from "@/lib/store";
import type { ChoiceOption } from "@/lib/types";
import { cleanMessageText, cleanString, isMessageKind, isUuid, validLength } from "@/lib/validation";

export const GET = route(async (request) => {
  assertRateLimit(request, true);
  const authenticated = await authenticate(request);
  const url = new URL(request.url);
  const box = url.searchParams.get("box") || "all";
  const contactId = url.searchParams.get("contactId");
  const requestedLimit = Number(url.searchParams.get("limit") || 50);
  const limit = Number.isInteger(requestedLimit)
    ? Math.min(Math.max(requestedLimit, 1), LIMITS.pageSize)
    : 50;
  if (!['all', 'inbox', 'sent'].includes(box)) {
    throw new ApiError(400, "invalid_box", "box должен быть all, inbox или sent");
  }
  if (contactId && !isUuid(contactId)) {
    throw new ApiError(400, "invalid_contact_id", "Некорректный UUID собеседника");
  }
  const boxFilter = box === "inbox"
    ? { toUserId: authenticated.id }
    : box === "sent"
      ? { fromUserId: authenticated.id }
      : involving(authenticated.id);
  const messages = await read(async (db) => {
    const rows = await db.message.findMany({
      where: {
        AND: [
          boxFilter,
          visibleTo(authenticated.id),
          ...(contactId ? [{ OR: [{ fromUserId: contactId }, { toUserId: contactId }] }] : []),
        ],
      },
      include: messageInclude,
      orderBy: { sentAt: "desc" },
      take: limit,
    });
    const readStates = await readStatesAround(db, authenticated.id);
    return rows.reverse().map((row) => publicMessage(toMessageRecord(row), readStates));
  });
  return ok({ messages: await read((db) => withReplies(db, authenticated.id, messages)) });
});

export const POST = route(async (request) => {
  assertRateLimit(request, true);
  const authenticated = await authenticate(request);
  assertMessageRateLimit(request, authenticated.id);
  const body = await readJson(request);
  const toUserId = cleanString(body.toUserId);
  const text = cleanMessageText(body.text);
  const kind = body.kind ?? "text";
  const files = attachmentIds(body.attachmentIds);
  const clientRequestId = messageRequestId(body.clientRequestId);
  const replyToId = replyId(body.replyToId);
  const quote = replyQuoteInput(body.quote, replyToId);

  if (!isUuid(toUserId)) throw new ApiError(422, "invalid_recipient", "Укажите UUID получателя");
  if (toUserId === authenticated.id) throw new ApiError(422, "self_message", "Отправка самому себе отключена");
  if (!validLength(text, files.length && kind === "text" ? 0 : 1, LIMITS.message)) {
    throw new ApiError(422, "invalid_text", "Сообщение не должно быть пустым");
  }
  if (!isMessageKind(kind)) throw new ApiError(422, "invalid_kind", "kind должен быть text или choice");

  let options: ChoiceOption[] | undefined;
  if (kind === "choice") {
    const rawOptions = body.options;
    if (
      !Array.isArray(rawOptions) ||
      rawOptions.length < LIMITS.choiceOptionsMin ||
      rawOptions.length > LIMITS.choiceOptionsMax
    ) {
      throw new ApiError(
        422,
        "invalid_options",
        `options должен содержать от ${LIMITS.choiceOptionsMin} до ${LIMITS.choiceOptionsMax} вариантов`,
      );
    }
    options = rawOptions.map((option) => {
      const item = option && typeof option === "object" && !Array.isArray(option)
        ? option as Record<string, unknown>
        : {};
      return { id: cleanString(item.id), label: cleanString(item.label) };
    });
    if (options.some((option) => !validLength(option.label, 1, LIMITS.option))) {
      throw new ApiError(
        422,
        "invalid_options",
        `Каждый вариант обязателен и должен быть не длиннее ${LIMITS.option} символов`,
      );
    }
    if (options.some((option) => !validLength(option.id, 1, LIMITS.optionId) || !/^[A-Za-z0-9._~-]+$/.test(option.id))) {
      throw new ApiError(
        422,
        "invalid_option_id",
        `ID варианта: до ${LIMITS.optionId} латинских букв, цифр или символов . _ ~ -`,
      );
    }
    if (new Set(options.map((option) => option.id)).size !== options.length) {
      throw new ApiError(422, "duplicate_option_id", "ID вариантов внутри вопроса должны быть уникальны");
    }
  }

  const requestHash = messageRequestHash({ toUserId, text, kind, options, files: [...files].sort(), ...(replyToId ? { replyToId, quote } : {}) });
  const { message } = await write(async (tx) => {
    if (clientRequestId) {
      const existing = await tx.message.findUnique({ where: { fromUserId_clientRequestId: { fromUserId: authenticated.id, clientRequestId } }, include: messageInclude });
      if (existing) {
        if (existing.requestHash !== requestHash) throw new ApiError(409, "message_request_conflict", "Идентификатор отправки уже использован для другого сообщения");
        return { message: publicMessage(toMessageRecord(existing), await readStatesForChat(tx, authenticated.id)), replayed: true };
      }
    }
    const recipient = await tx.user.findUnique({ where: { id: toUserId, deactivatedAt: null }, select: { id: true } });
    if (!recipient) throw new ApiError(404, "recipient_not_found", "Получатель не найден");
    const replyQuote = await resolveReplyQuote(tx, authenticated.id, { kind: "peer", id: toUserId }, replyToId, quote);
    const row = await tx.message.create({
      data: {
        id: clientRequestId || randomUUID(),
        fromUserId: authenticated.id,
        toUserId,
        senderName: authenticated.name,
        text,
        kind,
        sentAt: typeof body.clientSentAt === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(body.clientSentAt) && Number.isFinite(Date.parse(body.clientSentAt)) ? body.clientSentAt : new Date().toISOString(),
        clientRequestId, requestHash, replyToId, replyQuote,
        ...(options
          ? { options: { create: options.map((option, position) => ({ optionId: option.id, label: option.label, position })) } }
          : {}),
      },
      include: messageInclude,
    });
    if (kind === "text" && !files.length && !replyToId) {
      await journalLegacyCreation(tx, { id: row.id, fromUserId: row.fromUserId, toUserId: row.toUserId,
        kind: "text", text: row.text, sentAt: row.sentAt });
    }
    await attachFiles(tx, authenticated.id, { kind: "peer", id: toUserId }, files, row.id);
    await showConversation(tx, authenticated.id, toUserId);
    const readStates = await readStatesForChat(tx, authenticated.id);
    const saved = files.length ? (await tx.message.findUnique({ where: { id: row.id }, include: messageInclude }))! : row;
    await queueMessagePush(tx, toUserId, row.sentAt);
    return { message: publicMessage(toMessageRecord(saved), readStates), replayed: false };
  });
  return ok({ message: (await read((db) => withReplies(db, authenticated.id, [message])))[0] }, { status: 201 });
});

export const DELETE = route(async (request) => {
  assertRateLimit(request, true);
  const authenticated = await authenticate(request);
  const body = await readJson(request);
  const ids = Array.isArray(body.ids) ? body.ids : [];
  const scope = body.scope;

  if (
    ids.length < 1
    || ids.length > LIMITS.pageSize
    || ids.some((id) => typeof id !== "string" || !isUuid(id))
  ) {
    throw new ApiError(
      422,
      "invalid_message_ids",
      `ids должен содержать от 1 до ${LIMITS.pageSize} UUID сообщений`,
    );
  }
  if (scope !== "me" && scope !== "everyone") {
    throw new ApiError(422, "invalid_delete_scope", "scope должен быть me или everyone");
  }

  const uniqueIds = [...new Set(ids as string[])];
  const deletedIds = await write(async (tx) => {
    const accessible = await tx.message.findMany({
      where: { id: { in: uniqueIds }, ...involving(authenticated.id) },
      select: { id: true },
    });
    if (accessible.length !== uniqueIds.length) {
      throw new ApiError(404, "message_not_found", "Одно или несколько сообщений не найдены");
    }

    const unmanaged = [];
    for (const id of uniqueIds) {
      if (!await applyLegacyChange(tx, id, authenticated, { type: "message.delete", scope })) unmanaged.push(id);
    }
    if (scope === "everyone") {
      await tx.message.deleteMany({ where: { id: { in: unmanaged } } });
    } else {
      await deleteMessagesForUser(tx, unmanaged, authenticated.id);
    }
    return uniqueIds;
  });

  return ok({ deletedIds, scope });
});
