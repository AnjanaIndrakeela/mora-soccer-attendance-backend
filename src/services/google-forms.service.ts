import { env } from "../config/env.js";

type FormWindow = { sessionId: string; startTime: Date; endTime: Date };

async function callAppsScript(payload: Record<string, unknown>) {
  if (!env.googleFormsScriptUrl) return null;
  if (!env.googleFormsWebhookSecret || !env.publicApiUrl) {
    throw new Error("Google Forms integration needs GOOGLE_FORMS_WEBHOOK_SECRET and PUBLIC_API_URL");
  }
  const response = await fetch(env.googleFormsScriptUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      ...payload,
      secret: env.googleFormsWebhookSecret,
      webhookUrl: `${env.publicApiUrl.replace(/\/$/, "")}/attendance/google-form-webhook`,
    }),
  });
  const result = await response.json() as { ok?: boolean; error?: string; formId?: string; responderUrl?: string };
  if (!response.ok || !result.ok) throw new Error(result.error ?? "Google Forms setup failed");
  return result;
}

export async function createAttendanceForm(input: FormWindow) {
  return callAppsScript({ action: "create", ...input });
}

export async function openAttendanceForm(formId: string) {
  return callAppsScript({ action: "open", formId });
}

export async function rescheduleAttendanceForm(input: FormWindow & { formId: string }) {
  return callAppsScript({ action: "reschedule", ...input });
}

export async function closeAttendanceForm(formId: string) {
  return callAppsScript({ action: "close", formId });
}
