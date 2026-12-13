import "dotenv/config";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

const nodeEnv = process.env.NODE_ENV ?? "development";

/** CLIENT_URL may list several origins, comma-separated (e.g. production plus a preview URL). The first is canonical. */
const clientUrls = (process.env.CLIENT_URL ?? "http://localhost:3000")
  .split(",")
  .map((url) => url.trim().replace(/\/$/, ""))
  .filter(Boolean);

/**
 * Number of proxies in front of the app, so req.ip is the real client IP for rate limiting.
 * 1 = Render's load balancer only. Set TRUST_PROXY=2 when the frontend (e.g. Vercel) proxies /api to this server.
 */
const trustProxy = Number(process.env.TRUST_PROXY ?? 1);

export const env = {
  nodeEnv,
  isProduction: nodeEnv === "production",
  port: Number(process.env.PORT ?? 8000),
  /** Canonical frontend URL, used in QR links and password-reset emails. */
  clientUrl: clientUrls[0] ?? "http://localhost:3000",
  /** Every origin allowed by CORS. */
  clientUrls,
  trustProxy: Number.isFinite(trustProxy) ? trustProxy : 1,
  googleFormsScriptUrl: process.env.GOOGLE_FORMS_SCRIPT_URL,
  googleFormsWebhookSecret: process.env.GOOGLE_FORMS_WEBHOOK_SECRET,
  publicApiUrl: process.env.PUBLIC_API_URL,
  /** OAuth client ID for "Sign in with Google". Google sign-in is disabled when unset. */
  googleClientId: process.env.GOOGLE_CLIENT_ID,
  databaseUrl: required("DATABASE_URL"),
  jwtSecret: required("JWT_SECRET"),
  qrTokenSecret: required("QR_TOKEN_SECRET"),
  cloudinary: {
    cloudName: process.env.CLOUDINARY_CLOUD_NAME,
    apiKey: process.env.CLOUDINARY_API_KEY,
    apiSecret: process.env.CLOUDINARY_API_SECRET,
  },
  resendApiKey: process.env.RESEND_API_KEY,
  mailFrom: process.env.MAIL_FROM ?? "Mora Soccer <onboarding@resend.dev>",
};
