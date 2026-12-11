import connectDb from "../../../../src/lib/db";
import Admin from "../../../../src/models/admin.models";
import Partner from "../../../../src/models/partner.models";
import User from "../../../../src/models/user.models";
import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcryptjs";

export async function POST(req:NextRequest) {
    try {
        await connectDb()
        const {id , role , newPassword , currentPassword} = await req.json()

        type PasswordAccount = {
            password?: string;
            userId?: unknown;
            save: () => Promise<unknown>;
        };
        let account: PasswordAccount | null;
        let linkedUser: PasswordAccount | null = null;
        if(role == "user"){
            account = await User.findById(id);
        }else if(role == "partner"){
            account = await Partner.findOne({ $or: [{ _id: id }, { userId: id }] });
            if (account?.userId) {
                linkedUser = await User.findById(account.userId);
            }
        }else account = await Admin.findById(id);

        if(!account){
            return NextResponse.json(
                {message:`${role} not found`},
                {status:400}
            )
        }

        const existingHash = account.password || linkedUser?.password;

        if (existingHash) {
            const isMatch = await bcrypt.compare(currentPassword, existingHash);
            if (!isMatch) {
                return NextResponse.json(
                    { message: "Current password is incorrect" },
                    { status: 400 }
                );
            }
        }

        const newHashedPassword = await bcrypt.hash(newPassword,10)
        account.password = newHashedPassword;
        await account.save();

        if (linkedUser) {
            linkedUser.password = newHashedPassword;
            await linkedUser.save();
        }

        return NextResponse.json(
            { message: "Password updated successfully" },
            { status: 200 }
        );
    } catch (error) {
        console.error(error);
        return NextResponse.json({ error: "Server error" }, { status: 500 });
    }
}