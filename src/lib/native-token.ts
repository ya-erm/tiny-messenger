// Keep accepting existing tokens and pending requests from older clients.
export const NATIVE_TOKEN = /^msg_(?:[A-Za-z0-9_-]{16}|[A-Za-z0-9_-]{32})$/;

export function createToken() {
  // 24 random bytes encode to 32 base64url characters without padding.
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return "msg_" + btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_");
}
