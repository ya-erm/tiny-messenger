import {webSessionClaims,webGeneration} from "@/lib/yandex/protocol";
import {yandexConfig} from "@/lib/yandex/config";
import "server-only";
import {sessionClaims} from "@/lib/tasks-integration";

import { createHash, randomBytes } from "node:crypto";
import { read } from "@/lib/db";
import { ApiError } from "@/lib/api";
import { toUserRecord } from "@/lib/store";

export { publicUser } from "@/lib/domain";

export function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export function createToken() {
  return `msg_${randomBytes(12).toString("base64url")}`;
}

export async function authenticateToken(token: string) {
  if(token.startsWith("tmw_")){const claims=webSessionClaims(token,yandexConfig()),user=await read(db=>db.user.findUnique({where:{id:claims.userId}}));if(!user||user.deactivatedAt||webGeneration(user.tokenHash)!==claims.generation)throw new ApiError(401,"invalid_token","Сессия отозвана");return toUserRecord(user); }
  const claims = token.startsWith("tms_") ? sessionClaims(token) : null;
  const user = await read((db) => db.user.findUnique({ where: claims ? {id: String(claims.tmUserId)} : { tokenHash: hashToken(token) } }));
  if (claims && user && createHash("sha256").update(user.tokenHash).digest("hex") !== claims.version) throw new ApiError(401, "invalid_token", "Сессия отозвана");
  if (!user || user.deactivatedAt) throw new ApiError(401, "invalid_token", "Токен не найден или был заменён");
  return toUserRecord(user);
}

export function tokenFromRequest(request: Request) {
  const authorization = request.headers.get("authorization");
  if (authorization?.toLowerCase().startsWith("bearer ")) {
    return authorization.slice(7).trim();
  }
  return request.headers.get("x-api-key")?.trim() || "";
}

export async function authenticate(request: Request) {
  const token = tokenFromRequest(request);
  if (!token) throw new ApiError(401, "missing_token", "Передайте Bearer-токен или X-API-Key");
  return authenticateToken(token);
}
