import { createHash, randomUUID } from "node:crypto";

import { passkey } from "@better-auth/passkey";
import {
  EmailAddress,
  HouseholdPersonDisplayName,
  InvitationId,
} from "@meal-planner/household-api";
import type { BetterAuthPlugin, DBAdapter } from "better-auth";
import {
  APIError,
  createAuthEndpoint,
  getAuthoritativeSessionFromCtx,
} from "better-auth/api";
import { Schema } from "effect";

export interface EnrollmentMail {
  readonly email: EmailAddress;
  readonly url: string;
}

const Enrollment = Schema.Struct({
  email: EmailAddress,
  name: HouseholdPersonDisplayName,
});
const Proof = Schema.Struct({
  ...Enrollment.fields,
  invitationId: InvitationId,
});
const Invitation = Schema.Struct({
  id: InvitationId,
  organizationId: Schema.String,
  inviterId: Schema.String,
});
const enrollmentKey = (token: string) =>
  `passkey-enrollment:${createHash("sha256").update(token).digest("hex")}`;

const unavailable = () =>
  new APIError("FORBIDDEN", {
    code: "ENROLLMENT_UNAVAILABLE",
    message: "Request a fresh link for your invitation or sign in again.",
  });

const eligibleInvitation = async (
  adapter: DBAdapter,
  email: EmailAddress,
  id?: string
) => {
  const invite = await adapter.findOne({
    model: "invitation",
    where: [
      { field: "email", value: email },
      { field: "status", value: "pending" },
      { field: "expiresAt", operator: "gt", value: new Date() },
      ...(id ? [{ field: "id", value: id }] : []),
    ],
  });
  if (!Schema.is(Invitation)(invite)) {
    return null;
  }
  const [existing, member] = await Promise.all([
    adapter.findOne({
      model: "user",
      where: [{ field: "email", value: email }],
    }),
    adapter.findOne({
      model: "member",
      where: [
        { field: "organizationId", value: invite.organizationId },
        { field: "userId", value: invite.inviterId },
      ],
    }),
  ]);
  return !existing && member ? invite.id : null;
};

const enrollmentPath = "/passkey/request-enrollment";
export const enrollmentPlugin = (
  baseURL: string,
  send?: (mail: EnrollmentMail) => Promise<void>
) =>
  ({
    id: "invited-enrollment",
    endpoints: {
      requestPasskeyEnrollment: createAuthEndpoint(
        enrollmentPath,
        {
          body: Schema.toStandardSchemaV1(Enrollment),
          method: "POST",
        },
        async (ctx) => {
          if (!send) {
            throw new APIError("SERVICE_UNAVAILABLE", {
              code: "ENROLLMENT_EMAIL_UNAVAILABLE",
              message: "Account setup email is unavailable.",
            });
          }
          const email = Schema.decodeUnknownSync(EmailAddress)(
            ctx.body.email.toLowerCase()
          );
          const invitationId = await eligibleInvitation(
            ctx.context.adapter,
            email
          );
          if (invitationId) {
            const token = randomUUID();
            const identifier = enrollmentKey(token);
            await ctx.context.internalAdapter.createVerificationValue({
              identifier,
              value: JSON.stringify({
                email,
                name: ctx.body.name,
                invitationId,
              }),
              expiresAt: new Date(Date.now() + 10 * 60 * 1000),
            });
            try {
              await send({ email, url: `${baseURL}/enroll#${token}` });
            } catch {
              await ctx.context.internalAdapter.deleteVerificationByIdentifier(
                identifier
              );
              ctx.context.logger.warn("Passkey setup email delivery failed.");
            }
          }
          return ctx.json({ status: true });
        }
      ),
    },
    rateLimit: [
      {
        pathMatcher: (path: string) => path === enrollmentPath,
        max: 3,
        window: 60,
      },
    ],
  }) satisfies BetterAuthPlugin;

const readProof = (row: { value: string; expiresAt: Date } | null) => {
  if (!row || row.expiresAt.getTime() <= Date.now()) {
    throw unavailable();
  }
  return Schema.decodeUnknownSync(Schema.fromJsonString(Proof))(row.value);
};

export const mealPlannerPasskeys: (
  origin: string
) => ReturnType<typeof passkey> = (origin) =>
  passkey({
    rpName: "Meal Planner",
    rpID: new URL(origin).hostname,
    origin,
    authenticatorSelection: {
      residentKey: "required",
      userVerification: "required",
    },
    registration: {
      requireSession: false,
      resolveUser: async ({ ctx }) => {
        const token = ctx.request?.headers.get("x-meal-planner-enrollment");
        if (!token) {
          throw unavailable();
        }
        const id = enrollmentKey(token);
        const proof = readProof(
          await ctx.context.internalAdapter.findVerificationValue(id)
        );
        if (
          !(await eligibleInvitation(
            ctx.context.adapter,
            proof.email,
            proof.invitationId
          ))
        ) {
          throw unavailable();
        }
        return { id, name: proof.email, displayName: proof.name };
      },
      afterVerification: async ({ ctx, user, verification }) => {
        const session = await getAuthoritativeSessionFromCtx(ctx);
        if (session) {
          const age = Date.now() - session.session.createdAt.getTime();
          if (
            session.user.id !== user.id ||
            age >= ctx.context.sessionConfig.freshAge * 1000
          ) {
            throw unavailable();
          }
          return { userId: session.user.id };
        }
        if (!user.id.startsWith("passkey-enrollment:")) {
          throw unavailable();
        }
        const { adapter, internalAdapter } = ctx.context;
        const proof = readProof(
          await internalAdapter.consumeVerificationValue(user.id)
        );
        const credential = verification.registrationInfo?.credential;
        if (
          !credential ||
          !(await eligibleInvitation(
            adapter,
            proof.email,
            proof.invitationId
          )) ||
          (await adapter.findOne({
            model: "passkey",
            where: [{ field: "credentialID", value: credential.id }],
          }))
        ) {
          throw unavailable();
        }
        const created = await internalAdapter.createUser(
          { email: proof.email, emailVerified: true, name: proof.name },
          { method: "passkey" }
        );
        return { userId: created.id };
      },
    },
  });

/** Only a configured origin may act as the relying party. */
export const allowsPasskeyRequest = (
  request: Request | undefined,
  origin: string
) => {
  if (
    !request ||
    new URL(request.url).origin !== origin ||
    request.headers.get("sec-fetch-site") === "cross-site"
  ) {
    return false;
  }
  const source = request.headers.get("origin");
  return source === origin || (request.method === "GET" && source === null);
};
