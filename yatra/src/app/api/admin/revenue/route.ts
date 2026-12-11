import { auth } from "../../../../../src/auth";
import connectDb from "../../../../../src/lib/db";
import Admin from "../../../../../src/models/admin.models";
import Booking from "../../../../../src/models/booking.models";
import Trip from "../../../../../src/models/Trip.models";
import Vehicle from "../../../../../src/models/vehicle.models";
import { NextResponse } from "next/server";

export async function GET() {
    try {
        await connectDb();

        const session = await auth();

        if (!session?.user?.email) {
            return NextResponse.json(
                { success: false, message: "Unauthorized" },
                { status: 401 }
            );
        }

        const admin = await Admin.findOne({ email: session.user.email });

        if (!admin) {
            return NextResponse.json(
                { success: false, message: "Admin not found" },
                { status: 404 }
            );
        }

        // Every booking belongs to a trip on a vehicle owned by this admin,
        // so scope everything through this admin's trip IDs.
        const adminVehicleIds = await Vehicle.find({
            adminId: admin._id,
        }).distinct("_id");

        const adminTripIds = await Trip.find({
            $or: [
                { adminId: admin._id },
                { vehicleId: { $in: adminVehicleIds } },
            ],
        }).distinct("_id");

        const today = new Date();
        today.setHours(0, 0, 0, 0);

        const monthStart = new Date(today.getFullYear(), today.getMonth(), 1);

        const sixMonthsAgo = new Date(today);
        sixMonthsAgo.setMonth(sixMonthsAgo.getMonth() - 5);
        sixMonthsAgo.setDate(1);
        sixMonthsAgo.setHours(0, 0, 0, 0);

        const baseMatch = {
            tripId: { $in: adminTripIds },
            paymentStatus: "paid",
            bookingStatus: { $ne: "cancelled" },
        };

        const [totalAgg, monthAgg, todayAgg, prevMonthAgg] = await Promise.all([
            Booking.aggregate([
                { $match: baseMatch },
                {
                    $group: {
                        _id: null,
                        revenue: { $sum: { $ifNull: ["$totalFare", 0] } },
                        count: { $sum: 1 },
                    },
                },
            ]),

            Booking.aggregate([
                { $match: baseMatch },
                { $addFields: { effectiveDate: { $ifNull: ["$paidAt", "$createdAt"] } } },
                { $match: { effectiveDate: { $gte: monthStart } } },
                { $group: { _id: null, revenue: { $sum: { $ifNull: ["$totalFare", 0] } } } },
            ]),

            Booking.aggregate([
                { $match: baseMatch },
                { $addFields: { effectiveDate: { $ifNull: ["$paidAt", "$createdAt"] } } },
                { $match: { effectiveDate: { $gte: today } } },
                { $group: { _id: null, revenue: { $sum: { $ifNull: ["$totalFare", 0] } } } },
            ]),

            // previous calendar month, for month-over-month growth
            Booking.aggregate([
                { $match: baseMatch },
                { $addFields: { effectiveDate: { $ifNull: ["$paidAt", "$createdAt"] } } },
                {
                    $match: {
                        effectiveDate: {
                            $gte: new Date(today.getFullYear(), today.getMonth() - 1, 1),
                            $lt: monthStart,
                        },
                    },
                },
                { $group: { _id: null, revenue: { $sum: { $ifNull: ["$totalFare", 0] } } } },
            ]),
        ]);

        const totalRevenue = totalAgg[0]?.revenue ?? 0;
        const totalBookings = totalAgg[0]?.count ?? 0;
        const monthlyRevenue = monthAgg[0]?.revenue ?? 0;
        const todayRevenue = todayAgg[0]?.revenue ?? 0;
        const prevMonthRevenue = prevMonthAgg[0]?.revenue ?? 0;

        const growthRate =
            prevMonthRevenue > 0
                ? ((monthlyRevenue - prevMonthRevenue) / prevMonthRevenue) * 100
                : monthlyRevenue > 0
                ? 100
                : 0;

        // Last 6 months chart data
        const monthlyBuckets = await Booking.aggregate([
            { $match: baseMatch },
            { $addFields: { effectiveDate: { $ifNull: ["$paidAt", "$createdAt"] } } },
            {
                $match: {
                    effectiveDate: { $gte: sixMonthsAgo },
                },
            },
            {
                $group: {
                    _id: { year: { $year: "$effectiveDate" }, month: { $month: "$effectiveDate" } },
                    revenue: { $sum: { $ifNull: ["$totalFare", 0] } },
                },
            },
            { $sort: { "_id.year": 1, "_id.month": 1 } },
        ]);

        const monthNames = [
            "Jan", "Feb", "Mar", "Apr", "May", "Jun",
            "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
        ];

        // Build a full 6-month range so months with zero revenue still show up
        const chartData: { month: string; revenue: number }[] = [];
        for (let i = 5; i >= 0; i--) {
            const d = new Date(today.getFullYear(), today.getMonth() - i, 1);
            const match = monthlyBuckets.find(
                (b) => b._id.year === d.getFullYear() && b._id.month === d.getMonth() + 1
            );
            chartData.push({
                month: monthNames[d.getMonth()],
                revenue: match?.revenue ?? 0,
            });
        }

        // Recent transactions
        const recentBookings = await Booking.find({
            tripId: { $in: adminTripIds },
        })
            .sort({ createdAt: -1 })
            .limit(10)
            .populate({ path: "userId", select: "name" })
            .populate({
                path: "tripId",
                select: "vehicleId",
                populate: { path: "vehicleId", select: "vehicleNumber" },
            });

        const transactions = recentBookings.map((b) => {
            const populatedTrip = b.tripId as
                | { vehicleId?: { vehicleNumber?: string } }
                | null
                | undefined;
            const populatedUser = b.userId as { name?: string } | null | undefined;
            return {
                id: `TXN${b._id.toString().slice(-6).toUpperCase()}`,
                bookingId: `BK${b._id.toString().slice(-6).toUpperCase()}`,
                vehicle: populatedTrip?.vehicleId?.vehicleNumber ?? "—",
                customer: populatedUser?.name ?? "—",
                amount: b.totalFare ?? 0,
                status:
                    b.paymentStatus === "paid"
                        ? "Paid"
                        : b.paymentStatus === "refunded"
                        ? "Refunded"
                        : b.paymentStatus === "failed"
                        ? "Failed"
                        : "Pending",
                date: new Date(b.createdAt).toLocaleDateString("en-IN", {
                    day: "2-digit",
                    month: "short",
                    year: "numeric",
                }),
            };
        });

        return NextResponse.json({
            success: true,
            stats: {
                totalRevenue,
                monthlyRevenue,
                todayRevenue,
                growthRate: Math.round(growthRate * 10) / 10,
                totalBookings,
            },
            chartData,
            transactions,
        });
    } catch (error) {
        console.error(error);
        return NextResponse.json(
            { success: false, message: "Internal Server Error" },
            { status: 500 }
        );
    }
}
