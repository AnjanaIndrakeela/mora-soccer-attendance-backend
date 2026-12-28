import type { Prisma } from "../generated/prisma/client.js";
import { uploadPlayerImage } from "../lib/cloudinary.js";
import { conflict, notFound } from "../lib/http-error.js";
import { prisma } from "../lib/prisma.js";
import { setPrimaryPosition } from "./player.service.js";
import type { MyProfileInput } from "./me.service.js";

export async function getMyLatestProfileChange(playerId: string) {
  return prisma.profileChangeRequest.findFirst({
    where: { playerId },
    orderBy: { submittedAt: "desc" },
    select: { id: true, proposed: true, submittedAt: true, approvalStatus: true, rejectionReason: true },
  });
}

/** Stores the newest proposal without changing the player's visible roster data. */
export async function submitProfileChange(playerId: string, input: MyProfileInput, photo?: Express.Multer.File) {
  const { removeProfilePic, ...fields } = input;
  const proposed: Record<string, unknown> = { ...fields };
  if (photo) proposed.profilePicUrl = await uploadPlayerImage(photo);
  else if (removeProfilePic) proposed.profilePicUrl = null;

  const serialized = JSON.parse(JSON.stringify(proposed)) as Prisma.InputJsonObject;
  return prisma.$transaction(async (tx) => {
    const pending = await tx.profileChangeRequest.findFirst({ where: { playerId, approvalStatus: "PENDING" }, orderBy: { submittedAt: "desc" } });
    if (pending) {
      return tx.profileChangeRequest.update({ where: { id: pending.id }, data: { proposed: serialized, submittedAt: new Date() } });
    }
    return tx.profileChangeRequest.create({ data: { playerId, proposed: serialized } });
  });
}

export function listPendingProfileChanges() {
  return prisma.profileChangeRequest.findMany({
    where: { approvalStatus: "PENDING" },
    orderBy: { submittedAt: "asc" },
    select: {
      id: true,
      proposed: true,
      submittedAt: true,
      player: {
        select: {
          id: true,
          name: true,
          indexNo: true,
          jerseyNumber: true,
          position: true,
          heightCm: true,
          weightKg: true,
          birthday: true,
          batch: true,
          department: true,
          faculty: true,
          contactNo: true,
          profilePicUrl: true,
          user: { select: { email: true } },
        },
      },
    },
  });
}

export async function approveProfileChange(id: string, reviewerId: string) {
  return prisma.$transaction(async (tx) => {
    const request = await tx.profileChangeRequest.findUnique({ where: { id } });
    if (!request) throw notFound("Profile change request");
    if (request.approvalStatus !== "PENDING") throw conflict("This profile change has already been reviewed");

    const proposed = request.proposed as Record<string, unknown>;
    const data: Prisma.PlayerUpdateInput = {};
    if (Object.hasOwn(proposed, "name")) data.name = proposed.name as string;
    const nullableStringFields = ["position", "department", "faculty", "contactNo"] as const;
    for (const field of nullableStringFields) {
      if (Object.hasOwn(proposed, field)) data[field] = proposed[field] as string | null;
    }
    const numericFields = ["jerseyNumber", "heightCm", "weightKg"] as const;
    for (const field of numericFields) {
      if (Object.hasOwn(proposed, field)) data[field] = proposed[field] as number | null;
    }
    if (Object.hasOwn(proposed, "birthday")) {
      data.birthday = proposed.birthday == null ? null : new Date(String(proposed.birthday));
    }
    if (Object.hasOwn(proposed, "profilePicUrl")) data.profilePicUrl = proposed.profilePicUrl as string | null;

    await tx.player.update({ where: { id: request.playerId }, data });
    if (Object.hasOwn(proposed, "position")) await setPrimaryPosition(tx, request.playerId, data.position as string | null);
    await tx.profileChangeRequest.update({
      where: { id },
      data: { approvalStatus: "APPROVED", reviewedAt: new Date(), reviewedById: reviewerId, rejectionReason: null },
    });
    return { id, approvalStatus: "APPROVED" as const };
  });
}

export async function rejectProfileChange(id: string, reviewerId: string, reason: string) {
  const result = await prisma.profileChangeRequest.updateMany({
    where: { id, approvalStatus: "PENDING" },
    data: { approvalStatus: "REJECTED", rejectionReason: reason, reviewedAt: new Date(), reviewedById: reviewerId },
  });
  if (!result.count) {
    const exists = await prisma.profileChangeRequest.findUnique({ where: { id }, select: { id: true } });
    if (!exists) throw notFound("Profile change request");
    throw conflict("This profile change has already been reviewed");
  }
  return { id, approvalStatus: "REJECTED" as const };
}
