import { auth } from "../../../../../src/auth";
import connectDb from "../../../../../src/lib/db";
import Admin from "../../../../../src/models/admin.models";
import Booking from "../../../../../src/models/booking.models";
import Partner from "../../../../../src/models/partner.models";
import Vehicle from "../../../../../src/models/vehicle.models";
import Trip from "../../../../../src/models/Trip.models";
import PartnerApplication from "../../../../../src/models/partnerApplication.models";
import { NextResponse } from "next/server";

export async function GET() {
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

        const today = new Date();
        today.setHours(0, 0, 0, 0);

        const monthStart = new Date(
            today.getFullYear(),
            today.getMonth(),
            1
        );

        
        // vehicles
        const [
            totalVehicles,
            assignedVehicles,
            availableVehicles,
            maintenanceVehicles,
        ] = await Promise.all([
            Vehicle.countDocuments({
                adminId: admin._id,
            }),

            Vehicle.countDocuments({
                adminId: admin._id,
                status: "assigned",
            }),

            Vehicle.countDocuments({
                adminId: admin._id,
                status: "available",
            }),

            Vehicle.countDocuments({
                adminId: admin._id,
                status: "maintenance",
            }),
        ]);


        // partners
        const [
            totalPartners,
            onlinePartners,
            availablePartners,
        ] = await Promise.all([
            Partner.countDocuments({
                adminId: admin._id,
            }),

            Partner.countDocuments({
                adminId: admin._id,
                isOnline: true,
            }),

            Partner.countDocuments({
                adminId: admin._id,
                isAvailable: true,
            }),
        ]);


        // bookings
        // const [
        //     totalBookings,
        //     runningBookings,
        //     completedBookings,
        //     cancelledBookings,
        //     todayBookings,
        // ] = await Promise.all([
        //     Booking.countDocuments(),

        //     Booking.countDocuments({
        //         rideStatus: "started",
        //     }),

        //     Booking.countDocuments({
        //         rideStatus: "completed",
        //     }),

        //     Booking.countDocuments({
        //         rideStatus: "cancelled",
        //     }),

        //     Booking.countDocuments({
        //         createdAt: {
        //             $gte: today,
        //         },
        //     }),
        // ]);

    
        // pending requests (partner applications awaiting review)
        const pendingRequests = await PartnerApplication.countDocuments({
            adminId: admin._id,
            status: "pending",
        });

        const adminVehicleIds = await Vehicle.find({
            adminId: admin._id,
        }).distinct("_id");

        const adminTripIds = await Trip.find({
            $or: [
                { adminId: admin._id },
                { vehicleId: { $in: adminVehicleIds } },
            ],
        }).distinct("_id");

        const revenueMatch = {
            tripId: { $in: adminTripIds },
            paymentStatus: "paid",
            bookingStatus: { $ne: "cancelled" },
        };

        // revenue
        const revenue = await Booking.aggregate([
            {
                $match: revenueMatch,
            },
            {
                $group: {
                    _id: null,
                    totalRevenue: {
                        $sum: { $ifNull: ["$totalFare", 0] },
                    },

                    averageFare: {
                        $avg: { $ifNull: ["$totalFare", 0] },
                    },
                },
            },
        ]);

        const monthlyRevenue = await Booking.aggregate([
            {
                $match: revenueMatch,
            },
            {
                $addFields: {
                    effectiveDate: { $ifNull: ["$paidAt", "$createdAt"] },
                },
            },
            {
                $match: {
                    effectiveDate: {
                        $gte: monthStart,
                    },
                },
            },
            {
                $group: {
                    _id: null,
                    revenue: {
                        $sum: { $ifNull: ["$totalFare", 0] },
                    },
                },
            },
        ]);

        const todayRevenue = await Booking.aggregate([
            {
                $match: revenueMatch,
            },
            {
                $addFields: {
                    effectiveDate: { $ifNull: ["$paidAt", "$createdAt"] },
                },
            },
            {
                $match: {
                    effectiveDate: {
                        $gte: today,
                    },
                },
            },
            {
                $group: {
                    _id: null,
                    revenue: {
                        $sum: { $ifNull: ["$totalFare", 0] },
                    },
                },
            },
        ]);


        // recent bookings
        // const recentBookings = await Booking.find({ tripId: { $in: adminTripIds } })
        //     .sort({
        //         createdAt: -1,
        //     })
        //     .limit(5)
        //     .populate({
        //         path: "userId",
        //         select: "name",
        //     })
        //     .populate({
        //         path: "partnerId",
        //         select: "name",
        //     })
        //     .populate({
        //         path: "vehicleId",
        //         select: "vehicleNumber",
        //     });

        
const recentBookings = await Booking.find({ tripId: { $in: adminTripIds } })
  .sort({ createdAt: -1 })
  .limit(5)
  .populate({
    path: "userId",
    select: "name",
  })
  .populate({
    path: "tripId",
    select: "vehicleId routeId departureDateTime arrivalDateTime scheduledDate status",
    populate: {
      path: "vehicleId",
      select: "vehicleNumber assignedPartnerId",
      populate: {
        path: "assignedPartnerId",
        select: "name",
      },
    },
  });



        // recent vehicles
        const recentVehicles = await Vehicle.find({
            adminId: admin._id,
        })
            .sort({
                createdAt: -1,
            })
            .limit(5)
            .populate({
                path: "assignedPartnerId",
                select: "name",
            });

        // recent partners
        const recentPartners = await Partner.find({
            adminId: admin._id,
        })
            .sort({
                createdAt: -1,
            })
            .limit(5);

        return NextResponse.json(
            {
                success: true,

                stats: {
                    vehicles: {
                        total: totalVehicles,
                        active: assignedVehicles + availableVehicles,
                        assigned: assignedVehicles,
                        available: availableVehicles,
                        maintenance: maintenanceVehicles,
                    },

                    partners: {
                        total: totalPartners,
                        online: onlinePartners,
                        available: availablePartners,
                    },

                    pendingRequests,

                    // bookings: {
                    //     total: totalBookings,
                    //     today: todayBookings,
                    //     running: runningBookings,
                    //     completed: completedBookings,
                    //     cancelled: cancelledBookings,
                    // },

                    revenue: {
                        total:
                            revenue[0]?.totalRevenue ?? 0,

                        monthly:
                            monthlyRevenue[0]?.revenue ??
                            0,

                        today:
                            todayRevenue[0]?.revenue ??
                            0,

                        averageFare:
                            revenue[0]?.averageFare ?? 0,
                    },
                },

                recentBookings,

                recentVehicles,

                recentPartners,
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