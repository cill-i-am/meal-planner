import { BetterAuthApiError } from "@alchemy.run/better-auth";
import {
  EmailAddress,
  HouseholdOrganizationId,
  HouseholdPersonId,
  InvitationId,
} from "@meal-planner/household-api";
import { RuntimeContext } from "alchemy";
import { applyD1Migrations, env } from "cloudflare:test";
import type { AnyD1Database } from "drizzle-orm/d1";
import { drizzle } from "drizzle-orm/d1";
import { Effect, Fiber, Redacted, Schema } from "effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import { PrivateOutputUnavailable } from "../private-output/private-output.contract.js";
import { renderPasskeyEnrollmentMail } from "./auth-mail.js";
import { makeAlchemyMealPlannerAuth } from "./auth.alchemy.js";
import type { MealPlannerAuthService } from "./auth.alchemy.js";
import * as authSchema from "./auth.database-schema.js";
import { makeMealPlannerAuth } from "./auth.js";
import type { MealPlannerAuthOptions } from "./auth.js";
import { resolveAuthenticatedOrganization } from "./auth.principal.js";
import { makeOAuthFlowFixture } from "./oauth-flow.fixture.js";

const testEnv = env as unknown as {
  readonly AUTH_TEST_MIGRATIONS: {
    readonly name: string;
    readonly queries: string[];
  }[];
  readonly MealPlannerAuthDatabase: AnyD1Database;
};
const baseURL = "https://meal-planner.test";
const testRuntimeContext = RuntimeContext.of({
  Type: "AuthAlchemyTestRuntimeContext",
  env: {},
  get: <T>() => Effect.succeed<T | undefined>(undefined),
  id: "auth-alchemy-test",
  set: (id) => Effect.succeed(id),
});
const makeAuth = (
  overrides: Partial<
    Pick<
      MealPlannerAuthOptions,
      | "allowPasswordSignup"
      | "outputFence"
      | "delegatedAccessEnabled"
      | "sendPasskeyEnrollmentEmail"
      | "sendPasswordResetEmail"
    >
  > = {}
) =>
  makeAlchemyMealPlannerAuth({
    allowPasswordSignup: true,
    baseURL,
    database: drizzle(testEnv.MealPlannerAuthDatabase),
    outputFence: (_input, canonical) => canonical(),
    schema: authSchema,
    secret: Redacted.make("local-alchemy-test-secret-at-least-32-characters"),
    sendPasswordResetEmail: () => Promise.resolve(),
    ...overrides,
  });

const authRequest = (
  path: string,
  body: Record<string, unknown>,
  headers?: Headers
) => {
  const requestHeaders = new Headers(headers);
  requestHeaders.set("content-type", "application/json");
  requestHeaders.set("origin", baseURL);
  requestHeaders.set("cf-connecting-ip", "192.0.2.81");
  return new Request(`${baseURL}/api/auth${path}`, {
    body: JSON.stringify(body),
    headers: requestHeaders,
    method: "POST",
  });
};

const createAccount = (auth: MealPlannerAuthService) =>
  Effect.gen(function* createSyntheticAccount() {
    const email = `${crypto.randomUUID()}@example.test`;
    const response = HttpServerResponse.toWeb(
      yield* auth.fetchHttpEffect(
        authRequest("/sign-up/email", {
          email,
          name: "Synthetic Alchemy participant",
          password: "local synthetic Alchemy password",
        })
      )
    );
    expect(response.status).toBe(200);
    const cookie = response.headers.get("set-cookie");
    if (cookie === null) {
      throw new Error("Expected a synthetic account session cookie.");
    }
    return {
      email,
      headers: new Headers({ cookie: cookie.split(";", 1)[0] ?? "" }),
    };
  });

const inviteRecipient = (auth: MealPlannerAuthService, email: string) =>
  Effect.gen(function* invite() {
    const owner = yield* createAccount(auth);
    const organization = yield* auth.api
      .createOrganization({
        body: {
          name: "Alchemy cancellation family",
          slug: crypto.randomUUID(),
        },
        headers: owner.headers,
      })
      .pipe(
        Effect.flatMap(
          Schema.decodeUnknownEffect(
            Schema.Struct({ id: HouseholdOrganizationId })
          )
        )
      );
    const invitation = yield* auth.createHouseholdInvitation({
      body: {
        email: Schema.decodeUnknownSync(EmailAddress)(email),
        householdPersonId: Schema.decodeUnknownSync(HouseholdPersonId)(
          `person_${crypto.randomUUID()}`
        ),
        organizationId: organization.id,
        role: "member",
      },
      headers: owner.headers,
      invitationId: Schema.decodeUnknownSync(InvitationId)(crypto.randomUUID()),
    });
    return { owner, invitation };
  });

const requestOptions = (
  resource: "register" | "authenticate",
  headers?: HeadersInit
) =>
  new Request(`${baseURL}/api/auth/passkey/generate-${resource}-options`, {
    headers: {
      "cf-connecting-ip": "192.0.2.117",
      ...Object.fromEntries(new Headers(headers)),
    },
  });

describe("Alchemy Better Auth on D1", () => {
  beforeAll(async () => {
    await applyD1Migrations(
      testEnv.MealPlannerAuthDatabase,
      testEnv.AUTH_TEST_MIGRATIONS
    );
  });

  beforeEach(async () => {
    await drizzle(testEnv.MealPlannerAuthDatabase).delete(authSchema.rateLimit);
  });

  it("requires a configured origin and user verification for passkey sign-in", () =>
    Effect.gen(function* checkPasskeyOrigin() {
      const auth = yield* makeAuth({ allowPasswordSignup: false });
      const preview = yield* makeAuth({
        delegatedAccessEnabled: false,
        allowPasswordSignup: false,
      });
      const options = requestOptions("authenticate");
      expect((yield* preview.fetchHttpEffect(options.clone())).status).toBe(
        403
      );
      expect(
        (yield* auth.fetchHttpEffect(
          requestOptions("authenticate", {
            origin: "https://another.example.test",
          })
        )).status
      ).toBe(403);
      expect(
        (yield* auth.fetchHttpEffect(
          new Request(
            "https://another.example.test/api/auth/passkey/generate-authenticate-options"
          )
        )).status
      ).toBe(403);
      const response = HttpServerResponse.toWeb(
        yield* auth.fetchHttpEffect(options)
      );
      expect(response.status).toBe(200);
      expect(yield* Effect.promise(() => response.json())).toMatchObject({
        rpId: "meal-planner.test",
        userVerification: "required",
      });
    }).pipe(
      Effect.scoped,
      Effect.provideService(RuntimeContext, testRuntimeContext),
      Effect.runPromise
    ));

  it("requires a current invitation and proof of mailbox access before creating an account", () =>
    Effect.gen(function* checkEnrollment() {
      const email = `${crypto.randomUUID()}@example.test`;
      const { owner, invitation } = yield* inviteRecipient(
        yield* makeAuth(),
        email
      );
      const links: URL[] = [];
      const auth = yield* makeAuth({
        allowPasswordSignup: false,
        sendPasskeyEnrollmentEmail: async (mail) => {
          expect(mail.email).toBe(email);
          const rendered = await renderPasskeyEnrollmentMail(mail);
          expect(rendered.html).toContain(mail.url);
          expect(rendered.text).toContain(mail.url);
          links.push(new URL(mail.url));
        },
      });
      const signup = authRequest("/sign-up/email", {
        email,
        name: "New member",
        password: "synthetic-passphrase",
      });
      expect((yield* auth.fetchHttpEffect(signup)).status).toBe(400);
      const requestLink = (address: string) =>
        auth.fetchHttpEffect(
          authRequest("/passkey/request-enrollment", {
            email: address,
            name: "New member",
          })
        );
      expect((yield* requestLink("no-invite@example.test")).status).toBe(200);
      expect(links).toHaveLength(0);
      expect((yield* requestLink(email)).status).toBe(200);
      expect(links).toHaveLength(1);
      const [link] = links;
      if (!link) {
        return yield* Effect.die("Missing setup link.");
      }
      expect(link.origin).toBe(baseURL);
      expect(link.search).toBe("");
      expect(link.pathname).toBe("/enroll");
      const headers = { "x-meal-planner-enrollment": link.hash.slice(1) };
      expect(
        (yield* auth.fetchHttpEffect(requestOptions("register"))).status
      ).toBe(403);
      const start = () =>
        auth.fetchHttpEffect(requestOptions("register", headers));
      const options = HttpServerResponse.toWeb(yield* start());
      expect(options.status).toBe(200);
      expect(yield* Effect.promise(() => options.json())).toMatchObject({
        rp: { id: "meal-planner.test" },
        authenticatorSelection: {
          residentKey: "required",
          userVerification: "required",
        },
        user: { name: email },
      });
      yield* auth.api.cancelInvitation({
        body: { invitationId: invitation.id, mutationId: crypto.randomUUID() },
        headers: owner.headers,
      });
      expect((yield* start()).status).toBe(403);
      const db = drizzle(testEnv.MealPlannerAuthDatabase);
      const users = yield* Effect.promise(() =>
        db.select({ email: authSchema.user.email }).from(authSchema.user)
      );
      expect(users.some((row) => row.email === email)).toBe(false);
    }).pipe(
      Effect.scoped,
      Effect.provideService(RuntimeContext, testRuntimeContext),
      Effect.runPromise
    ));

  it("keeps invitation status private and leaves no usable link when mail is unavailable", () =>
    Effect.gen(function* unavailableMail() {
      const email = `${crypto.randomUUID()}@example.test`;
      yield* inviteRecipient(yield* makeAuth(), email);
      const disabled = yield* makeAuth({ allowPasswordSignup: false });
      let failedLink = "";
      const failing = yield* makeAuth({
        allowPasswordSignup: false,
        sendPasskeyEnrollmentEmail: (mail) => {
          failedLink = mail.url;
          return Promise.reject(new Error("Delivery failed"));
        },
      });
      for (const [service, expected, ip] of [
        [disabled, 503, "192.0.2.91"],
        [failing, 200, "192.0.2.92"],
      ] as const) {
        const responses: string[] = [];
        for (const address of [email, "uninvited@example.test"]) {
          const request = authRequest("/passkey/request-enrollment", {
            email: address,
            name: "New member",
          });
          request.headers.set("cf-connecting-ip", ip);
          const response = HttpServerResponse.toWeb(
            yield* service.fetchHttpEffect(request)
          );
          expect(response.status).toBe(expected);
          responses.push(yield* Effect.promise(() => response.text()));
        }
        expect(responses[0]).toBe(responses[1]);
      }
      const token = new URL(failedLink).hash.slice(1);
      expect(token).not.toBe("");
      const options = requestOptions("register", {
        "x-meal-planner-enrollment": token,
      });
      expect((yield* failing.fetchHttpEffect(options)).status).toBe(403);
    }).pipe(
      Effect.scoped,
      Effect.provideService(RuntimeContext, testRuntimeContext),
      Effect.runPromise
    ));

  it("reports an unauthenticated API failure in the Effect error channel", () =>
    Effect.gen(function* typedApiFailure() {
      const auth = yield* makeAuth();
      const error = yield* auth.api
        .getActiveMember({ headers: new Headers() })
        .pipe(Effect.flip);
      expect(error).toBeInstanceOf(BetterAuthApiError);
      expect(error.statusCode).toBe(401);
    }).pipe(
      Effect.scoped,
      Effect.provideService(RuntimeContext, testRuntimeContext),
      Effect.runPromise
    ));

  it("restores delegated authority through Alchemy's captured runtime and native Promise boundary", () =>
    Effect.gen(function* restoreDelegatedAlchemyAuthority() {
      const auth = yield* makeAuth();
      const native = makeMealPlannerAuth({
        allowPasswordSignup: true,
        baseURL,
        database: drizzle(testEnv.MealPlannerAuthDatabase),
        outputFence: (_input, canonical) => canonical(),
        schema: authSchema,
        secret: "local-alchemy-test-secret-at-least-32-characters",
      });
      const flow = makeOAuthFlowFixture(native, baseURL);
      const accounts = yield* Effect.promise(() =>
        Promise.all([flow.createAccount(), flow.createAccount()])
      );
      const grants = yield* Effect.promise(() =>
        Promise.all(
          accounts.map(async (account) => {
            const family = Schema.decodeUnknownSync(
              Schema.Struct({ id: HouseholdOrganizationId })
            )(
              await native.api.createOrganization({
                body: {
                  name: "Alchemy delegated family",
                  slug: crypto.randomUUID(),
                },
                headers: new Headers({ cookie: account.cookie }),
              })
            );
            const token = await flow.issueTokens(
              account.cookie,
              `${baseURL}/mcp`,
              "meal-planner:read"
            );
            return { account, family, token };
          })
        )
      );
      yield* Effect.all(
        grants.map(({ account, family, token }) => {
          const request = new Request(`${baseURL}/mcp`, {
            headers: {
              authorization: `Bearer ${token.access_token}`,
              "x-meal-planner-household": family.id,
            },
          });
          return auth.withDelegatedAccess(
            request,
            `${baseURL}/mcp`,
            ["meal-planner:read"],
            resolveAuthenticatedOrganization({
              auth,
              headers: request.headers,
            }).pipe(
              Effect.tap((principal) => {
                expect(principal).toMatchObject({
                  organizationId: family.id,
                  userId: account.user.id,
                });
                return Effect.void;
              })
            )
          );
        }),
        { concurrency: "unbounded" }
      );
    }).pipe(
      Effect.scoped,
      Effect.provideService(RuntimeContext, testRuntimeContext),
      Effect.runPromise
    ));

  it("cancels the retained person invitation through the bound Effect API", () =>
    Effect.gen(function* cancelPersonInvitation() {
      const auth = yield* makeAuth();
      const { owner, invitation } = yield* inviteRecipient(
        auth,
        "recipient@example.test"
      );
      const canceled = yield* auth.api.cancelInvitation({
        body: {
          invitationId: invitation.id,
          mutationId: crypto.randomUUID(),
        },
        headers: owner.headers,
      });
      expect(canceled).toMatchObject({
        id: invitation.id,
        status: "canceled",
      });
    }).pipe(
      Effect.scoped,
      Effect.provideService(RuntimeContext, testRuntimeContext),
      Effect.runPromise
    ));

  it("keeps the session when the HTTP account guard or revocation fence rejects", () =>
    Effect.gen(function* rejectAccountAndFence() {
      let rejectMutations = false;
      let fenceAttempts = 0;
      const auth = yield* makeAuth({
        outputFence: (_input, canonical) => {
          fenceAttempts += 1;
          return rejectMutations
            ? Promise.reject(
                new PrivateOutputUnavailable({
                  reason: "authority_unavailable",
                })
              )
            : canonical();
        },
      });
      const account = yield* createAccount(auth);
      const initialFenceAttempts = fenceAttempts;
      const wrongAccountHeaders = new Headers(account.headers);
      wrongAccountHeaders.set("x-meal-planner-user", crypto.randomUUID());
      const mismatch = HttpServerResponse.toWeb(
        yield* auth.fetchHttpEffect(
          authRequest("/sign-out", {}, wrongAccountHeaders)
        )
      );
      expect(mismatch.status).toBe(401);
      expect(yield* Effect.promise(() => mismatch.json())).toMatchObject({
        code: "ACCOUNT_CHANGED",
      });
      expect(fenceAttempts).toBe(initialFenceAttempts);

      rejectMutations = true;
      const rejected = yield* auth.fetchHttpEffect(
        authRequest("/sign-out", {}, account.headers)
      );
      expect(rejected.status).toBe(503);
      expect(fenceAttempts).toBe(initialFenceAttempts + 1);
      const session = yield* auth.api.getSession({
        headers: account.headers,
        query: { disableRefresh: true },
      });
      expect(session?.user.email).toBe(account.email);
    }).pipe(
      Effect.scoped,
      Effect.provideService(RuntimeContext, testRuntimeContext),
      Effect.runPromise
    ));

  it("drains password-reset background mail before the execution scope closes", () =>
    Effect.gen(function* drainBackgroundMail() {
      const releaseMail = Promise.withResolvers<null>();
      const responseReady = Promise.withResolvers<null>();
      let mailStarted = false;
      let executionSettled = false;
      const execution = yield* Effect.gen(function* requestPasswordReset() {
        const auth = yield* makeAuth({
          sendPasswordResetEmail: async () => {
            mailStarted = true;
            await releaseMail.promise;
          },
        });
        const account = yield* createAccount(auth);
        const response = yield* auth.fetchHttpEffect(
          authRequest("/request-password-reset", { email: account.email })
        );
        expect(response.status).toBe(200);
        responseReady.resolve(null);
      }).pipe(
        Effect.scoped,
        Effect.tap(() => {
          executionSettled = true;
          return Effect.void;
        }),
        Effect.forkChild
      );
      yield* Effect.gen(function* checkPendingExecution() {
        yield* Effect.raceFirst(
          Fiber.join(execution),
          Effect.promise(() => responseReady.promise)
        );
        expect(mailStarted).toBe(true);
        expect(executionSettled).toBe(false);
      }).pipe(Effect.ensuring(Effect.sync(() => releaseMail.resolve(null))));
      yield* Fiber.join(execution);
      expect(executionSettled).toBe(true);
    }).pipe(
      Effect.provideService(RuntimeContext, testRuntimeContext),
      Effect.scoped,
      Effect.runPromise
    ));
});
