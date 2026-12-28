import { OidcCallback } from "@/components/oidc-auth";

export const metadata = { referrer: "no-referrer" as const };

export default function OidcCallbackPage() {
  return <OidcCallback />;
}
