import * as Cloudflare from "@alchemy.run/cloudflare";
import { scratchStack, toEffect } from "@alchemy.run/test/Core";
import * as Output from "alchemy/Output";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { expect, it } from "vitest";

import {
  ImportProviderGateway,
  ImportProviderGatewayId,
} from "../apps/api/src/infrastructure/import-provider-gateway.js";

const gateway = Provider.succeed(Cloudflare.AI.Gateway, {
  delete: () => Effect.die("Unexpected gateway deletion"),
  lookup: () => Effect.succeed(undefined),
  reconcile: () => Effect.die("Unexpected gateway write"),
});

const providers = Layer.effect(
  Cloudflare.Providers,
  Provider.collection([Cloudflare.AI.Gateway])
).pipe(Layer.provide(gateway));

const gatewayPlan = (stage: string) => {
  const scratch = scratchStack({ providers, stage }, "MealPlanner");
  return toEffect(scratch.plan(ImportProviderGateway), {
    providers,
    stage,
    state: scratch.state,
  }).pipe(Effect.runPromise);
};

it("only looks up the account-wide recipe gateway for PR previews", async () => {
  const preview = await gatewayPlan("pr-324");
  expect(Object.keys(preview.resources)).toEqual([]);
  expect(Output.isLookupExpr(preview.output)).toBe(true);
  expect(preview.output.LogicalId).toBe(ImportProviderGatewayId);
});

it("fails a preview if the shared gateway is missing", async () => {
  const stage = "pr-2";
  const scratch = scratchStack({ providers, stage }, "MealPlanner");
  const output = ImportProviderGateway.pipe(
    Effect.map((resource) => ({
      importProviderGatewayId: resource.gatewayId,
    }))
  );
  await expect(
    toEffect(scratch.deploy(output), {
      providers,
      stage,
      state: scratch.state,
    }).pipe(Effect.runPromise)
  ).rejects.toThrow(/found no resource/u);
});

it.each(["prod", "e2e", "pr-324-copy"])(
  "still manages the recipe gateway in %s",
  async (stage) => {
    const plan = await gatewayPlan(stage);
    expect(Object.keys(plan.resources)).toEqual(["ImportProviderGateway"]);
    expect(plan.resources["ImportProviderGateway"]?.action).toBe("create");
  }
);
