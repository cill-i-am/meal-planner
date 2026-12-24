import {
  HouseholdMealPlanCurrentPrincipal,
  HouseholdSessionAuth,
  ProblemDetails,
} from "@meal-planner/household-api";
import { Effect, Layer, Schema } from "effect";
import { HttpServerResponse } from "effect/http";
import {
  HttpApi,
  HttpApiBuilder,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiMiddleware,
} from "effect/http-api";

import { JsonHttpPlatformServices } from "../../../infrastructure/json-http-platform.js";
import { AuthenticatedOrganizationResolver } from "../../auth/auth.principal.js";
import type { HouseholdDomainWorkerMethods } from "../household-domain-worker.js";
import { HouseholdSessionAuthLive } from "../household.http.js";
import { makeHouseholdMemberAdmission } from "../rpc/command-envelope.js";
import { HouseholdAuthorityServicesLive } from "../shared-kernel/authority-services.live.js";
import {
  GroceryPreference,
  GroceryResolution,
  GroceryShop,
} from "./grocery-preferences.model.js";

const InvalidGroceryRequest = ProblemDetails(400, "invalid_grocery_request");
const GroceryUnavailable = ProblemDetails(
  503,
  "grocery_preferences_unavailable"
);

const unavailable = GroceryUnavailable.make({
  code: "grocery_preferences_unavailable",
  message: "Household grocery preferences are temporarily unavailable.",
  status: 503,
});

class GrocerySchemaErrors extends HttpApiMiddleware.Service<GrocerySchemaErrors>()(
  "GrocerySchemaErrors",
  { error: InvalidGroceryRequest }
) {}

const GrocerySchemaErrorsLive = HttpApiMiddleware.layerSchemaErrorTransform(
  GrocerySchemaErrors,
  (schemaError) =>
    schemaError.kind === "Body" || schemaError.kind === "ResponseHeaders"
      ? Effect.logError("household.grocery.response_schema_error").pipe(
          Effect.andThen(
            HttpServerResponse.json(unavailable, {
              headers: { "content-type": "application/problem+json" },
              status: 503,
            }).pipe(Effect.orDie)
          )
        )
      : Effect.fail(
          InvalidGroceryRequest.make({
            code: "invalid_grocery_request",
            message: "The grocery request is invalid.",
            status: 400,
          })
        )
);

const GroceryPreferencesApi = HttpApi.make("groceryPreferencesApi")
  .annotate(HttpApi.PayloadParseOptions, { onExcessProperty: "error" })
  .add(
    HttpApiGroup.make("groceryPreferences")
      .add(
        HttpApiEndpoint.put("save", "/v1/grocery-preferences", {
          error: GroceryUnavailable,
          payload: GroceryPreference,
          success: GroceryPreference,
        }),
        HttpApiEndpoint.post("resolve", "/v1/grocery-preferences/resolve", {
          error: GroceryUnavailable,
          payload: GroceryShop,
          success: GroceryResolution,
        })
      )
      .middleware(HouseholdSessionAuth)
      .middleware(GrocerySchemaErrors)
  );

const householdAdmission = Effect.gen(function* getHouseholdAdmission() {
  const principal = yield* HouseholdMealPlanCurrentPrincipal;
  return yield* makeHouseholdMemberAdmission(principal);
});

export const makeGroceryPreferencesRequestLayer = (options: {
  readonly domain: Pick<
    HouseholdDomainWorkerMethods,
    "resolveGroceryPreference" | "saveGroceryPreference"
  >;
  readonly resolver: AuthenticatedOrganizationResolver;
}) => {
  const handlers = HttpApiBuilder.group(
    GroceryPreferencesApi,
    "groceryPreferences",
    (group) =>
      group
        .handle("save", ({ payload }) =>
          Effect.gen(function* saveGroceryPreference() {
            const admission = yield* householdAdmission;
            const preference =
              yield* Schema.encodeEffect(GroceryPreference)(payload);
            const result = yield* options.domain.saveGroceryPreference({
              admission,
              preference,
            });
            return yield* Schema.decodeUnknownEffect(GroceryPreference)(result);
          }).pipe(Effect.mapError(() => unavailable))
        )
        .handle("resolve", ({ payload }) =>
          Effect.gen(function* resolveGroceryPreference() {
            const admission = yield* householdAdmission;
            const shop = yield* Schema.encodeEffect(GroceryShop)(payload);
            const result = yield* options.domain.resolveGroceryPreference({
              admission,
              shop,
            });
            return yield* Schema.decodeUnknownEffect(GroceryResolution)(result);
          }).pipe(Effect.mapError(() => unavailable))
        )
  );
  return HttpApiBuilder.layer(GroceryPreferencesApi).pipe(
    Layer.provide(handlers),
    Layer.provide(GrocerySchemaErrorsLive),
    Layer.provide(HouseholdSessionAuthLive),
    Layer.provide(HouseholdAuthorityServicesLive),
    Layer.provide(
      Layer.succeed(AuthenticatedOrganizationResolver, options.resolver)
    ),
    Layer.provide(JsonHttpPlatformServices)
  );
};
