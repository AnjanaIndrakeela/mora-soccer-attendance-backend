import { z } from "zod";

// Multipart forms send everything as strings; empty fields mean "not set".
const emptyToNull = (v: unknown) => (v === "" || v === "null" ? null : v);
const optionalText = z.preprocess(emptyToNull, z.string().trim().max(200).nullish());
const optionalInt = z.preprocess(emptyToNull, z.coerce.number().int().min(0).max(999).nullish());
const optionalDate = z.preprocess(emptyToNull, z.coerce.date().nullish());
const boolString = z.preprocess((v) => (v === "true" ? true : v === "false" ? false : v), z.boolean());

const password = z.string().min(8, "Password must be at least 8 characters").max(128);
const email = z.email("Enter a valid email").trim().toLowerCase();

// ---- Auth ----
const indexNo = z.string().trim().min(1, "Index number is required").max(40).toUpperCase();
/** A required whole number from a form field; blank must fail, not coerce to 0. */
const requiredInt = (label: string, min: number, max: number) =>
  z.preprocess(
    (v) => (v === "" || v == null ? undefined : v),
    z.coerce.number({ error: `${label} is required` }).int(`${label} must be a whole number`).min(min).max(max),
  );
/** Profile a player enters at sign-up (sent as multipart form fields, with the photo as `profilePic`). */
const signupProfile = {
  indexNo,
  name: z.string().trim().min(1, "Name is required").max(120),
  jerseyNumber: requiredInt("Jersey number", 0, 999),
  position: z.enum(["GK", "CB", "LB", "RB", "DM", "CM", "AM", "LW", "RW", "ST"], { error: "Choose your playing position" }),
  birthday: z.coerce.date({ error: "Birthday is required" }).refine((d) => d < new Date(), "Birthday must be in the past"),
  batch: z.string().trim().min(1, "Batch is required").max(40),
  heightCm: requiredInt("Height", 100, 230),
  weightKg: requiredInt("Weight", 30, 180),
  contactNo: z.string({ error: "Contact number is required" }).trim().max(200).regex(/^[+\d][\d\s-]{6,}$/, "Enter a valid phone number"),
  faculty: z.string({ error: "Faculty is required" }).trim().min(1, "Faculty is required").max(200),
  department: z.string({ error: "Department is required" }).trim().min(1, "Department is required").max(200),
};
export const registerSchema = z.object({ email, password, ...signupProfile });
export const loginSchema = z.object({ email, password: z.string().min(1, "Password is required") });
const googleCredential = z.string().min(1, "Google credential is required").max(4096);
export const googleLoginSchema = z.object({ credential: googleCredential });
export const googleRegisterSchema = z.object({ credential: googleCredential, ...signupProfile });
export const forgotPasswordSchema = z.object({ email });
export const resetPasswordSchema = z.object({ token: z.string().min(1), password });

export const notificationListQuery = z.object({ limit: z.coerce.number().int().min(1).max(100).default(30) });

/** The roster entry an admin plays as; null unlinks it. */
export const myPlayerSchema = z.object({ playerId: z.string().min(1).max(60).nullable() });

// ---- Approvals ----
export const rejectRequestSchema = z.object({ reason: z.string().trim().min(1, "Give a reason so the manager can fix it").max(300) });
export const batchApproveSchema = z.object({ batch: z.string().trim().min(1, "Batch is required").max(40) });
export const batchRejectSchema = batchApproveSchema.extend({ note: z.string().trim().min(1, "Tell the manager what to fix").max(300) });

// ---- Users ----
export const userRoleSchema = z.object({ role: z.enum(["PLAYER", "MANAGER"]) });

// ---- Players ----
export const playerCreateSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(120),
  indexNo: z.string().trim().min(1, "Index number is required").max(40).toUpperCase(),
  jerseyNumber: optionalInt,
  position: optionalText,
  heightCm: z.preprocess(emptyToNull, z.coerce.number().int().min(100).max(230).nullish()),
  weightKg: z.preprocess(emptyToNull, z.coerce.number().int().min(30).max(180).nullish()),
  birthday: optionalDate,
  batch: optionalText,
  department: optionalText,
  faculty: optionalText,
  contactNo: optionalText,
  joinedAt: z.preprocess(emptyToNull, z.coerce.date().optional()),
});
export const playerUpdateSchema = playerCreateSchema.partial().extend({
  isActive: boolString.optional(),
  removeProfilePic: boolString.optional(),
});
/** The fields people may change on their own profile; anything else sent is dropped. */
export const myProfileSchema = playerCreateSchema
  .pick({ name: true, jerseyNumber: true, position: true, heightCm: true, weightKg: true, birthday: true, department: true, faculty: true, contactNo: true })
  .partial()
  .extend({ removeProfilePic: boolString.optional() })
  .refine((v) => !v.birthday || v.birthday < new Date(), { message: "Birthday must be in the past", path: ["birthday"] });
export const playerListQuery = z.object({
  sort: z.enum(["attendance", "points", "name", "number"]).default("name"),
  limit: z.coerce.number().int().min(1).max(500).optional(),
  includeInactive: boolString.default(false),
  search: z.string().trim().optional(),
});

// ---- Sessions & attendance ----
const sessionType = z.enum(["PRACTICE", "FITNESS", "MATCH_PREP", "OTHER"]);
export const sessionCreateSchema = z.object({
  date: z.iso.date().transform((d) => new Date(`${d}T00:00:00.000Z`)),
  startTime: z.iso.datetime({ offset: true }).transform((d) => new Date(d)),
  endTime: z.iso.datetime({ offset: true }).transform((d) => new Date(d)),
  type: sessionType,
});
export const sessionUpdateSchema = sessionCreateSchema.partial();
export const sessionListQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(10),
  status: z.enum(["SCHEDULED", "ACTIVE", "ENDED", "FINALIZED"]).optional(),
});
export const attendPreviewQuery = z.object({ t: z.string().min(1, "This QR code is missing its check-in code") });
export const attendSchema = z.object({
  sessionId: z.string().min(1),
  token: z.string().min(1),
  /** false when the player reports they are absent. */
  present: z.boolean().default(true),
});
export const googleFormAttendanceSchema = z.object({
  formId: z.string().min(1),
  responseId: z.string().min(1),
  indexNo: z.string().trim().min(1).max(40).toUpperCase(),
  presence: z.enum(["Present", "Absent"]),
  specialNote: z.string().trim().max(2000).optional().default(""),
  submittedAt: z.coerce.date(),
});
export const reviewSchema = z.object({ status: z.enum(["APPROVED", "REJECTED", "ABSENT"]) });
export const manualAttendanceSchema = z.object({
  playerId: z.string().min(1),
  status: z.enum(["APPROVED", "REJECTED", "ABSENT"]),
});

// ---- Tournaments & matches ----
export const tournamentCreateSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(120),
  venue: optionalText,
  startDate: z.coerce.date(),
  endDate: optionalDate,
  description: z.preprocess(emptyToNull, z.string().trim().max(2000).nullish()),
});
export const tournamentUpdateSchema = tournamentCreateSchema.partial();
export const tournamentListQuery = z.object({ upcoming: boolString.optional() });

const result = z.preprocess(emptyToNull, z.enum(["WIN", "DRAW", "LOSS"]).nullish());
export const matchCreateSchema = z.object({
  opponent: z.string().trim().min(1, "Opponent is required").max(120),
  date: z.coerce.date(),
  result,
  scoreFor: optionalInt,
  scoreAgainst: optionalInt,
  tournamentId: z.preprocess(emptyToNull, z.string().nullish()),
});
export const matchUpdateSchema = matchCreateSchema.partial();
export const matchReportSchema = z
  .object({
    appearances: z
      .array(
        z.object({
          playerId: z.string().min(1),
          yellowCards: z.coerce.number().int().min(0, "Cards can't be negative").max(2, "A player can get at most 2 yellow cards"),
          redCards: z.coerce.number().int().min(0, "Cards can't be negative").max(1, "A player can get at most 1 red card"),
        }),
      )
      .max(60),
    manOfTheMatchId: z.string().min(1).nullable(),
  })
  .refine((v) => new Set(v.appearances.map((a) => a.playerId)).size === v.appearances.length, {
    message: "A player is listed twice",
    path: ["appearances"],
  })
  .refine((v) => !v.manOfTheMatchId || v.appearances.some((a) => a.playerId === v.manOfTheMatchId), {
    message: "The man of the match must be one of the players who played",
    path: ["manOfTheMatchId"],
  });
export const matchListQuery = z.object({ tournamentId: z.string().optional(), friendlies: boolString.default(false) });

const footballPosition = z.enum(["GK", "CB", "LB", "RB", "DM", "CM", "AM", "LW", "RW", "ST"]);
export const positionsSchema = z.object({ positions: z.array(footballPosition).min(1).max(5) }).refine((v) => new Set(v.positions).size === v.positions.length, { message: "Choose each position once" });
export const performanceBatchSchema = z.object({
  performances: z.array(z.object({
    playerId: z.string().min(1), started: z.boolean().default(false), substitute: z.boolean().default(false),
    minutes: z.coerce.number().int().min(0).max(130).default(0), goals: z.coerce.number().int().min(0).max(20).default(0),
    shots: z.coerce.number().int().min(0).max(50).default(0), shotsOnTarget: z.coerce.number().int().min(0).max(50).default(0),
    yellowCards: z.coerce.number().int().min(0).max(2).default(0), redCards: z.coerce.number().int().min(0).max(1).default(0),
    coachRating: z.preprocess(emptyToNull, z.coerce.number().int().min(1).max(10).nullish()),
  }).refine((r) => r.shotsOnTarget <= r.shots, { message: "Shots on target can't exceed total shots", path: ["shotsOnTarget"] })).max(60),
}).refine((v) => new Set(v.performances.map((p) => p.playerId)).size === v.performances.length, { message: "A player is listed twice" });
export const availabilityBatchSchema = z.object({
  players: z.array(z.object({ playerId: z.string().min(1), status: z.enum(["AVAILABLE", "DOUBTFUL", "INJURED", "SUSPENDED", "ACADEMIC", "PERSONAL", "OTHER"]), reason: optionalText })).max(500),
}).refine((v) => new Set(v.players.map((p) => p.playerId)).size === v.players.length, { message: "A player is listed twice" });
export const setPieceSchema = z.object({
  teamContext: z.enum(["OUR_TEAM", "OPPONENT"]), type: z.enum(["FREE_KICK", "PENALTY"]), ourPlayerId: z.string().min(1),
  xCoordinate: z.number().min(0).max(100).nullable().optional(), yCoordinate: z.number().min(0).max(100).nullable().optional(),
  shotZone: z.enum(["TOP_LEFT", "TOP_CENTER", "TOP_RIGHT", "MIDDLE_LEFT", "CENTER", "MIDDLE_RIGHT", "BOTTOM_LEFT", "BOTTOM_CENTER", "BOTTOM_RIGHT"]).nullable().optional(),
  outcome: z.enum(["GOAL", "SAVED", "MISSED", "BLOCKED", "CLEARED"]),
}).refine((v) => v.type === "FREE_KICK" ? v.xCoordinate != null && v.yCoordinate != null : Boolean(v.shotZone), { message: "Choose a pitch location for free kicks or a goal zone for penalties" });
export const squadPlanSchema = z.object({
  formation: z.enum(["4-3-3", "4-4-2", "4-2-3-1"]),
  starters: z.array(z.object({ playerId: z.string().min(1), position: footballPosition })).length(11),
  substitutes: z.array(z.string().min(1)).max(14), overrideReason: optionalText,
}).refine((v) => {
  const ids = [...v.starters.map((p) => p.playerId), ...v.substitutes];
  return new Set(ids).size === ids.length;
}, { message: "A player can only be selected once" });
export const squadRecommendationQuery = z.object({ formation: z.enum(["4-3-3", "4-4-2", "4-2-3-1"]).default("4-3-3") });

// ---- Stats ----
const range = {
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
};
export const trendQuery = z.object({
  groupBy: z.enum(["session", "week"]).default("session"),
  limit: z.coerce.number().int().min(1).max(200).default(20),
  ...range,
});
export const progressQuery = z.object({
  ...range,
  atRiskThreshold: z.coerce.number().min(0).max(100).default(60),
});
