import type { AuthConfig, AuthProvider } from "convex/server";
import { SESSION_AUDIENCE } from "@clammet/convex-googly-auth";

const issuer = process.env.CONVEX_CLOUD_URL;
const providers: AuthProvider[] = [];
if (process.env.AUTH_GOOGLE_ID) {
  providers.push({
    domain: "https://accounts.google.com",
    applicationID: process.env.AUTH_GOOGLE_ID,
  });
}
if (issuer) {
  providers.push({
    type: "customJwt",
    issuer,
    jwks: `${issuer}/.well-known/jwks.json`,
    algorithm: "ES256",
    applicationID: SESSION_AUDIENCE,
  });
}

export default { providers } satisfies AuthConfig;
