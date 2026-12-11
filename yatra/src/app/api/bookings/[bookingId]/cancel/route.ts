// app/api/bookings/[bookingId]/cancel/route.ts

import connectDb from "../../../../../../src/lib/db";
import Booking from "../../../../../../src/models/booking.models";
import Trip from "../../../../../../src/models/Trip.models";
import { findPartnerBySessionId, getPartnerIdentityIds } from "../../../../../../src/lib/partnerAuth";
import { auth } from "../../../../../../src/auth";
import { NextRequest, NextResponse } from "next/server";

export async function POST(req: NextRequest, { params }: { params: Promise<{ bookingId: string }> }) {
  try {
    await connectDb();

    const session = await auth();
    if (!session?.user) {
      return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
    }

    const { bookingId } = await params;

    const booking = await Booking.findById(bookingId);

    if (!booking) {
      return NextResponse.json({ success: false, message: "Booking not found" }, { status: 404 });
    }

    let isOwner = booking.userId.toString() === session.user.id;
    if (!isOwner && session.user.role === "partner") {
      const partner = await findPartnerBySessionId(session.user.id);
      isOwner = getPartnerIdentityIds(partner, session.user.id).includes(
        booking.userId.toString()
      );
    }

    // Only the booking's own user (or an admin) can cancel it.
    if (!isOwner && session.user.role !== "admin") {
      return NextResponse.json({ success: false, message: "Not your booking" }, { status: 403 });
    }

    if (booking.bookingStatus === "cancelled") {
      return NextResponse.json(
        { success: false, message: "Booking already cancelled" },
        { status: 400 }
      );
    }

    // Atomically mark cancelled first so concurrent cancel requests cannot
    // decrement segmentOccupancy twice.
    const nextPaymentStatus = booking.paymentStatus === "paid" ? "refunded" : "failed";
    const updatedBooking = await Booking.findOneAndUpdate(
      { _id: bookingId, bookingStatus: { $ne: "cancelled" } },
      {
        $set: {
          bookingStatus: "cancelled",
          cancelledAt: new Date(),
          paymentStatus: nextPaymentStatus,
        },
      },
      { new: true }
    );

    if (!updatedBooking) {
      return NextResponse.json(
        { success: false, message: "Booking already cancelled" },
        { status: 400 }
      );
    }

    // Release the seats this booking held back onto the trip's segments.
    const segmentIndices = Array.from(
      { length: updatedBooking.alightIndex - updatedBooking.boardIndex },
      (_, i) => updatedBooking.boardIndex + i
    );

    const releaseInc: Record<string, number> = {};
    const releasePull: Record<string, { $in: number[] }> = {};
    const seatNumbers: number[] = Array.isArray(updatedBooking.seatNumbers)
      ? updatedBooking.seatNumbers
      : [];

    for (const i of segmentIndices) {
      releaseInc[`segmentOccupancy.${i}`] = -updatedBooking.seatsBooked;
      if (seatNumbers.length > 0) {
        releasePull[`segmentSeats.${i}`] = { $in: seatNumbers };
      }
    }

    const tripUpdate: Record<string, unknown> = { $inc: releaseInc };
    if (Object.keys(releasePull).length > 0) {
      tripUpdate.$pull = releasePull;
    }

    await Trip.updateOne({ _id: updatedBooking.tripId }, tripUpdate);

    return NextResponse.json(
      { success: true, message: "Booking cancelled, seats released" },
      { status: 200 }
    );
  } catch (error) {
    console.log(error);
    return NextResponse.json(
      { success: false, message: "Failed to cancel booking" },
      { status: 500 }
    );
  }
}