-- CreateEnum
CREATE TYPE "ApprovalStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "BatchListStatus" AS ENUM ('SUBMITTED', 'APPROVED', 'REJECTED');

-- AlterEnum
ALTER TYPE "NotificationKind" ADD VALUE 'MATCH_CREATED';

-- AlterTable
ALTER TABLE "Match" ADD COLUMN     "approvalReviewedAt" TIMESTAMPTZ(3),
ADD COLUMN     "approvalReviewedById" TEXT,
ADD COLUMN     "approvalStatus" "ApprovalStatus" NOT NULL DEFAULT 'APPROVED',
ADD COLUMN     "createdById" TEXT,
ADD COLUMN     "rejectionReason" TEXT;

-- AlterTable
ALTER TABLE "Notification" ADD COLUMN     "matchId" TEXT,
ADD COLUMN     "opponent" TEXT;

-- AlterTable
ALTER TABLE "PlayerAvailability" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "Session" ADD COLUMN     "approvalReviewedAt" TIMESTAMPTZ(3),
ADD COLUMN     "approvalReviewedById" TEXT,
ADD COLUMN     "approvalStatus" "ApprovalStatus" NOT NULL DEFAULT 'APPROVED',
ADD COLUMN     "rejectionReason" TEXT;

-- CreateTable
CREATE TABLE "BatchAttendanceList" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "batch" TEXT NOT NULL,
    "batchKey" TEXT NOT NULL,
    "status" "BatchListStatus" NOT NULL DEFAULT 'SUBMITTED',
    "note" TEXT,
    "submittedById" TEXT,
    "submittedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMPTZ(3),

    CONSTRAINT "BatchAttendanceList_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "BatchAttendanceList_status_idx" ON "BatchAttendanceList"("status");

-- CreateIndex
CREATE UNIQUE INDEX "BatchAttendanceList_sessionId_batchKey_key" ON "BatchAttendanceList"("sessionId", "batchKey");

-- CreateIndex
CREATE INDEX "Match_approvalStatus_idx" ON "Match"("approvalStatus");

-- CreateIndex
CREATE INDEX "Session_approvalStatus_idx" ON "Session"("approvalStatus");

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_approvalReviewedById_fkey" FOREIGN KEY ("approvalReviewedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Match" ADD CONSTRAINT "Match_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Match" ADD CONSTRAINT "Match_approvalReviewedById_fkey" FOREIGN KEY ("approvalReviewedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BatchAttendanceList" ADD CONSTRAINT "BatchAttendanceList_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BatchAttendanceList" ADD CONSTRAINT "BatchAttendanceList_submittedById_fkey" FOREIGN KEY ("submittedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BatchAttendanceList" ADD CONSTRAINT "BatchAttendanceList_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

