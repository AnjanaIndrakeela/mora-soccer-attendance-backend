ALTER TABLE "Player" ADD COLUMN "heightCm" INTEGER, ADD COLUMN "weightKg" INTEGER;
ALTER TABLE "Match" ADD COLUMN "formation" TEXT;
ALTER TABLE "MatchAppearance"
  ADD COLUMN "started" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "substitute" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "minutes" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "goals" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "shots" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "shotsOnTarget" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "coachRating" INTEGER;

CREATE TABLE "PlayerPosition" (
  "id" TEXT NOT NULL,
  "playerId" TEXT NOT NULL,
  "position" TEXT NOT NULL,
  "isPrimary" BOOLEAN NOT NULL DEFAULT false,
  CONSTRAINT "PlayerPosition_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PlayerPosition_playerId_position_key" ON "PlayerPosition"("playerId", "position");
CREATE INDEX "PlayerPosition_position_idx" ON "PlayerPosition"("position");
ALTER TABLE "PlayerPosition" ADD CONSTRAINT "PlayerPosition_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "Player"("id") ON DELETE CASCADE ON UPDATE CASCADE;
INSERT INTO "PlayerPosition" ("id", "playerId", "position", "isPrimary")
  SELECT 'legacy_' || "id", "id", UPPER("position"), true FROM "Player" WHERE "position" IS NOT NULL AND BTRIM("position") <> '';

CREATE TYPE "AvailabilityStatus" AS ENUM ('AVAILABLE', 'DOUBTFUL', 'INJURED', 'SUSPENDED', 'ACADEMIC', 'PERSONAL', 'OTHER');
CREATE TABLE "PlayerAvailability" (
  "id" TEXT NOT NULL,
  "matchId" TEXT NOT NULL,
  "playerId" TEXT NOT NULL,
  "status" "AvailabilityStatus" NOT NULL,
  "reason" TEXT,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PlayerAvailability_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PlayerAvailability_matchId_playerId_key" ON "PlayerAvailability"("matchId", "playerId");
CREATE INDEX "PlayerAvailability_playerId_idx" ON "PlayerAvailability"("playerId");
ALTER TABLE "PlayerAvailability" ADD CONSTRAINT "PlayerAvailability_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "Match"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PlayerAvailability" ADD CONSTRAINT "PlayerAvailability_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "Player"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TYPE "SetPieceTeamContext" AS ENUM ('OUR_TEAM', 'OPPONENT');
CREATE TYPE "SetPieceType" AS ENUM ('FREE_KICK', 'PENALTY');
CREATE TYPE "SetPieceOutcome" AS ENUM ('GOAL', 'SAVED', 'MISSED', 'BLOCKED', 'CLEARED');
CREATE TABLE "SetPieceEvent" (
  "id" TEXT NOT NULL,
  "matchId" TEXT NOT NULL,
  "teamContext" "SetPieceTeamContext" NOT NULL,
  "type" "SetPieceType" NOT NULL,
  "ourPlayerId" TEXT NOT NULL,
  "xCoordinate" DOUBLE PRECISION,
  "yCoordinate" DOUBLE PRECISION,
  "shotZone" TEXT,
  "outcome" "SetPieceOutcome" NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SetPieceEvent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "SetPieceEvent_matchId_teamContext_type_idx" ON "SetPieceEvent"("matchId", "teamContext", "type");
CREATE INDEX "SetPieceEvent_ourPlayerId_type_idx" ON "SetPieceEvent"("ourPlayerId", "type");
ALTER TABLE "SetPieceEvent" ADD CONSTRAINT "SetPieceEvent_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "Match"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SetPieceEvent" ADD CONSTRAINT "SetPieceEvent_ourPlayerId_fkey" FOREIGN KEY ("ourPlayerId") REFERENCES "Player"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "SquadPlan" (
  "id" TEXT NOT NULL,
  "matchId" TEXT NOT NULL,
  "formation" TEXT NOT NULL,
  "starters" JSONB NOT NULL,
  "substitutes" JSONB NOT NULL,
  "overrideReason" TEXT,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "SquadPlan_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "SquadPlan_matchId_key" ON "SquadPlan"("matchId");
ALTER TABLE "SquadPlan" ADD CONSTRAINT "SquadPlan_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "Match"("id") ON DELETE CASCADE ON UPDATE CASCADE;
