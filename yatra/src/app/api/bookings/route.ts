import { auth } from "../../../../src/auth";
import connectDb from "../../../../src/lib/db";
import Booking from "../../../../src/models/booking.models";
import { findPartnerBySessionId, getPartnerIdentityIds } from "../../../../src/lib/partnerAuth";
import { NextRequest, NextResponse } from "next/server";
import { POST as createBookingPost } from "./create/route";

export async function POST(req: NextRequest) {
    return createBookingPost(req);
}

export async function GET() {
    try {
        await connectDb();

        const session = await auth();

        if (!session?.user?.id) {
            return NextResponse.json(
                {
                    success: false,
                    message: "Unauthorized",
                },
                {
                    status: 401,
                }
            );
        }

        let userFilter: string | { $in: string[] } = session.user.id;
        if (session.user.role === "partner") {
            const partner = await findPartnerBySessionId(session.user.id);
            userFilter = { $in: getPartnerIdentityIds(partner, session.user.id) };
        }

        const bookings = await Booking.find({
            userId: userFilter,
        })
            .populate({ path: "boardStopId", select: "name city state" })
            .populate({ path: "alightStopId", select: "name city state" })
            .populate({
                path: "tripId",
                select: "departureDateTime arrivalDateTime status vehicleId routeId",
                populate: [
                    {
                        path: "vehicleId",
                        select: "vehicleNumber vehicleType brand model assignedPartnerId",
                        populate: {
                            path: "assignedPartnerId",
                            select: "name phone averageRating profilePhoto",
                        },
                    },
                    {
                        path: "routeId",
                        select: "distanceInKm estimatedDurationInMinutes",
                    },
                ],
            })
            .sort({
                createdAt: -1,
            });

        return NextResponse.json(
            {
                success: true,
                count: bookings.length,
                bookings,
            },
            {
                status: 200,
            }
        );
    } catch (error) {
        console.log(error);

        return NextResponse.json(
            {
                success: false,
                message: "Internal server error.",
            },
            {
                status: 500,
            }
        );
    }
}