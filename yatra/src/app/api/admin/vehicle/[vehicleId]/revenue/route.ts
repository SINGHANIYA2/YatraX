import mongoose from "mongoose";
import { auth } from "../../../../../../../src/auth";
import connectDb from "../../../../../../../src/lib/db";
import Admin from "../../../../../../../src/models/admin.models";
import Booking from "../../../../../../../src/models/booking.models";
import Trip from "../../../../../../../src/models/Trip.models";
import Vehicle from "../../../../../../../src/models/vehicle.models";
import { NextRequest, NextResponse } from "next/server";

export async function GET(
    req: NextRequest,
    { params }: { params: Promise<{ vehicleId: string }> }
) {
    try {
        await connectDb();

        const authSession = await auth();

        if (!authSession?.user?.email) {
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

        const admin = await Admin.findOne({
            email: authSession.user.email,
        });

        if (!admin) {
            return NextResponse.json(
                {
                    success: false,
                    message: "Admin not found.",
                },
                {
                    status: 404,
                }
            );
        }

        const { vehicleId } = await params;

        if (!mongoose.Types.ObjectId.isValid(vehicleId)) {
            return NextResponse.json(
                {
                    success: false,
                    message: "Invalid vehicle id.",
                },
                {
                    status: 400,
                }
            );
        }

        const vehicle = await Vehicle.findOne({
            _id: vehicleId,
            adminId: admin._id,
        }).select("_id");

        if (!vehicle) {
            return NextResponse.json(
                {
                    success: false,
                    message: "Vehicle not found.",
                },
                {
                    status: 404,
                }
            );
        }

        const tripIds = await Trip.find({
            vehicleId: vehicle._id,
        }).distinct("_id");

        const now = new Date();

        const startOfToday = new Date(now);
        startOfToday.setHours(0, 0, 0, 0);

        const startOfWeek = new Date(now);
        startOfWeek.setDate(now.getDate() - 7);

        const startOfMonth = new Date(
            now.getFullYear(),
            now.getMonth(),
            1
        );

        const completedBookings = await Booking.find({
            tripId: { $in: tripIds },
            paymentStatus: "paid",
            bookingStatus: { $ne: "cancelled" },
        });

        const totalRevenue = completedBookings.reduce(
            (sum, booking) => sum + (booking.totalFare ?? 0),
            0
        );

        const getEffectiveDate = (booking: { paidAt?: Date; createdAt: Date }) =>
            new Date(booking.paidAt ?? booking.createdAt);

        const todayRevenue = completedBookings
            .filter((booking) => getEffectiveDate(booking) >= startOfToday)
            .reduce((sum, booking) => sum + (booking.totalFare ?? 0), 0);

        const weeklyRevenue = completedBookings
            .filter((booking) => getEffectiveDate(booking) >= startOfWeek)
            .reduce((sum, booking) => sum + (booking.totalFare ?? 0), 0);

        const monthlyRevenue = completedBookings
            .filter((booking) => getEffectiveDate(booking) >= startOfMonth)
            .reduce((sum, booking) => sum + (booking.totalFare ?? 0), 0);

        const totalCompleted = completedBookings.length;

        const cancelledBookings = await Booking.countDocuments({
            tripId: { $in: tripIds },
            bookingStatus: "cancelled",
        });

        const averageFare =
            totalCompleted > 0
                ? totalRevenue / totalCompleted
                : 0;

        const recentTransactions = await Booking.find({
            tripId: { $in: tripIds },
            paymentStatus: "paid",
        })
            .sort({
                paidAt: -1,
                createdAt: -1,
            })
            .limit(10)
            .populate({
                path: "userId",
                select: "name",
            })
            .populate({
                path: "boardStopId",
                select: "name city",
            })
            .populate({
                path: "alightStopId",
                select: "name city",
            })
            .populate({
                path: "tripId",
                select: "departureDateTime vehicleId",
                populate: {
                    path: "vehicleId",
                    select: "vehicleNumber assignedPartnerId",
                    populate: {
                        path: "assignedPartnerId",
                        select: "name",
                    },
                },
            });

        return NextResponse.json(
            {
                success: true,

                summary: {
                    totalRevenue,
                    todayRevenue,
                    weeklyRevenue,
                    monthlyRevenue,
                    averageFare,
                    totalCompleted,
                    cancelledBookings,
                },

                recentTransactions,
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
                message:
                    "Internal server error.",
            },
            {
                status: 500,
            }
        );
    }
}