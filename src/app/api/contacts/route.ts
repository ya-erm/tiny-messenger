import { randomUUID } from "node:crypto";
import { LIMITS } from "@/lib/constants";
import { recordContactVersion } from "@/lib/replication/contacts";
import { ApiError, ok, readJson, route } from "@/lib/api";
import { authenticate, publicUser } from "@/lib/auth";
import { read, write } from "@/lib/db";
import { assertRateLimit } from "@/lib/rate-limit";
import { showConversationForUser, toUserRecord } from "@/lib/store";
import type { PublicContact } from "@/lib/types";
import { cleanNickname, cleanString, isUuid, validNickname } from "@/lib/validation";

export const GET = route(async (request) => {
  assertRateLimit(request, true);
  const authenticated = await authenticate(request);
  const rows = await read((db) => db.contact.findMany({
    where: { ownerId: authenticated.id },
    include: { user: true },
  }));
  const contacts = rows
    .map((contact): PublicContact => ({
      userId: contact.userId,
      alias: contact.alias,
      user: publicUser(toUserRecord(contact.user)),
      createdAt: contact.createdAt,
      updatedAt: contact.updatedAt,
    }))
    .sort((a, b) => (a.alias || a.user.name).localeCompare(b.alias || b.user.name, "ru"));
  return ok({ contacts });
});

export const POST = route(async (request) => {
  assertRateLimit(request, true);
  const authenticated = await authenticate(request);
  const body = await readJson(request);
  // Older clients omit alias when adding an existing contact. Preserve it.
  const alias = body.alias === undefined ? undefined : cleanString(body.alias) || null;
  if ((body.alias != null && typeof body.alias !== "string") || Array.from(alias || "").length > LIMITS.contactAlias) {
    throw new ApiError(422, "invalid_contact_alias", "Имя контакта должно быть не длиннее 40 символов");
  }
  const identifier = cleanString(body.identifier);
  const suppliedUserId = cleanString(body.userId);
  const userId = suppliedUserId || (isUuid(identifier) ? identifier : "");
  const suppliedNickname = cleanNickname(body.nickname);
  const nickname = suppliedNickname || (userId ? "" : cleanNickname(identifier.replace(/^@/, "")));
  if (userId && !isUuid(userId)) {
    throw new ApiError(422, "invalid_user_id", "Укажите корректный UUID контакта");
  }
  if (!userId && !validNickname(nickname)) {
    throw new ApiError(422, "invalid_contact", "Укажите корректный UUID или ник контакта");
  }

  const contact = await write(async (tx) => {
    const target = await tx.user.findUnique({ where: userId ? { id: userId } : { nickname } });
    if (!target || target.deactivatedAt) throw new ApiError(404, "user_not_found", "Пользователь не найден");
    if (target.id === authenticated.id) {
      throw new ApiError(422, "self_contact", "Себя добавлять не нужно");
    }
    const now = new Date().toISOString();
    const item = await tx.contact.upsert({
      where: { ownerId_userId: { ownerId: authenticated.id, userId: target.id } },
      create: { ownerId: authenticated.id, userId: target.id, alias, createdAt: now, updatedAt: now },
      update: { updatedAt: now, alias },
    });
    await recordContactVersion(tx,{id:randomUUID(),ownerId:authenticated.id,userId:target.id,alias:item.alias,createdAt:item.createdAt,at:now,deleted:false});
    await showConversationForUser(tx, authenticated.id, target.id);
    return {
      userId: item.userId,
      alias: item.alias,
      user: publicUser(toUserRecord(target)),
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    } satisfies PublicContact;
  });
  return ok({ contact }, { status: 201 });
});
