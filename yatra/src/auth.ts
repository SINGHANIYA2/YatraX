import NextAuth from "next-auth";
import Credentials from "next-auth/providers/credentials";
import Google from "next-auth/providers/google";

import connectDb from "./lib/db";

import User from "./models/user.models";
import Admin from "./models/admin.models";
import Partner from "./models/partner.models";

import bcrypt from "bcryptjs";

export const {
    handlers,
    signIn,
    signOut,
    auth,
} = NextAuth({
    providers: [
        Credentials({
            credentials: {
                email: {
                    type: "email",
                    label: "Email",
                    placeholder: "johndoe@gmail.com",
                },

                password: {
                    type: "password",
                    label: "Password",
                    placeholder: "*****",
                },
            },

            async authorize(credentials) {
                const rawEmail = (credentials?.email as string | undefined)?.trim();
                const normalizedEmail = rawEmail?.toLowerCase();

                const password = credentials?.password as string;

                if (!rawEmail || !password) {
                    throw Error(
                        "Missing required Details"
                    );
                }

                await connectDb();

                type AuthAccount = {
                    _id: { toString(): string };
                    email: string;
                    name: string;
                    password?: string;
                    isEmailVerified?: boolean;
                    isPhoneVerified?: boolean;
                    profileComplete?: boolean;
                    userId?: unknown;
                };

                // ADMIN
                let account: AuthAccount | null = await Admin.findOne({
                        email: { $in: [rawEmail, normalizedEmail] },
                    });

                let role = "admin";

                if (account && (!account.isEmailVerified || !account.isPhoneVerified)) {
                    throw Error(
                        "Please verify your email and mobile number first"
                    );
                }

                if (account && !account.profileComplete) {
                    throw Error(
                        "Please complete your organization profile to finish signing up"
                    );
                }

                // PARTNER
                if (!account) {
                    account =
                        await Partner.findOne({
                            email: { $in: [rawEmail, normalizedEmail] },
                        });

                    role = "partner";
                }

                // USER
                if (!account) {
                    account =
                        await User.findOne({
                            email: { $in: [rawEmail, normalizedEmail] },
                        });

                    role = "user";
                }

                if (!account) {
                    throw Error(
                        "User does not exist"
                    );
                }

                // Existing deployed Partner documents may not have `password`
                // populated yet — fall back to the linked User's password hash.
                let passwordHash: string | undefined = account.password;
                if (!passwordHash && role === "partner") {
                    const linkedUser = account.userId
                        ? await User.findById(account.userId).select("password")
                        : await User.findOne({ email: { $in: [rawEmail, normalizedEmail] } }).select("password");
                    passwordHash = linkedUser?.password;
                }

                if (!passwordHash) {
                    throw Error(
                        "Password is not set for this account. Please sign in with Google or reset your password."
                    );
                }

                const isMatched =
                    await bcrypt.compare(
                        password,
                        passwordHash
                    );

                if (!isMatched) {
                    throw Error(
                        "Incorrect Password"
                    );
                }

                return {
                    id: account._id.toString(),
                    email: account.email,
                    name: account.name,
                    role,
                };
            },
        }),

        Google({
            clientId: process.env.AUTH_GOOGLE_ID!,
            clientSecret: process.env.AUTH_GOOGLE_SECRET!,
        }),
    ],

    callbacks: {
        async signIn({
            user,
            account,
        }) {
            if (
                account?.provider ===
                "google"
            ) {
                await connectDb();

                let dbUser =
                    await Admin.findOne({
                        email: user.email,
                    });

                if (dbUser) {
                    user.id =
                        dbUser._id.toString();

                    user.role = "admin";

                    return true;
                }

                dbUser =
                    await Partner.findOne({
                        email: user.email,
                    });

                if (dbUser) {
                    user.id =
                        dbUser._id.toString();

                    user.role = "partner";

                    return true;
                }

                dbUser =
                    await User.findOne({
                        email: user.email,
                    });

                if (dbUser) {
                    user.id =
                        dbUser._id.toString();

                    user.role = "user";

                    return true;
                }

                dbUser =
                    await User.create({
                        name:
                            user.name as string,
                        email:
                            user.email as string,
                        role: "user",
                    });

                user.id =
                    dbUser._id.toString();

                user.role = "user";
            }

            return true;
        },

        async jwt({
            token,
            user,
        }) {
            if (user) {
                token.id = user.id;
                token.name = user.name;
                token.email = user.email;
                token.role = user.role;
            }

            return token;
        },

        async session({
            session,
            token,
        }) {
            if (session.user) {
                session.user.id =
                    token.id as string;

                session.user.name =
                    token.name as string;

                session.user.email =
                    token.email as string;

                session.user.role =
                    token.role as string;
            }

            return session;
        },
    },

    pages: {
        signIn: "/signin",
        error: "/signin",
    },

    session: {
        strategy: "jwt",
        maxAge:
            10 * 24 * 60 * 60,
    },

    secret:
        process.env.AUTH_SECRET,

    // Needed when the app is opened via a LAN IP / non-localhost host in
    // dev (e.g. http://172.31.78.35:3000) — without this NextAuth v5
    // rejects (or the client mis-targets) requests whose Host header
    // doesn't match AUTH_URL, which surfaces in the browser as a raw
    // "Failed to fetch" from signIn(). Safe to leave on for local dev;
    // for a real production deploy behind a fixed domain this can be
    // removed once AUTH_URL is set to that exact domain.
    trustHost: true,
});