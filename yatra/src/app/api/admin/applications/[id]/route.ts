import { auth } from "../../../../../../src/auth";
import connectDb from "../../../../../../src/lib/db";
import Admin from "../../../../../../src/models/admin.models";
import Partner from "../../../../../../src/models/partner.models";
import PartnerApplication from "../../../../../../src/models/partnerApplication.models";
import User from "../../../../../../src/models/user.models";
import { NextRequest } from "next/server";
import { createNotification } from "../../../../../../src/lib/notify";
import { sendCustomMail } from "../../../../../../src/lib/sendMail";
import {
    Partner_Approved_Email_Template,
    Partner_Rejected_Email_Template,
} from "../../../../../../src/models/PartnerStatusEmailTemplate";

export async function PATCH(
    req: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        await connectDb();

        const session = await auth();

        if (!session?.user?.email) {
            return Response.json(
                { message: "Unauthorized" },
                { status: 401 }
            );
        }

        const admin = await Admin.findOne({ email: session.user.email });

        if (!admin) {
            return Response.json(
                { message: "Admin not found" },
                { status: 404 }
            );
        }

        const { status, reason } = await req.json();

        if (status !== "rejected" && status !== "approved") {
            return Response.json(
                { success: false, message: "Invalid status" },
                { status: 400 }
            );
        }

        const { id } = await params;

        const application = await PartnerApplication.findById(id);

        if (!application) {
            return Response.json(
                { message: "Application not found" },
                { status: 404 }
            );
        }

        // Ensure this application belongs to the admin
        if (application.adminId.toString() !== admin._id.toString()) {
            return Response.json(
                { message: "Forbidden: Application does not belong to your admin account" },
                { status: 403 }
            );
        }

        if (application.status !== "pending" && application.status !== "under_review") {
            return Response.json(
                { message: `Application is already ${application.status}` },
                { status: 400 }
            );
        }

        if (status === "approved") {
            const existingPartner = await Partner.findOne({
                $or: [
                    { applicationId: application._id },
                    { userId: application.userId },
                    { phone: application.phone },
                    { dlNumber: application.dlNumber },
                ],
            });

            if (existingPartner) {
                // Same application already turned into a partner — just clean up
                if (existingPartner.applicationId?.toString() === application._id.toString()) {
                    return Response.json(
                        { message: "Partner already exists" },
                        { status: 400 }
                    );
                }

                // A different partner record is blocking this one (duplicate phone/userId/dlNumber)
                const conflictField =
                    existingPartner.phone === application.phone
                        ? "phone number"
                        : existingPartner.dlNumber === application.dlNumber
                        ? "driving license number"
                        : "user account";

                return Response.json(
                    {
                        message: `A partner with this ${conflictField} already exists. Please resolve the conflicting partner record before approving this application.`,
                    },
                    { status: 409 }
                );
            }

            const applicantUser = await User.findById(application.userId).select("password");

            let partner;
            try {
                partner = await Partner.create({
                    userId: application.userId,
                    applicationId: application._id,
                    adminId: application.adminId,
                    locationId: application.locationId,

                    name: application.name,
                    phone: application.phone,
                    email: application.email,
                    password: applicantUser?.password,

                    dob: application.dob,
                    gender: application.gender,

                    profilePhoto: application.profilePhoto,

                    emergencyContact: application.emergencyContact,

                    address: application.address,
                    city: application.city,
                    state: application.state,
                    pincode: application.pincode,

                    dlNumber: application.dlNumber,
                    experience: application.experience,

                    aadharNumber: application.aadharNumber,

                    documents: application.documents,

                    bankDetails: application.bankDetails,

                    applicationStatus: "approved",

                    approvedAt: new Date(),

                    joinedAt: new Date(),
                });
            } catch (err: any) {
                // Handle race-condition duplicate key errors gracefully
                if (err?.code === 11000) {
                    const dupField = Object.keys(err.keyPattern || {})[0] || "field";
                    return Response.json(
                        {
                            message: `A partner with this ${dupField} already exists.`,
                        },
                        { status: 409 }
                    );
                }
                throw err;
            }

            await Admin.findByIdAndUpdate(application.adminId, {
                $pull: { pendingPartnerRequests: application._id },
                $addToSet: { approvedPartners: partner._id },
                $inc: { totalPartners: 1, activePartners: 1 },
            });

            await User.findByIdAndUpdate(application.userId, {
                role: "partner",
                partnerStatus: "approved",
                partnerId: partner._id,
                partnerApplication: null,
            });

            // Delete the application after approval
            await PartnerApplication.findByIdAndDelete(application._id);

            await createNotification({
                recipientId: application.userId,
                recipientRole: "user",
                title: "Partner application approved",
                message: "Congratulations! Your driving partner application has been approved.",
                link: "/partnerpage",
            });

            sendCustomMail(
                application.email,
                "Your YatraX partner application has been approved",
                Partner_Approved_Email_Template(application.name)
            ).catch((err) => console.error("Approval email failed:", err));

            return Response.json({
                success: true,
                message: "Partner Approved",
                partner,
            });
        }

        if (status === "rejected") {
            if (!reason || !reason.trim()) {
                return Response.json(
                    { message: "Rejection reason is required" },
                    { status: 400 }
                );
            }

            application.status = "rejected";
            application.rejectionReason = reason;
            application.rejectedAt = new Date();

            await application.save();

            await User.findByIdAndUpdate(application.userId, {
                partnerStatus: "rejected",
                partnerApplication: null,
            });

            await Admin.findByIdAndUpdate(application.adminId, {
                $pull: { pendingPartnerRequests: application._id },
                $addToSet: { rejectedPartners: application._id },
            });

            await createNotification({
                recipientId: application.userId,
                recipientRole: "user",
                title: "Partner application rejected",
                message: reason,
                link: "/user/applicationstatus",
            });

            sendCustomMail(
                application.email,
                "Update on your YatraX partner application",
                Partner_Rejected_Email_Template(application.name, reason)
            ).catch((err) => console.error("Rejection email failed:", err));

            return Response.json({
                success: true,
                message: "Application Rejected",
                application,
            });
        }

    } catch (error) {
        console.error(error);
        return Response.json(
            { success: false, message: "Internal Server Error" },
            { status: 500 }
        );
    }
}
