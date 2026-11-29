import jwt from "jsonwebtoken";
import { env } from "../config/env.js";

/** Minutes before start / after end during which scans are still accepted. */
export const SCAN_OPEN_MINUTES = 30;
export const SCAN_CLOSE_GRACE_MINUTES = 15;
const OPEN_MS = SCAN_OPEN_MINUTES * 60 * 1000;
const CLOSE_GRACE_MS = SCAN_CLOSE_GRACE_MINUTES * 60 * 1000;

export function signQrToken(sessionId: string, endTime: Date): string {
  const exp = Math.floor((endTime.getTime() + CLOSE_GRACE_MS) / 1000);
  return jwt.sign({ exp }, env.qrTokenSecret, { subject: sessionId });
}

export function verifyQrToken(token: string, sessionId: string): boolean {
  try {
    const payload = jwt.verify(token, env.qrTokenSecret);
    return typeof payload === "object" && payload.sub === sessionId;
  } catch {
    return false;
  }
}

/** When attendance (QR scan or Google Form) opens and closes for a session. */
export function attendanceWindow(session: { startTime: Date; endTime: Date }) {
  return {
    opensAt: new Date(session.startTime.getTime() - OPEN_MS),
    closesAt: new Date(session.endTime.getTime() + CLOSE_GRACE_MS),
  };
}

export function isWithinScanWindow(session: { startTime: Date; endTime: Date }, now = new Date()): boolean {
  return now.getTime() >= session.startTime.getTime() - OPEN_MS && now.getTime() <= session.endTime.getTime() + CLOSE_GRACE_MS;
}

export function isPastScanWindow(session: { endTime: Date }, now = new Date()): boolean {
  return now.getTime() > session.endTime.getTime() + CLOSE_GRACE_MS;
}
