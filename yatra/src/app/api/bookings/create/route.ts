// app/api/bookings/create/route.ts

import connectDb from "../../../../../src/lib/db";
import Trip from "../../../../../src/models/Trip.models";
import Booking from "../../../../../src/models/booking.models";
import { auth } from "../../../../../src/auth";
import { calcFarePerPassenger } from "../../../../../src/lib/fare";
import {
    computeLegDistanceKm,
    getAvailableSeatsForRange,
    normalizeSegmentSeats,
} from "../../../../../src/lib/tripSeats";
import { NextRequest, NextResponse } from "next/server";

interface PassengerInput {
    name: string;
    age: number;
    gender: "male" | "female" | "other";
}

export async function POST(req: NextRequest) {
    try {
        await connectDb();

        const session = await auth();
        if (!session?.user) {
            return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
        }

        const {
            tripId,
            boardStopId,
            alightStopId,
            passengers,
            paymentMethod,
            selectedSeats,
        }: {
            tripId: string;
            boardStopId: string;
            alightStopId: string;
            passengers: PassengerInput[];
            paymentMethod: "upi" | "card" | "wallet" | "netbanking";
            selectedSeats?: number[];
        } = await req.json();

        if (!tripId || !boardStopId || !alightStopId || !passengers?.length || !paymentMethod) {
            return NextResponse.json(
                { success: false, message: "Missing required booking details" },
                { status: 400 }
            );
        }

        const seatsRequested = passengers.length;
        const hasExplicitSeats = Array.isArray(selectedSeats) && selectedSeats.length > 0;

        if (hasExplicitSeats) {
            const uniqueSeats = Array.from(new Set(selectedSeats));
            if (
                uniqueSeats.length !== seatsRequested ||
                uniqueSeats.some((s) => !Number.isInteger(s) || s < 1)
            ) {
                return NextResponse.json(
                    {
                        success: false,
                        message: `Please select ${seatsRequested} valid distinct seat(s)`,
                    },
                    { status: 400 }
                );
            }
        }

        const trip = await Trip.findById(tripId)
            .populate({
                path: "stops",
                select: "name city latitude longitude",
            })
            .populate({ path: "vehicleId", select: "vehicleType" });

        if (!trip || (trip.status !== "scheduled" && trip.status !== "running")) {
            return NextResponse.json(
                { success: false, message: "Trip not found or no longer available" },
                { status: 404 }
            );
        }

        // Recompute board/alight indices server-side from the trip's own stop
        // list — never trust client-supplied indices, since a tampered index
        // could point at the wrong segment and dodge the availability check.
        type PopulatedStop = {
            _id: { toString(): string };
            name: string;
            city?: string;
            latitude?: number;
            longitude?: number;
        };
        const stops = trip.stops as unknown as PopulatedStop[];
        const stopIds = stops.map((s) => s._id.toString());
        const boardIndex = stopIds.indexOf(boardStopId);
        const alightIndex = stopIds.indexOf(alightStopId);

        if (boardIndex === -1 || alightIndex === -1 || boardIndex >= alightIndex) {
            return NextResponse.json(
                { success: false, message: "Invalid board/alight stops for this trip" },
                { status: 400 }
            );
        }

        const numSegments = Math.max(trip.stops.length - 1, 0);
        const segmentIndices = Array.from(
            { length: alightIndex - boardIndex },
            (_, i) => boardIndex + i
        );

        // Backfill segmentSeats / segmentOccupancy for any legacy Trip document
        // created before per-seat segment tracking was introduced.
        if (
            !Array.isArray(trip.segmentSeats) ||
            trip.segmentSeats.length < numSegments ||
            !Array.isArray(trip.segmentOccupancy) ||
            trip.segmentOccupancy.length < numSegments
        ) {
            const normalizedSeats = normalizeSegmentSeats(
                trip.stops.length,
                trip.seatingCapacity,
                trip.segmentSeats,
                trip.segmentOccupancy
            );
            const normalizedOcc = normalizedSeats.map((seats) => seats.length);

            await Trip.updateOne(
                {
                    _id: trip._id,
                    $or: [
                        { segmentSeats: { $exists: false } },
                        { [`segmentSeats.${numSegments - 1}`]: { $exists: false } },
                        { [`segmentOccupancy.${numSegments - 1}`]: { $exists: false } },
                    ],
                },
                {
                    $set: {
                        segmentSeats: normalizedSeats,
                        segmentOccupancy: normalizedOcc,
                    },
                }
            );
        }

        // --- Atomic seat-level reserve ---
        // A physical seat is reserved ONLY on the segments [boardIndex .. alightIndex - 1],
        // so the exact same seat remains available on all non-overlapping legs
        // (e.g. booked A->B remains bookable B->C, B->D, C->D).
        let assignedSeats: number[] = [];
        let reserved = false;
        const maxAttempts = hasExplicitSeats ? 1 : 3;

        for (let attempt = 0; attempt < maxAttempts; attempt++) {
            const freshTrip =
                attempt === 0 &&
                Array.isArray(trip.segmentSeats) &&
                trip.segmentSeats.length >= numSegments
                    ? trip
                    : await Trip.findById(trip._id).select(
                          "seatingCapacity segmentSeats segmentOccupancy status stops"
                      );

            if (!freshTrip || (freshTrip.status !== "scheduled" && freshTrip.status !== "running")) {
                return NextResponse.json(
                    { success: false, message: "Trip is no longer available for booking" },
                    { status: 409 }
                );
            }

            const { availableSeatNumbers } = getAvailableSeatsForRange({
                stopCount: trip.stops.length,
                seatingCapacity: freshTrip.seatingCapacity,
                segmentSeats: freshTrip.segmentSeats,
                segmentOccupancy: freshTrip.segmentOccupancy,
                boardIndex,
                alightIndex,
            });

            if (hasExplicitSeats) {
                const requested = selectedSeats!;
                const outOfRange = requested.some((s) => s < 1 || s > freshTrip.seatingCapacity);
                if (outOfRange) {
                    return NextResponse.json(
                        {
                            success: false,
                            message: `Seat numbers must be between 1 and ${freshTrip.seatingCapacity}`,
                        },
                        { status: 400 }
                    );
                }

                const unavailable = requested.filter((s) => !availableSeatNumbers.includes(s));
                if (unavailable.length > 0) {
                    return NextResponse.json(
                        {
                            success: false,
                            message: `Seat(s) ${unavailable.join(", ")} are already booked on this route segment`,
                        },
                        { status: 409 }
                    );
                }
                assignedSeats = [...requested].sort((a, b) => a - b);
            } else {
                if (availableSeatNumbers.length < seatsRequested) {
                    return NextResponse.json(
                        {
                            success: false,
                            message: "Not enough seats available on this segment — please search again",
                        },
                        { status: 409 }
                    );
                }
                assignedSeats = availableSeatNumbers.slice(0, seatsRequested);
            }

            const filter: Record<string, unknown> = {
                _id: trip._id,
                status: { $in: ["scheduled", "running"] },
            };
            const inc: Record<string, number> = {};
            const push: Record<string, { $each: number[] }> = {};

            for (const i of segmentIndices) {
                filter[`segmentSeats.${i}`] = { $nin: assignedSeats };
                filter[`segmentOccupancy.${i}`] = {
                    $lte: freshTrip.seatingCapacity - seatsRequested,
                };
                inc[`segmentOccupancy.${i}`] = seatsRequested;
                push[`segmentSeats.${i}`] = { $each: assignedSeats };
            }

            const reserveResult = await Trip.updateOne(filter, {
                $inc: inc,
                $push: push,
            });

            if (reserveResult.matchedCount > 0) {
                reserved = true;
                break;
            }
        }

        if (!reserved) {
            return NextResponse.json(
                {
                    success: false,
                    message: "Seats just got taken on this segment — please search again",
                },
                { status: 409 }
            );
        }

        // --- Compute fare server-side (never trust a client-supplied fare) ---
        const boardStop = stops[boardIndex];
        const alightStop = stops[alightIndex];

        const distanceKm = computeLegDistanceKm(stops, boardIndex, alightIndex);

        const vehicleType = (trip.vehicleId as unknown as { vehicleType: "bike" | "auto" | "cab" | "bus" }).vehicleType;
        const farePerPassenger = calcFarePerPassenger(vehicleType, distanceKm);
        const totalFare = farePerPassenger * seatsRequested;

        let booking;
        try {
            booking = await Booking.create({
                tripId: trip._id,
                userId: session.user.id,
                boardStopId,
                alightStopId,
                boardIndex,
                alightIndex,
                passengers,
                seatsBooked: seatsRequested,
                seatNumbers: assignedSeats,
                distanceKm,
                farePerPassenger,
                totalFare,
                paymentMethod,
                paymentStatus: "pending",
                bookingStatus: "confirmed",
            });
        } catch (bookingCreateError) {
            // Roll back both segmentOccupancy and segmentSeats if Booking.create fails.
            const releaseInc: Record<string, number> = {};
            const releasePull: Record<string, { $in: number[] }> = {};
            for (const i of segmentIndices) {
                releaseInc[`segmentOccupancy.${i}`] = -seatsRequested;
                releasePull[`segmentSeats.${i}`] = { $in: assignedSeats };
            }
            await Trip.updateOne(
                { _id: trip._id },
                { $inc: releaseInc, $pull: releasePull }
            );

            throw bookingCreateError;
        }

        return NextResponse.json(
            {
                success: true,
                booking: {
                    id: booking._id,
                    tripId: trip._id,
                    boardStopName: boardStop.name,
                    alightStopName: alightStop.name,
                    distanceKm,
                    farePerPassenger,
                    totalFare,
                    seatsBooked: seatsRequested,
                    seatNumbers: assignedSeats,
                    paymentStatus: booking.paymentStatus,
                },
            },
            { status: 201 }
        );
    } catch (error) {
        console.log(error);
        return NextResponse.json(
            { success: false, message: "Failed to create booking" },
            { status: 500 }
        );
    }
}