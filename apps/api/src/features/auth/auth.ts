import { AsyncLocalStorage } from "node:async_hooks";

import { drizzleAdapter } from "@better-auth/drizzle-adapter/relations-v2";
import { oauthProvider } from "@better-auth/oauth-provider";
import {
  EmailAddress,
  HouseholdOrganizationId,
  InvitationId,
  UserId,
} from "@meal-planner/household-api";
import type { HouseholdPersonId } from "@meal-planner/household-api";
import { betterAuth } from "better-auth";
import type { Auth, BetterAuthOptions } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import type { OrganizationOptions } from "better-auth/plugins/organization";
import { DrizzleD1Database } from "drizzle-orm/d1";
import { Option, Schema } from "effect";

import {
  privateOutputKey,
  PrivateOutputUnavailable,
} from "../private-output/private-output.contract.js";
import { applicationAccessPlugin } from "./application-access.js";
import {
  atomicOrganization,
  atomicPasswordResetPlugin,
} from "./auth-atomic-endpoints.js";
import {
  makeAuthAtomicStore,
  revokeUnusedOAuthCodes,
} from "./auth-atomic-store.js";
import type { PasswordResetMail } from "./auth-mail.js";
import { fenceAuthAdapter } from "./auth-output-fence.js";
import type { AuthOutputFence } from "./auth-output-fence.js";
import {
  delegatedAccessPlugin,
  mealPlannerOAuthOptions,
} from "./delegated-access.js";
import { invitationViewPlugin } from "./invitation-view.js";
import { oauthLifecyclePaths } from "./oauth-lifecycle.js";
import {
  allowsPasskeyRequest,
  enrollmentPlugin,
  mealPlannerPasskeys,
} from "./passkey.js";
import type { EnrollmentMail } from "./passkey.js";

const parseEmailAddress = Schema.decodeUnknownSync(EmailAddress);
const parseOptionalEmailAddress = Schema.decodeUnknownOption(EmailAddress);
const parseInvitationId = Schema.decodeUnknownSync(InvitationId);
const parseOrganizationId = Schema.decodeUnknownSync(HouseholdOrganizationId);
const parseUserId = Schema.decodeUnknownSync(UserId);
const nativeEmailPaths = new Set([
  "/sign-up/email",
  "/sign-in/email",
  "/request-password-reset",
  "/send-verification-email",
  "/organization/invite-member",
]);

const invitationSchema = {
  invitation: {
    additionalFields: {
      householdPersonId: { input: true, required: false, type: "string" },
    },
  },
} as const;

export type MealPlannerAuthConfiguration = Omit<
  BetterAuthOptions,
  "plugins" | "user"
> & {
  plugins: [
    ReturnType<typeof invitationViewPlugin>,
    ReturnType<typeof applicationAccessPlugin>,
    ReturnType<typeof atomicPasswordResetPlugin>,
    ReturnType<typeof atomicOrganization<{ schema: typeof invitationSchema }>>,
    ReturnType<typeof oauthProvider>,
    ReturnType<typeof delegatedAccessPlugin>,
    ReturnType<typeof enrollmentPlugin>,
    ReturnType<typeof mealPlannerPasskeys>,
  ];
};
type AuthCore = Auth<MealPlannerAuthConfiguration>;
export interface HouseholdInvitationRequest {
  readonly invitationId: InvitationId;
  readonly headers: Headers;
  readonly body: {
    readonly email: EmailAddress;
    readonly householdPersonId: HouseholdPersonId;
    readonly organizationId: HouseholdOrganizationId;
    readonly role: "member";
  };
}

export type MealPlannerAuth = AuthCore & {
  readonly delegatedAccessEnabled: boolean;
  readonly createHouseholdInvitation: (
    request: HouseholdInvitationRequest
  ) => ReturnType<AuthCore["api"]["createInvitation"]>;
};

export interface MealPlannerAuthOptions {
  /** Used only by local fixtures that seed legacy credential accounts. */
  readonly allowPasswordSignup?: boolean;
  readonly sendPasskeyEnrollmentEmail?: (mail: EnrollmentMail) => Promise<void>;
  readonly delegatedAccessEnabled?: boolean;
  readonly sendPasswordResetEmail?: (mail: PasswordResetMail) => Promise<void>;
  readonly outputFence: AuthOutputFence;
  readonly baseURL: string;
  readonly database: Parameters<typeof drizzleAdapter>[0];
  readonly schema?: Record<string, unknown>;
  readonly secret: string;
  readonly verifyInvitationRecipient?: (input: {
    readonly invitationId: InvitationId;
    readonly organizationId: HouseholdOrganizationId;
    readonly userId: UserId;
  }) => Promise<void>;
}

/** Share one plugin and policy configuration between the CLI and Alchemy runtime. */
export const makeMealPlannerAuthConfiguration = ({
  baseURL,
  delegatedAccessEnabled = true,
  allowPasswordSignup = false,
  sendPasskeyEnrollmentEmail,
  database,
  outputFence,
  schema,
  secret,
  verifyInvitationRecipient,
  sendPasswordResetEmail,
}: MealPlannerAuthOptions) => {
  const adapterOptions =
    schema === undefined
      ? { provider: "sqlite" as const }
      : { provider: "sqlite" as const, schema };
  const failures = new AsyncLocalStorage<{ failure: unknown }>();
  const oauthLifecycleAccount = new AsyncLocalStorage<UserId>();
  const oauthOptions = mealPlannerOAuthOptions(baseURL, delegatedAccessEnabled);
  oauthOptions.postLogin = {
    // eslint-disable-next-line unicorn/no-useless-undefined -- Native undefined retains user/client consent ownership without adding a reference dimension.
    consentReferenceId: () => undefined,
    page: "/oauth/consent",
    shouldRedirect: ({ user }) => oauthLifecycleAccount.getStore() !== user.id,
  };
  const invitationIdentity = new AsyncLocalStorage<InvitationId>();
  const organizationHooks: NonNullable<
    OrganizationOptions["organizationHooks"]
  > = {
    beforeCreateInvitation: () => {
      const id = invitationIdentity.getStore();
      return Promise.resolve(id === undefined ? undefined : { data: { id } });
    },
  };
  if (verifyInvitationRecipient !== undefined) {
    organizationHooks.beforeAcceptInvitation = ({
      invitation,
      organization,
      user,
    }) =>
      verifyInvitationRecipient({
        invitationId: parseInvitationId(invitation.id),
        organizationId: parseOrganizationId(organization.id),
        userId: parseUserId(user.id),
      });
  }
  const guardedFence: AuthOutputFence = async (input, canonical) => {
    try {
      return await outputFence(input, canonical);
    } catch (error) {
      const current = failures.getStore();
      if (current !== undefined) {
        current.failure = error;
      }
      throw error;
    }
  };
  const authDatabase = () => {
    if (!(database instanceof DrizzleD1Database)) {
      throw new TypeError("Authentication mutations require a D1 database.");
    }
    return database;
  };
  const atomicStore = makeAuthAtomicStore(authDatabase, guardedFence);
  const emailAndPassword: NonNullable<BetterAuthOptions["emailAndPassword"]> = {
    disableSignUp: !allowPasswordSignup,
    enabled: true,
    resetPasswordTokenExpiresIn: 3600,
    revokeSessionsOnPasswordReset: true,
  };
  if (sendPasswordResetEmail !== undefined) {
    emailAndPassword.sendResetPassword = ({ user, url }) =>
      sendPasswordResetEmail({
        email: parseEmailAddress(user.email),
        url,
      });
  }
  const configuration: MealPlannerAuthConfiguration = {
    advanced: {
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
    },
    appName: "Meal Planner",
    baseURL,
    database: (options: BetterAuthOptions) =>
      fenceAuthAdapter(
        drizzleAdapter(database, { ...adapterOptions, transaction: false })(
          options
        ),
        guardedFence,
        (input) => revokeUnusedOAuthCodes(authDatabase(), input)
      ),
    disabledPaths: [
      "/passkey/delete-passkey",
      "/passkey/update-passkey",
      "/organization/create",
      "/organization/update",
      "/organization/leave",
      "/organization/remove-member",
      "/organization/cancel-invitation",
    ],
    emailAndPassword,
    hooks: {
      before: createAuthMiddleware((ctx) => {
        if (
          ctx.path.startsWith("/passkey/") &&
          (!delegatedAccessEnabled ||
            !allowsPasskeyRequest(ctx.request, baseURL))
        ) {
          throw new APIError("FORBIDDEN", {
            code: "PASSKEY_ORIGIN",
            message: "Use the configured Meal Planner site.",
          });
        }
        let field: "email" | "newEmail" | undefined;
        if (ctx.path === "/change-email") {
          field = "newEmail";
        } else if (nativeEmailPaths.has(ctx.path)) {
          field = "email";
        }
        if (field === undefined) {
          const checkedResult: Promise<unknown> = Promise.resolve();
          return checkedResult;
        }
        const email = parseOptionalEmailAddress(ctx.body?.[field]);
        if (Option.isNone(email)) {
          throw new APIError("BAD_REQUEST", {
            code: "INVALID_EMAIL",
            message: "Enter a valid email address.",
          });
        }
        {
          const checkedResult: Promise<unknown> = Promise.resolve({
            context: { body: { ...ctx.body, [field]: email.value } },
          });
          return checkedResult;
        }
      }),
    },
    plugins: [
      invitationViewPlugin(),
      applicationAccessPlugin(),
      atomicPasswordResetPlugin(atomicStore),
      atomicOrganization(
        {
          disableOrganizationDeletion: true,
          invitationExpiresIn: 48 * 3600,
          organizationHooks,
          schema: invitationSchema,
        } satisfies OrganizationOptions,
        atomicStore
      ),
      oauthProvider(oauthOptions),
      delegatedAccessPlugin(oauthOptions),
      enrollmentPlugin(baseURL, sendPasskeyEnrollmentEmail),
      mealPlannerPasskeys(baseURL),
    ],
    rateLimit: { enabled: true, storage: "database" },
    secret,
    trustedOrigins: [baseURL],
  };
  return {
    configuration,
    delegatedAccessEnabled,
    guard: <A>(operation: () => Promise<A>) => {
      const checkedResult: Promise<A> = failures.run(
        { failure: undefined },
        async () => {
          const result = await operation();
          const failure = failures.getStore()?.failure;
          if (failure !== undefined) {
            throw failure;
          }
          return result;
        }
      );
      return checkedResult;
    },
    invitationIdentity,
    oauthLifecycle: ((input, canonical) =>
      guardedFence(input, () =>
        oauthLifecycleAccount.run(input.accountId, canonical)
      )) satisfies AuthOutputFence,
  };
};

type MealPlannerAuthSecurity = ReturnType<
  typeof makeMealPlannerAuthConfiguration
>;

/** A native HTTP request must complete inside its ALS fence before returning a response. */
export const fetchGuardedMealPlannerAuth = async (
  auth: AuthCore,
  security: MealPlannerAuthSecurity,
  request: Request
) => {
  try {
    const { pathname } = new URL(request.url);
    if (
      !security.delegatedAccessEnabled &&
      (pathname.includes("/.well-known/") ||
        pathname.startsWith("/api/auth/oauth2/"))
    ) {
      const checkedResult: Awaited<Promise<Response>> | Promise<Response> =
        Response.json(
          {
            error: "temporarily_unavailable",
            message:
              "OAuth requires a configured public origin for this deployment.",
          },
          { status: 503 }
        );
      return checkedResult;
    }
    const expectedUserId = request.headers.get("x-meal-planner-user");
    if (expectedUserId !== null) {
      const session = await auth.api.getSession({ headers: request.headers });
      if (session?.user.id !== expectedUserId) {
        const checkedResult: Awaited<Promise<Response>> | Promise<Response> =
          Response.json(
            {
              code: "ACCOUNT_CHANGED",
              message: "Your account changed. Reload to continue.",
            },
            { status: 401 }
          );
        return checkedResult;
      }
    }
    const path = pathname.slice("/api/auth".length);
    const execute = () => security.guard(() => auth.fetch(request));
    if (!oauthLifecyclePaths.has(path)) {
      const checkedResult: Awaited<Promise<Response>> | Promise<Response> =
        await execute();
      return checkedResult;
    }
    let parameters: Record<string, string> = {};
    if (path === "/oauth2/token" || path === "/oauth2/revoke") {
      const contentType = (
        request.headers.get("content-type") ?? ""
      ).toLowerCase();
      if (contentType.startsWith("application/x-www-form-urlencoded")) {
        parameters = Object.fromEntries(
          new URLSearchParams(await request.clone().text())
        );
      } else if (contentType.startsWith("application/json")) {
        const input = Schema.decodeUnknownSync(
          Schema.Record(Schema.String, Schema.Unknown)
        )(await request.clone().json());
        parameters = Object.fromEntries(
          Object.entries(input).filter((entry): entry is [string, string] =>
            Schema.is(Schema.String)(entry[1])
          )
        );
      } else {
        const checkedResult: Awaited<Promise<Response>> | Promise<Response> =
          Response.json({ error: "invalid_request" }, { status: 400 });
        return checkedResult;
      }
    }
    const accountId = await auth.api.resolveOAuthLifecycleAccount({
      body: { parameters, path },
      headers: request.headers,
    });
    if (accountId === null) {
      const checkedResult: Awaited<Promise<Response>> | Promise<Response> =
        await execute();
      return checkedResult;
    }

    {
      const checkedResult: Awaited<Promise<Response>> | Promise<Response> =
        await security.oauthLifecycle(
          {
            accountId,
            intentKey: await privateOutputKey("oauth-lifecycle", accountId),
          },
          async () => {
            const response = await execute();
            if (response.status >= 500) {
              throw new PrivateOutputUnavailable({
                reason: "mutation_pending",
              });
            }
            return response;
          }
        );
      return checkedResult;
    }
  } catch (error) {
    if (error instanceof APIError && error.statusCode < 500) {
      const checkedResult: Awaited<Promise<Response>> | Promise<Response> =
        Response.json(error.body, {
          headers: { "cache-control": "no-store" },
          status: error.statusCode,
        });
      return checkedResult;
    }
    {
      const checkedResult: Awaited<Promise<Response>> | Promise<Response> =
        new Response(null, { status: 503 });
      return checkedResult;
    }
  }
};

/** Preserve the native Better Auth control plane for CLI schema generation and tests. */
export const makeMealPlannerAuth = (options: MealPlannerAuthOptions) => {
  const security = makeMealPlannerAuthConfiguration(options);
  const { configuration, guard, invitationIdentity } = security;
  const auth = betterAuth<MealPlannerAuthConfiguration>(configuration);
  const fetch = (request: Request) =>
    fetchGuardedMealPlannerAuth(auth, security, request);
  const guarded: typeof auth = {
    ...auth,
    api: {
      ...auth.api,

      signOut: new Proxy(auth.api.signOut, {
        apply: (
          target,
          _receiver,
          argumentsList: Parameters<typeof auth.api.signOut>
        ) => guard(() => target(...argumentsList)),
      }),
    },
    fetch,
    handler: fetch,
  };
  {
    const checkedResult: MealPlannerAuth = {
      ...guarded,

      createHouseholdInvitation: ({
        invitationId,
        ...request
      }: HouseholdInvitationRequest) =>
        invitationIdentity.run(invitationId, () =>
          auth.api.createInvitation(request)
        ),
      delegatedAccessEnabled: security.delegatedAccessEnabled,
    };
    return checkedResult;
  }
};
