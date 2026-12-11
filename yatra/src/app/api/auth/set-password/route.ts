import connectDb from "../../../../../src/lib/db";
import Admin from "../../../../../src/models/admin.models";
import Partner from "../../../../../src/models/partner.models";
import User from "../../../../../src/models/user.models";
import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcryptjs";

export async function POST(req: NextRequest) {
    try {
        await connectDb();

        const { email, password } = await req.json();

        if (!email?.trim() || !password?.trim()) {
            return NextResponse.json(
                {
                    success: false,
                    message: "Email and password are required.",
                },
                { status: 400 }
            );
        }

        if (password.trim().length < 6) {
            return NextResponse.json(
                {
                    success: false,
                    message: "Password must be at least 6 characters.",
                },
                { status: 400 }
            );
        }

        const normalizedEmail = email.trim().toLowerCase();

        const [userAccount, adminAccount, partnerAccount] = await Promise.all([
            User.findOne({ email: normalizedEmail }),
            Admin.findOne({ email: normalizedEmail }),
            Partner.findOne({ email: normalizedEmail }),
        ]);

        const primaryAccount = userAccount || adminAccount || partnerAccount;

        if (!primaryAccount) {
            return NextResponse.json(
                {
                    success: false,
                    message: "No account found with this email.",
                },
                { status: 404 }
            );
        }

        const hashedPassword = await bcrypt.hash(password.trim(), 10);

        for (const acc of [userAccount, adminAccount, partnerAccount]) {
            if (!acc) continue;
            acc.password = hashedPassword;
            // Defensive cleanup — in case verify step didn't already clear these
            acc.emailOtp = undefined;
            acc.emailOtpExpiresAt = undefined;
            await acc.save();
        }

        return NextResponse.json(
            {
                success: true,
                message: "Password changed successfully.",
            },
            { status: 200 }
        );
    } catch (error) {
        console.error(error);
        return NextResponse.json(
            {
                success: false,
                message: "Internal server error.",
            },
            { status: 500 }
        );
    }
}