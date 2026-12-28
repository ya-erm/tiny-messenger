export const JSON_BODY_LIMIT = 16_384;

export const LIMITS = {
  name: 64,
  contactAlias: 40,
  nickname: 32,
  avatarUrl: 500,
  // Compatibility ceiling for clients reading /api/config. The composer has
  // no character cap; the shared JSON transport budget is the effective bound.
  message: JSON_BODY_LIMIT,
  option: 8,
  optionId: 64,
  choiceOptionsMin: 2,
  choiceOptionsMax: 2,
  tokenMin: 8,
  tokenMax: 64,
  pageSize: 100,
  // Groups are web-only, so no device-screen constraint applies here.
  groupName: 40,
  groupMembersMax: 50,
} as const;

export const MAX_SEARCH_QUERY_LENGTH = Math.max(36, LIMITS.name, LIMITS.nickname + 1);
export const API_VERSION = 1;
