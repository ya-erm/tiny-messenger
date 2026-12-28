import "server-only";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { ApiError } from "@/lib/api";
import { NATIVE_TOKEN } from "@/lib/native-token";
import { hashToken } from "@/lib/auth";
import { write } from "@/lib/db";
import { identityStore, recordIdentity } from "@/lib/replication/identity";
import type { UserRecord } from "@/lib/types";

const RECOVERY_TTL_MS = 60 * 60_000;
const USER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const RECOVERY_CODE = /^[A-Za-z0-9_-]{43}$/;

type Recovery = {
  codeHash: string;
  generation: string;
  operationId: string;
  expiresAt: number;
  redeemedHash?: string;
};

function invalidRecovery(): never {
  throw new ApiError(400, "invalid_recovery", "Ссылка недействительна или истекла. Попросите администратора создать новую.");
}

export function issueTokenRecovery(admin: UserRecord, userId: unknown) {
  if (typeof userId !== "string" || !USER_ID.test(userId)) {
    throw new ApiError(422, "invalid_user", "Некорректный UUID");
  }
  const code = randomBytes(32).toString("base64url");
  return write(async tx => {
    const currentAdmin = await tx.user.findUnique({ where: { id: admin.id } });
    if (!currentAdmin || currentAdmin.deactivatedAt || currentAdmin.tokenHash !== admin.tokenHash) {
      throw new ApiError(401, "invalid_token", "Сессия администратора отозвана");
    }
    const user = await tx.user.findUnique({ where: { id: userId } });
    if (!user || user.deactivatedAt) {
      throw new ApiError(404, "user_not_found", "Действующая учётная запись не найдена");
    }
    const expiresAt = Date.now() + RECOVERY_TTL_MS;
    const recovery: Recovery = {
      codeHash: hashToken(code),
      generation: hashToken(user.tokenHash),
      operationId: randomUUID(),
      expiresAt,
    };
    await identityStore(tx).put("token-recovery", userId, recovery);
    return { userId, code, expiresAt, installationId: process.env.TM_INSTALLATION_ID || "vps-1" };
  });
}

export function parseRecoveryRequest({ userId, code, replacementToken, installationId }: Record<string, unknown>) {
  if (typeof userId !== "string" || !USER_ID.test(userId) ||
      typeof code !== "string" || !RECOVERY_CODE.test(code) ||
      typeof replacementToken !== "string" || !NATIVE_TOKEN.test(replacementToken) ||
      installationId !== undefined && (typeof installationId !== "string" || !/^[a-z0-9-]{1,64}$/.test(installationId))) invalidRecovery();
  return { userId, code, replacementToken, installationId: installationId as string | undefined };
}

export function redeemTokenRecovery({ userId, code, replacementToken }: ReturnType<typeof parseRecoveryRequest>) {
  return write(async tx => {
    const store = identityStore(tx);
    const recovery: Recovery | null = await store.get("token-recovery", userId);
    if (!recovery || !/^[a-f0-9]{64}$/.test(recovery.codeHash) || recovery.expiresAt <= Date.now() ||
        !timingSafeEqual(Buffer.from(recovery.codeHash, "hex"), Buffer.from(hashToken(code), "hex"))) invalidRecovery();
    const user = await tx.user.findUnique({ where: { id: userId } });
    if (!user || user.deactivatedAt) invalidRecovery();

    const tokenHash = hashToken(replacementToken);
    if (recovery.redeemedHash) {
      if (recovery.redeemedHash !== tokenHash || user.tokenHash !== tokenHash) invalidRecovery();
      const operation = await store.get("identity-operations", recovery.operationId);
      if (!operation) invalidRecovery();
      return { userId, operation };
    }
    if (recovery.generation !== hashToken(user.tokenHash)) invalidRecovery();
    if (await tx.user.findUnique({ where: { tokenHash } })) {
      throw new ApiError(409, "token_taken", "Сгенерируйте другой токен.");
    }

    const operation = await recordIdentity(tx, userId, { id: recovery.operationId, kind: "token", tokenHash, previousTokenHash: user.tokenHash });
    const updated = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { tokenHash: true } });
    if (updated.tokenHash !== tokenHash) invalidRecovery();
    await store.put("token-recovery", userId, { ...recovery, redeemedHash: tokenHash });
    return { userId, operation };
  });
}
