import "server-only";

export function webSessionConfig() {
  return {
    sessionKey: process.env.TM_WEB_SESSION_SECRET || "",
    origins: (process.env.TM_AUTH_ALLOWED_ORIGINS || "").split(",").map(v => v.trim()).filter(Boolean),
  };
}
