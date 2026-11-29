ALTER TABLE "Session"
  ADD COLUMN "googleFormId" TEXT,
  ADD COLUMN "googleFormUrl" TEXT;

CREATE UNIQUE INDEX "Session_googleFormId_key" ON "Session"("googleFormId");

ALTER TABLE "AttendanceRecord"
  ADD COLUMN "reportedPresent" BOOLEAN,
  ADD COLUMN "specialNote" TEXT,
  ADD COLUMN "googleFormResponseId" TEXT;

CREATE UNIQUE INDEX "AttendanceRecord_googleFormResponseId_key" ON "AttendanceRecord"("googleFormResponseId");
