
import { NextRequest, NextResponse } from "next/server";
import mongoose from "mongoose";

import { auth } from "../../../../../src/auth";
import connectDb from "../../../../../src/lib/db";
import Booking from "../../../../../src/models/booking.models";
import { findPartnerBySessionId, getPartnerIdentityIds } from "../../../../../src/lib/partnerAuth";

export async function GET(
    req: NextRequest,
    { params }: { params: Promise<{ bookingId: string }> }
) {
    try {
        await connectDb();

        const session = await auth();

        if (!session?.user?.id || !session.user.role) {
            return NextResponse.json(
                { success: false, message: "Unauthorized" },
                { status: 401 }
            );
        }

        const { bookingId } = await params;

        if (!mongoose.Types.ObjectId.isValid(bookingId)) {
            return NextResponse.json(
                { success: false, message: "Invalid booking ID" },
                { status: 400 }
            );
        }

        type PopulatedBookingDoc = {
            _id: unknown;
            userId?: { _id?: unknown } | unknown;
            boardStopId?: unknown;
            alightStopId?: unknown;
            seatsBooked: number;
            seatNumbers?: number[];
            distanceKm?: number;
            farePerPassenger?: number;
            totalFare: number;
            paymentStatus: string;
            bookingStatus: string;
            createdAt: Date;
            paidAt?: Date;
            cancelledAt?: Date;
            tripId?: {
                status?: string;
                departureDateTime?: Date;
                arrivalDateTime?: Date;
                vehicleId?: {
                    _id?: unknown;
                    currentLatitude?: number | null;
                    currentLongitude?: number | null;
                    isOnline?: boolean;
                    assignedPartnerId?: {
                        _id?: unknown;
                        isOnline?: boolean;
                    } | null;
                } | null;
                routeId?: {
                    locations?: unknown[];
                    distanceInKm?: number;
                    estimatedDurationInMinutes?: number;
                } | null;
            } | null;
        };

        const booking = (await Booking.findById(bookingId)
            .populate({ path: "boardStopId", select: "name city state latitude longitude" })
            .populate({ path: "alightStopId", select: "name city state latitude longitude" })
            .populate({
                path: "tripId",
                select: "departureDateTime arrivalDateTime status stops routeId vehicleId",
                populate: [
                    {
                        path: "vehicleId",
                        select: "vehicleNumber vehicleType brand model seatingCapacity availableSeats currentLatitude currentLongitude isOnline assignedPartnerId",
                        populate: {
                            path: "assignedPartnerId",
                            select: "name phone averageRating profilePhoto isOnline userId",
                        },
                    },
                    {
                        path: "routeId",
                        select: "distanceInKm estimatedDurationInMinutes geometry locations",
                        populate: {
                            path: "locations",
                            select: "name city latitude longitude",
                        },
                    },
                ],
            })
            .lean()) as PopulatedBookingDoc | null;

        if (!booking) {
            return NextResponse.json(
                { success: false, message: "Booking not found" },
                { status: 404 }
            );
        }

        const userId = String(session.user.id);
        const role = session.user.role;

        const bookingUserId = String(
            (booking.userId && typeof booking.userId === "object" && "_id" in booking.userId
                ? booking.userId._id
                : booking.userId) ?? ""
        );

        let isOwner = bookingUserId === userId;
        const isAdmin = role === "admin";
        let isAssignedPartner = false;

        if (role === "partner") {
            const partnerRecord = await findPartnerBySessionId(userId);
            isOwner = getPartnerIdentityIds(partnerRecord, userId).includes(bookingUserId);

            if (partnerRecord) {
                const trip = booking.tripId;
                const bookingVehicleId = String(
                    trip?.vehicleId?._id ?? trip?.vehicleId ?? ""
                );
                const assignedVehicleId = String(
                    partnerRecord.assignedVehicleId ?? ""
                );
                const bookingPartnerId = String(
                    trip?.vehicleId?.assignedPartnerId?._id ??
                    trip?.vehicleId?.assignedPartnerId ??
                    ""
                );

                isAssignedPartner =
                    (!!assignedVehicleId && assignedVehicleId === bookingVehicleId) ||
                    bookingPartnerId === String(partnerRecord._id);
            }
        }

        if (!isOwner && !isAdmin && !isAssignedPartner) {
            return NextResponse.json(
                {
                    success: false,
                    message: "You are not authorized to view this booking",
                },
                { status: 403 }
            );
        }

        const trip = booking.tripId;
        const vehicle = trip?.vehicleId;
        const route = trip?.routeId;
        const partner = vehicle?.assignedPartnerId;

        const timeline: { status: string; time: Date | string }[] = [
            { status: "Booked", time: booking.createdAt },
        ];

        if (booking.paidAt) {
            timeline.push({ status: "Paid", time: booking.paidAt });
        }
        if (booking.cancelledAt) {
            timeline.push({ status: "Cancelled", time: booking.cancelledAt });
        }

        timeline.sort(
            (a, b) => new Date(a.time).getTime() - new Date(b.time).getTime()
        );

        const canCancel =
            booking.bookingStatus !== "cancelled" &&
            trip?.status !== "completed" &&
            trip?.status !== "cancelled";

        const canCallPartner =
            booking.bookingStatus !== "cancelled" &&
            trip?.status !== "completed" &&
            trip?.status !== "cancelled";

        const canTrack =
            booking.bookingStatus !== "cancelled" &&
            trip?.status === "running";

        const partnerLocation =
            canTrack && vehicle
                ? {
                      latitude: vehicle.currentLatitude,
                      longitude: vehicle.currentLongitude,
                      isOnline: vehicle.isOnline ?? partner?.isOnline ?? false,
                  }
                : null;

        return NextResponse.json(
            {
                success: true,
                booking,
                timeline,
                canCancel,
                canCallPartner,
                canTrack,
                partnerLocation,
                rideSummary: {
                    status: booking.bookingStatus === "cancelled" ? "cancelled" : (trip?.status ?? "scheduled"),
                    seatsBooked: booking.seatsBooked,
                    seatNumbers: booking.seatNumbers ?? [],
                    scheduledStartAt: trip?.departureDateTime ?? null,
                    scheduledEndAt: trip?.arrivalDateTime ?? null,
                },
                routeSummary: {
                    totalStops: route?.locations?.length ?? 0,
                    distance: booking.distanceKm ?? route?.distanceInKm ?? 0,
                    estimatedDuration: route?.estimatedDurationInMinutes ?? 0,
                },
                fareSummary: {
                    baseFare: booking.farePerPassenger ?? booking.totalFare,
                    tax: 0,
                    discount: 0,
                    total: booking.totalFare,
                    paymentStatus: booking.paymentStatus,
                },
            },
            { status: 200 }
        );
    } catch (error) {
        console.error("GET /api/bookings/[bookingId] error:", error);

        return NextResponse.json(
            {
                success: false,
                message: "Internal server error",
            },
            { status: 500 }
        );
    }
}
