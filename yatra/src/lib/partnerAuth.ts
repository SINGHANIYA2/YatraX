import mongoose from "mongoose";
import Partner, { IPartner } from "../models/partner.models";

/**
 * Resolves a Partner document from either Partner._id (set by NextAuth for
 * partner sessions) or Partner.userId (for sessions created prior to approval).
 */
export async function findPartnerBySessionId(
  id: string | undefined | null
): Promise<IPartner | null> {
  if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;

  return Partner.findOne({
    $or: [{ _id: id }, { userId: id }],
  });
}

/**
 * Returns all valid user/partner ObjectId strings associated with a partner
 * session so personal bookings made either before or after partner approval
 * are included.
 */
export function getPartnerIdentityIds(
  partner: Pick<IPartner, "_id" | "userId"> | null | undefined,
  sessionUserId: string
): string[] {
  const ids = new Set<string>();
  if (sessionUserId) ids.add(sessionUserId);
  if (partner?._id) ids.add(partner._id.toString());
  if (partner?.userId) ids.add(partner.userId.toString());
  return Array.from(ids);
}
