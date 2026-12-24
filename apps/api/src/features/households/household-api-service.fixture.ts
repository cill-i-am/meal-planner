import * as Cloudflare from "@alchemy.run/cloudflare";
import { makeWorkflowBridge } from "@alchemy.run/cloudflare/Workflows";
import { FamilyServiceLive } from "@meal-planner/families/application";
import {
  HouseholdMemberDepartureOperation,
  HouseholdPeopleUnavailable,
  ProfileCommand,
} from "@meal-planner/household-api";
import type {
  CancelledRecipeImportIntent,
  Recipe,
  RecipeImportAction,
  RecipeImportIntent,
  RecipeImportTimeline,
  SucceededRecipeImportIntent,
} from "@meal-planner/recipe-import-api";
import { RuntimeContext } from "alchemy";
import { WorkflowEntrypoint } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import type { AnyD1Database } from "drizzle-orm/d1";
import { Effect, Layer, Option, Redacted, Schema } from "effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { makeAlchemyMealPlannerAuth } from "../auth/auth.alchemy.js";
import * as authSchema from "../auth/auth.database-schema.js";
import {
  AuthenticatedOrganizationResolver,
  AuthPrincipalResolver,
  makeAuthenticatedOrganizationResolver,
  makeAuthPrincipalResolver,
} from "../auth/auth.principal.js";
import { FamilyStoreLive, familyHttpApiLayer } from "../families/index.js";
import {
  RecipeImportHouseholdDomain,
  makeRecipeImportHttpApiLayer,
} from "../imports/import-intent-api.http.js";
import { RecipeImportWorkflowDispatcher } from "../imports/import-workflow-dispatcher.js";
import { makePrivateConfirmationHttpLayer } from "../private-output/private-confirmation.http.js";
import type {
  PrivateOutputApiPort,
  PrivateOutputMutationPort,
} from "../private-output/private-output-binding.js";
import { makeAuthOutputFence } from "../private-output/private-output-mutation.js";
import { handlePrivateInterviewRequest } from "../private-output/private-output.http.js";
import type {
  HouseholdAdmitImportBatchInput,
  HouseholdClaimImportBatchItemInput,
  HouseholdCompleteImportBatchItemInput,
  HouseholdFailImportBatchItemInput,
  HouseholdReadImportBatchInput,
  HouseholdRecordImportBatchDispatchInput,
} from "./batches/household-import-batch.contract.js";
import {
  HouseholdClaimAcquisitionAttemptInput,
  HouseholdCommitAcquisitionEvidenceInput,
  HouseholdMutateEvidenceStageInput,
  HouseholdObserveEvidenceReferenceInput,
  HouseholdPrepareRecipeRecoveryInput,
  HouseholdReadAcquisitionAttemptsInput,
  HouseholdReadEvidenceReferencesInput,
  HouseholdReadEvidenceStageInput,
  HouseholdReadImportTerminalCheckpointInput,
  HouseholdReadRecipeRecoveryAttemptInput,
} from "./evidence/household-evidence.contract.js";
import type {
  HouseholdClaimAcquisitionAttemptResult,
  HouseholdCommitAcquisitionEvidenceResult,
  HouseholdMutateEvidenceStageResult,
  HouseholdObserveEvidenceReferenceResult,
  HouseholdPrepareRecipeRecoveryResult,
  HouseholdReadAcquisitionAttemptsResult,
  HouseholdReadEvidenceReferencesResult,
  HouseholdReadEvidenceStageResult,
  HouseholdReadImportTerminalCheckpointResult,
  HouseholdReadRecipeRecoveryAttemptResult,
} from "./evidence/household-evidence.contract.js";
import { HouseholdCreatorLive } from "./family-membership.js";
import { makeGroceryPreferencesRequestLayer } from "./groceries/grocery-preferences.http.js";
import type { HouseholdDomainWorkerMethods } from "./household-domain-worker.js";
import type {
  HouseholdMealPlanWire,
  HouseholdPlanningContentWire,
  HouseholdSavedRecipePageWire,
} from "./household-meal-plan.contract.js";
import {
  makeHouseholdDomainGateway,
  makeHouseholdInvitationRecipientVerifier,
  makeHouseholdMealPlanGateway,
  makeHouseholdMealPlanRequestLayer,
  makeHouseholdPlanningContentGateway,
  makeHouseholdPlanningContentRequestLayer,
  makeHouseholdPeopleGateway,
  makeHouseholdPeopleRequestLayer,
  makeHouseholdRequestLayer,
} from "./household-request-composition.js";
import type {
  HouseholdEnsureInput,
  HouseholdMetadata,
} from "./household.contract.js";
import { HouseholdMemberDepartureSystemState } from "./people/household-people.contract.js";
import {
  HouseholdPeopleControlPlaneUnavailable,
  makeHouseholdPeopleControlPlane,
} from "./people/household-people.control-plane.js";
import type { HouseholdPeopleControlPlane } from "./people/household-people.control-plane.js";
import {
  makeMemberDepartureWorkflowStarter,
  MemberDepartureWorkflowInput,
} from "./people/member-departure.js";
import type { MemberDepartureWorkflowStarter } from "./people/member-departure.js";
import {
  coordinateMemberDeparture,
  makeMemberDepartureWorkflowPorts,
} from "./people/member-departure.workflow.js";
import type {
  MemberDepartureHouseholdPort,
  MemberDepartureWorkflowPorts,
} from "./people/member-departure.workflow.js";
import type {
  HouseholdAdmitRecipeImportInput,
  HouseholdAnswerRecipeImportActionInput,
  HouseholdCancelRecipeImportInput,
  HouseholdCommitRecipeImportDraftInput,
  HouseholdConfirmRecipeImportActionInput,
  HouseholdReadRecipeImportActionInput,
  HouseholdReadRecipeImportInput,
  HouseholdReadRecipeInput,
  HouseholdRecipePage,
  HouseholdRecipePageInput,
  HouseholdResolveRecipeImportSourceInput,
  HouseholdTransitionRecipeImportLifecycleInput,
  HouseholdActiveRecipeImportActionResult,
  HouseholdAdmitRecipeImportResult,
  HouseholdRecordRecipeImportDispatchResult,
} from "./recipe-import/household-recipe-import.contract.js";
import { HouseholdRecordRecipeImportDispatchInput } from "./recipe-import/household-recipe-import.contract.js";

const baseURL = "https://meal-planner.test";

const testRuntimeContext = RuntimeContext.of({
  Type: "HouseholdApiTestRuntimeContext",
  env: {},
  get: <T>() => Effect.succeed<T | undefined>(undefined),
  id: "household-api-test",
  set: (id) => Effect.succeed(id),
});

const RpcErrorEnvelope = Schema.Struct({
  _tag: Schema.Literal("~alchemy/rpc/error"),
  error: Schema.Struct({
    _tag: Schema.optionalKey(Schema.String),
    reason: Schema.optionalKey(Schema.String),
  }),
});

const failureStatus = (reason: string | undefined) => {
  if (reason === "intent_not_found") {
    return 404;
  }
  if (reason === "generation_conflict" || reason === "idempotency_conflict") {
    return 409;
  }
  return 400;
};

const rpcResponse = (value: Schema.Json) => {
  const decoded = Schema.decodeUnknownOption(RpcErrorEnvelope)(value);
  if (Option.isNone(decoded)) {
    return Response.json(value);
  }
  const { _tag: errorTag, reason } = decoded.value.error;
  const status = failureStatus(reason);
  return Response.json({ errorTag, reason, rejected: true }, { status });
};

interface HouseholdApiFixtureEnv {
  readonly PrivateOutputApi: PrivateOutputApiPort;
  readonly PrivateOutputMutations: PrivateOutputMutationPort;
  readonly BETTER_AUTH_SECRET: string;
  readonly HOUSEHOLD_TEST_OBSERVATIONS: {
    readonly get: (key: string) => Promise<string | null>;
    readonly put: (key: string, value: string) => Promise<void>;
  };
  readonly HouseholdDomainWorker: {
    readonly readGroceryPreferences: (
      input: Parameters<
        HouseholdDomainWorkerMethods["readGroceryPreferences"]
      >[0]
    ) => Promise<
      Effect.Success<
        ReturnType<HouseholdDomainWorkerMethods["readGroceryPreferences"]>
      >
    >;
    readonly resolveGroceryPreference: (
      input: Parameters<
        HouseholdDomainWorkerMethods["resolveGroceryPreference"]
      >[0]
    ) => Promise<
      Effect.Success<
        ReturnType<HouseholdDomainWorkerMethods["resolveGroceryPreference"]>
      >
    >;
    readonly saveGroceryPreference: (
      input: Parameters<
        HouseholdDomainWorkerMethods["saveGroceryPreference"]
      >[0]
    ) => Promise<
      Effect.Success<
        ReturnType<HouseholdDomainWorkerMethods["saveGroceryPreference"]>
      >
    >;
    readonly admitImportBatch: (
      input: HouseholdAdmitImportBatchInput
    ) => Promise<Schema.Json>;
    readonly admitRecipeImport: (
      input: HouseholdAdmitRecipeImportInput
    ) => Promise<typeof HouseholdAdmitRecipeImportResult.Encoded>;
    readonly answerRecipeImportAction: (
      input: HouseholdAnswerRecipeImportActionInput
    ) => Promise<typeof RecipeImportIntent.Encoded>;
    readonly approveMealPlan: (
      input: Parameters<HouseholdDomainWorkerMethods["approveMealPlan"]>[0]
    ) => Promise<HouseholdMealPlanWire>;
    readonly createMealPlan: (
      input: Parameters<HouseholdDomainWorkerMethods["createMealPlan"]>[0]
    ) => Promise<HouseholdMealPlanWire>;
    readonly changeMealPlan: (
      input: Parameters<HouseholdDomainWorkerMethods["changeMealPlan"]>[0]
    ) => Promise<HouseholdMealPlanWire>;
    readonly readPlanningContent: (
      input: Parameters<HouseholdDomainWorkerMethods["readPlanningContent"]>[0]
    ) => Promise<HouseholdPlanningContentWire>;
    readonly mutatePlanningContent: (
      input: Parameters<
        HouseholdDomainWorkerMethods["mutatePlanningContent"]
      >[0]
    ) => Promise<HouseholdPlanningContentWire>;
    readonly listSavedRecipes: (
      input: Parameters<HouseholdDomainWorkerMethods["listSavedRecipes"]>[0]
    ) => Promise<HouseholdSavedRecipePageWire>;
    readonly proposeMealPlanRevision: (
      input: Parameters<
        HouseholdDomainWorkerMethods["proposeMealPlanRevision"]
      >[0]
    ) => Promise<HouseholdMealPlanWire>;
    readonly acceptMealPlanRevision: (
      input: Parameters<
        HouseholdDomainWorkerMethods["acceptMealPlanRevision"]
      >[0]
    ) => Promise<HouseholdMealPlanWire>;
    readonly rejectMealPlanRevision: (
      input: Parameters<
        HouseholdDomainWorkerMethods["rejectMealPlanRevision"]
      >[0]
    ) => Promise<HouseholdMealPlanWire>;
    readonly cancelRecipeImport: (
      input: HouseholdCancelRecipeImportInput
    ) => Promise<typeof CancelledRecipeImportIntent.Encoded>;
    readonly claimImportBatchItem: (
      input: HouseholdClaimImportBatchItemInput
    ) => Promise<Schema.Json>;
    readonly claimAcquisitionAttempt: (
      input: typeof HouseholdClaimAcquisitionAttemptInput.Encoded
    ) => Promise<typeof HouseholdClaimAcquisitionAttemptResult.Encoded>;
    readonly completeImportBatchItem: (
      input: HouseholdCompleteImportBatchItemInput
    ) => Promise<Schema.Json>;
    readonly commitAcquisitionEvidence: (
      input: typeof HouseholdCommitAcquisitionEvidenceInput.Encoded
    ) => Promise<typeof HouseholdCommitAcquisitionEvidenceResult.Encoded>;
    readonly mutateEvidenceStage: (
      input: typeof HouseholdMutateEvidenceStageInput.Encoded
    ) => Promise<typeof HouseholdMutateEvidenceStageResult.Encoded>;
    readonly commitRecipeImportDraft: (
      input: HouseholdCommitRecipeImportDraftInput
    ) => Promise<typeof HouseholdActiveRecipeImportActionResult.Encoded>;
    readonly confirmMemberAccessRevoked: (
      input: Parameters<
        HouseholdDomainWorkerMethods["confirmMemberAccessRevoked"]
      >[0]
    ) => Promise<Schema.Json>;
    readonly observeEvidenceReference: (
      input: typeof HouseholdObserveEvidenceReferenceInput.Encoded
    ) => Promise<typeof HouseholdObserveEvidenceReferenceResult.Encoded>;
    readonly prepareRecipeRecovery: (
      input: typeof HouseholdPrepareRecipeRecoveryInput.Encoded
    ) => Promise<typeof HouseholdPrepareRecipeRecoveryResult.Encoded>;
    readonly readEvidenceReferences: (
      input: typeof HouseholdReadEvidenceReferencesInput.Encoded
    ) => Promise<typeof HouseholdReadEvidenceReferencesResult.Encoded>;
    readonly readAcquisitionAttempts: (
      input: typeof HouseholdReadAcquisitionAttemptsInput.Encoded
    ) => Promise<typeof HouseholdReadAcquisitionAttemptsResult.Encoded>;
    readonly readEvidenceStage: (
      input: typeof HouseholdReadEvidenceStageInput.Encoded
    ) => Promise<typeof HouseholdReadEvidenceStageResult.Encoded>;
    readonly readImportTerminalCheckpoint: (
      input: typeof HouseholdReadImportTerminalCheckpointInput.Encoded
    ) => Promise<typeof HouseholdReadImportTerminalCheckpointResult.Encoded>;
    readonly readRecipeRecoveryAttempt: (
      input: typeof HouseholdReadRecipeRecoveryAttemptInput.Encoded
    ) => Promise<typeof HouseholdReadRecipeRecoveryAttemptResult.Encoded>;
    readonly confirmRecipeImportAction: (
      input: HouseholdConfirmRecipeImportActionInput
    ) => Promise<typeof SucceededRecipeImportIntent.Encoded>;
    readonly ensureHousehold: (
      input: HouseholdEnsureInput
    ) => Promise<HouseholdMetadata>;
    readonly finalizeMemberDeparture: (
      input: Parameters<
        HouseholdDomainWorkerMethods["finalizeMemberDeparture"]
      >[0]
    ) => Promise<Schema.Json>;
    readonly failImportBatchItem: (
      input: HouseholdFailImportBatchItemInput
    ) => Promise<Schema.Json>;
    readonly readMealPlan: (
      input: Parameters<HouseholdDomainWorkerMethods["readMealPlan"]>[0]
    ) => Promise<HouseholdMealPlanWire | null>;
    readonly getMemberDeparture: (
      input: Parameters<HouseholdDomainWorkerMethods["getMemberDeparture"]>[0]
    ) => Promise<Schema.Json>;
    readonly getMemberDepartureByMutation: (
      input: Parameters<
        HouseholdDomainWorkerMethods["getMemberDepartureByMutation"]
      >[0]
    ) => Promise<Schema.Json>;
    readonly markMemberDepartureRepairRequired: (
      input: Parameters<
        HouseholdDomainWorkerMethods["markMemberDepartureRepairRequired"]
      >[0]
    ) => Promise<Schema.Json>;
    readonly readImportBatch: (
      input: HouseholdReadImportBatchInput
    ) => Promise<Schema.Json>;
    readonly readRecipe: (
      input: HouseholdReadRecipeInput
    ) => Promise<typeof Recipe.Encoded>;
    readonly readRecipeImport: (
      input: HouseholdReadRecipeImportInput
    ) => Promise<typeof RecipeImportIntent.Encoded>;
    readonly readRecipeImportAction: (
      input: HouseholdReadRecipeImportActionInput
    ) => Promise<typeof RecipeImportAction.Encoded>;
    readonly readRecipeImportTimeline: (
      input: HouseholdReadRecipeImportInput
    ) => Promise<typeof RecipeImportTimeline.Encoded>;
    readonly recordRecipeImportDispatch: (
      input: HouseholdRecordRecipeImportDispatchInput
    ) => Promise<typeof HouseholdRecordRecipeImportDispatchResult.Encoded>;
    readonly recordImportBatchDispatch: (
      input: HouseholdRecordImportBatchDispatchInput
    ) => Promise<void>;
    readonly listRecipeBank: (
      input: HouseholdRecipePageInput
    ) => Promise<typeof HouseholdRecipePage.Encoded>;
    readonly resolveRecipeImportSource: (
      input: HouseholdResolveRecipeImportSourceInput
    ) => Promise<typeof RecipeImportIntent.Encoded>;
    readonly transitionRecipeImportLifecycle: (
      input: HouseholdTransitionRecipeImportLifecycleInput
    ) => Promise<typeof RecipeImportIntent.Encoded>;
  };
  readonly MemberDepartureTestWorkflow: RawMemberDepartureWorkflowBinding;
  readonly MealPlannerAuthDatabase: AnyD1Database;
}

const NativeWorkflowStatus = Schema.Struct({
  status: Schema.Literals([
    "complete",
    "errored",
    "paused",
    "queued",
    "running",
    "terminated",
    "waiting",
    "waitingForPause",
  ]),
});

interface RawMemberDepartureWorkflowInstance {
  readonly sendEvent: (event: {
    readonly payload?: Schema.Json;
    readonly type: string;
  }) => Promise<void>;
  readonly status: () => Promise<Schema.Json>;
}

interface RawMemberDepartureWorkflowBinding {
  readonly createBatch: (
    batch: readonly {
      readonly id?: string;
      readonly params?: Schema.Json;
    }[]
  ) => Promise<readonly RawMemberDepartureWorkflowInstance[]>;
  readonly get: (id: string) => Promise<RawMemberDepartureWorkflowInstance>;
}

const testSystemOperations = [
  "claim-acquisition-attempt",
  "claim-batch-item",
  "commit-acquisition-evidence",
  "complete-batch-item",
  "commit-draft",
  "fail-batch-item",
  "mutate-evidence-stage",
  "observe-evidence-reference",
  "prepare-recipe-recovery",
  "read-acquisition-attempts",
  "read-evidence-references",
  "read-evidence-stage",
  "read-recipe-recovery-attempt",
  "read-terminal-checkpoint",
  "resolve",
  "transition-lifecycle",
] as const;
type TestSystemOperation = (typeof testSystemOperations)[number];
const isTestSystemOperation = (
  operation: string | null
): operation is TestSystemOperation =>
  operation !== null &&
  (testSystemOperations as readonly string[]).includes(operation);

const handleMalformedPrivateCommand = async (env: HouseholdApiFixtureEnv) => {
  try {
    const accepted = await env.HouseholdDomainWorker.ensureHousehold({
      admission: {
        actor: { _tag: "Member", actorId: "a".repeat(64) },
        organizationId: "organization-private-malformed",
      },
      unexpectedAuthority: true,
    } as never);
    const rpcResult = accepted as HouseholdMetadata & {
      readonly _tag?: string;
    };
    return rpcResult._tag === "~alchemy/rpc/error"
      ? Response.json({ rejected: true }, { status: 400 })
      : Response.json({ rejected: false }, { status: 500 });
  } catch {
    return Response.json({ rejected: true }, { status: 400 });
  }
};

const handleTestSystemOperation = async (
  request: Request,
  env: HouseholdApiFixtureEnv,
  operation: TestSystemOperation
) => {
  try {
    const input = Schema.decodeUnknownSync(Schema.Json)(await request.json());
    let result: Schema.Json;
    switch (operation) {
      case "claim-acquisition-attempt": {
        result = await env.HouseholdDomainWorker.claimAcquisitionAttempt(
          Schema.decodeUnknownSync(
            Schema.toEncoded(HouseholdClaimAcquisitionAttemptInput),
            { onExcessProperty: "error" }
          )(input)
        );
        break;
      }
      case "commit-draft": {
        result = await env.HouseholdDomainWorker.commitRecipeImportDraft(
          input as HouseholdCommitRecipeImportDraftInput
        );
        break;
      }
      case "claim-batch-item": {
        result = await env.HouseholdDomainWorker.claimImportBatchItem(
          input as HouseholdClaimImportBatchItemInput
        );
        break;
      }
      case "complete-batch-item": {
        result = await env.HouseholdDomainWorker.completeImportBatchItem(
          input as HouseholdCompleteImportBatchItemInput
        );
        break;
      }
      case "fail-batch-item": {
        result = await env.HouseholdDomainWorker.failImportBatchItem(
          input as HouseholdFailImportBatchItemInput
        );
        break;
      }
      case "mutate-evidence-stage": {
        result = await env.HouseholdDomainWorker.mutateEvidenceStage(
          Schema.decodeUnknownSync(
            Schema.toEncoded(HouseholdMutateEvidenceStageInput),
            { onExcessProperty: "error" }
          )(input)
        );
        break;
      }
      case "observe-evidence-reference": {
        result = await env.HouseholdDomainWorker.observeEvidenceReference(
          Schema.decodeUnknownSync(
            Schema.toEncoded(HouseholdObserveEvidenceReferenceInput),
            { onExcessProperty: "error" }
          )(input)
        );
        break;
      }
      case "prepare-recipe-recovery": {
        result = await env.HouseholdDomainWorker.prepareRecipeRecovery(
          Schema.decodeUnknownSync(
            Schema.toEncoded(HouseholdPrepareRecipeRecoveryInput),
            { onExcessProperty: "error" }
          )(input)
        );
        break;
      }
      case "read-evidence-stage": {
        result = await env.HouseholdDomainWorker.readEvidenceStage(
          Schema.decodeUnknownSync(
            Schema.toEncoded(HouseholdReadEvidenceStageInput),
            { onExcessProperty: "error" }
          )(input)
        );
        break;
      }
      case "read-acquisition-attempts": {
        result = await env.HouseholdDomainWorker.readAcquisitionAttempts(
          Schema.decodeUnknownSync(
            Schema.toEncoded(HouseholdReadAcquisitionAttemptsInput),
            { onExcessProperty: "error" }
          )(input)
        );
        break;
      }
      case "read-evidence-references": {
        result = await env.HouseholdDomainWorker.readEvidenceReferences(
          Schema.decodeUnknownSync(
            Schema.toEncoded(HouseholdReadEvidenceReferencesInput),
            { onExcessProperty: "error" }
          )(input)
        );
        break;
      }
      case "read-terminal-checkpoint": {
        result = await env.HouseholdDomainWorker.readImportTerminalCheckpoint(
          Schema.decodeUnknownSync(
            Schema.toEncoded(HouseholdReadImportTerminalCheckpointInput),
            { onExcessProperty: "error" }
          )(input)
        );
        break;
      }
      case "read-recipe-recovery-attempt": {
        result = await env.HouseholdDomainWorker.readRecipeRecoveryAttempt(
          Schema.decodeUnknownSync(
            Schema.toEncoded(HouseholdReadRecipeRecoveryAttemptInput),
            { onExcessProperty: "error" }
          )(input)
        );
        break;
      }
      case "resolve": {
        result = await env.HouseholdDomainWorker.resolveRecipeImportSource(
          input as HouseholdResolveRecipeImportSourceInput
        );
        break;
      }
      case "transition-lifecycle": {
        result =
          await env.HouseholdDomainWorker.transitionRecipeImportLifecycle(
            input as HouseholdTransitionRecipeImportLifecycleInput
          );
        break;
      }
      default: {
        result = await env.HouseholdDomainWorker.commitAcquisitionEvidence(
          Schema.decodeUnknownSync(
            Schema.toEncoded(HouseholdCommitAcquisitionEvidenceInput),
            { onExcessProperty: "error" }
          )(input)
        );
      }
    }
    return rpcResponse(result);
  } catch {
    return Response.json({ rejected: true }, { status: 400 });
  }
};

const adaptMemberDepartureWorkflowInstance = (
  instance: RawMemberDepartureWorkflowInstance
) => ({
  sendEvent: (event: {
    readonly payload?: Schema.Json;
    readonly type: string;
  }) => Effect.promise(() => instance.sendEvent(event)).pipe(Effect.orDie),
  status: () =>
    Effect.promise(() => instance.status()).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(NativeWorkflowStatus)),
      Effect.orDie
    ),
});

const makeNativeMemberDepartureStarter = (env: HouseholdApiFixtureEnv) =>
  makeMemberDepartureWorkflowStarter({
    createBatch: (batch) =>
      Effect.promise(() =>
        env.MemberDepartureTestWorkflow.createBatch(batch)
      ).pipe(
        Effect.map((instances) =>
          instances.map(adaptMemberDepartureWorkflowInstance)
        ),
        Effect.orDie
      ),
    get: (id) =>
      Effect.promise(() => env.MemberDepartureTestWorkflow.get(id)).pipe(
        Effect.map(adaptMemberDepartureWorkflowInstance),
        Effect.orDie
      ),
  });

const memberDepartureWorkflowExport = {
  kind: "workflow" as const,
  make: (env: HouseholdApiFixtureEnv) =>
    Effect.succeed((rawInput: Schema.Json) =>
      Effect.gen(function* runMemberDepartureFixtureWorkflow() {
        const input = yield* Schema.decodeUnknownEffect(
          MemberDepartureWorkflowInput,
          { onExcessProperty: "error" }
        )(rawInput).pipe(Effect.orDie);
        yield* Effect.promise(() =>
          env.HOUSEHOLD_TEST_OBSERVATIONS.put(
            `member-departure-workflow:${input.organizationId}`,
            JSON.stringify(input)
          )
        );
        const household: MemberDepartureHouseholdPort = {
          confirmMemberAccessRevoked: (command) =>
            Effect.promise(() =>
              env.HouseholdDomainWorker.confirmMemberAccessRevoked(command)
            ).pipe(
              Effect.flatMap(
                Schema.decodeUnknownEffect(
                  Schema.toEncoded(HouseholdMemberDepartureOperation)
                )
              ),
              Effect.orDie
            ),
          finalizeMemberDeparture: (command) =>
            Effect.promise(() =>
              env.HouseholdDomainWorker.finalizeMemberDeparture(command)
            ).pipe(
              Effect.flatMap(
                Schema.decodeUnknownEffect(
                  Schema.toEncoded(HouseholdMemberDepartureOperation)
                )
              ),
              Effect.orDie
            ),
          getMemberDeparture: (command) =>
            Effect.promise(() =>
              env.HouseholdDomainWorker.getMemberDeparture(command)
            ).pipe(
              Effect.flatMap(
                Schema.decodeUnknownEffect(
                  Schema.toEncoded(HouseholdMemberDepartureSystemState)
                )
              ),
              Effect.orDie
            ),
          markMemberDepartureRepairRequired: (command) =>
            Effect.promise(() =>
              env.HouseholdDomainWorker.markMemberDepartureRepairRequired(
                command
              )
            ).pipe(
              Effect.flatMap(
                Schema.decodeUnknownEffect(
                  Schema.toEncoded(HouseholdMemberDepartureOperation)
                )
              ),
              Effect.orDie
            ),
        };
        const ports = makeMemberDepartureWorkflowPorts({
          authDatabase: Effect.succeed(env.MealPlannerAuthDatabase),
          household,
          input,
        });
        const finalizationRepairKey = `member-departure-finalization-repair:${input.operationId}`;
        const forceFinalizationRepair = yield* Effect.promise(async () => {
          const mode = await env.HOUSEHOLD_TEST_OBSERVATIONS.get(
            finalizationRepairKey
          );
          if (mode !== "1") {
            return false;
          }
          await env.HOUSEHOLD_TEST_OBSERVATIONS.put(
            finalizationRepairKey,
            "consumed"
          );
          return true;
        });
        let membershipObservation = 0;
        const workflowPorts: MemberDepartureWorkflowPorts =
          forceFinalizationRepair
            ? {
                ...ports,
                observeMembership: (state) => {
                  membershipObservation += 1;
                  return membershipObservation === 2
                    ? Effect.succeed({
                        _tag: "Observed" as const,
                        present: true,
                      })
                    : ports.observeMembership(state);
                },
              }
            : ports;
        return yield* coordinateMemberDeparture(
          input,
          workflowPorts,
          undefined,
          "2 seconds"
        );
      })
    ),
};

const AlchemyRuntimeContractKey = "shape";
const memberDepartureEntrypoint = Effect.succeed({
  RuntimeContext: {
    exports: Effect.succeed({
      MemberDepartureTestWorkflow: memberDepartureWorkflowExport,
    }),
    [AlchemyRuntimeContractKey]: () => ({}),
  },
});
const MemberDepartureWorkflowBridge = makeWorkflowBridge(WorkflowEntrypoint, {
  entrypoint: memberDepartureEntrypoint,
  stack: { name: "meal-planner", stage: "test" },
})("MemberDepartureTestWorkflow");

export class MemberDepartureTestWorkflow extends MemberDepartureWorkflowBridge {}

/**
 * Provider-free host shell. Authentication, membership resolution, private
 * routing, recipe selection, and meal-plan mutation all use production code.
 */
export default {
  fetch: (request: Request, env: HouseholdApiFixtureEnv) => {
    if (request.headers.get("x-test-native-log-probe") === "1") {
      console.info("Synthetic native log capture probe");
      return new Response(null, { status: 204 });
    }
    if (request.headers.get("x-test-private-household-malformed") === "1") {
      return handleMalformedPrivateCommand(env);
    }
    const testSystemOperation = request.headers.get(
      "x-test-household-system-operation"
    );
    if (isTestSystemOperation(testSystemOperation)) {
      return handleTestSystemOperation(request, env, testSystemOperation);
    }
    const householdDomain =
      Cloudflare.makeRpcStub<HouseholdDomainWorkerMethods>(
        env.HouseholdDomainWorker
      );
    return Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* scopedHouseholdApiRequest() {
          const auth = yield* makeAlchemyMealPlannerAuth({
            baseURL,
            database: drizzle(env.MealPlannerAuthDatabase),
            outputFence: makeAuthOutputFence(env.PrivateOutputMutations),
            schema: authSchema,
            secret: Redacted.make(env.BETTER_AUTH_SECRET),
            sendPasswordResetEmail: () => Promise.resolve(),
            verifyInvitationRecipient:
              yield* makeHouseholdInvitationRecipientVerifier(householdDomain),
          });

          if (
            new URL(request.url).pathname === "/api/auth/__test/organization" &&
            request.method === "POST"
          ) {
            const body = yield* Schema.decodeUnknownEffect(
              Schema.Struct({ name: Schema.String, slug: Schema.String })
            )(yield* Effect.promise(() => request.json()));
            const organization = yield* auth.api.createOrganization({
              body,
              headers: request.headers,
            });
            return Response.json(organization);
          }
          if (new URL(request.url).pathname.startsWith("/api/auth/")) {
            return HttpServerResponse.toWeb(
              yield* auth.fetchHttpEffect(request)
            );
          }
          return yield* Effect.gen(function* routeHouseholdApiRequest() {
            let privateAuthorityReads = 0;
            const privateAuthorityBarrier = request.headers.get(
              "x-test-private-output-authority-barrier"
            );
            const confirmationBarrier = (
              phase: "before" | "after" | "before-release"
            ) =>
              Effect.gen(function* awaitConfirmationBarrier() {
                const barrier = request.headers.get(
                  `x-test-private-confirmation-${phase}`
                );
                if (barrier === null) {
                  return;
                }
                yield* Effect.promise(() =>
                  env.HOUSEHOLD_TEST_OBSERVATIONS.put(
                    `private-confirmation-${phase}:${barrier}`,
                    "ready"
                  )
                );
                let release: string | null = null;
                while (release === null) {
                  release = yield* Effect.promise(() =>
                    env.HOUSEHOLD_TEST_OBSERVATIONS.get(
                      `private-confirmation-release:${barrier}`
                    )
                  );
                  if (release === null) {
                    yield* Effect.sleep("10 millis");
                  }
                }
                if (release === "drop") {
                  return yield* Effect.die(
                    new Error("Synthetic lost canonical confirmation result")
                  );
                }
              });
            const privateHousehold = {
              listHouseholdPeople: (
                input: Parameters<
                  HouseholdDomainWorkerMethods["listHouseholdPeople"]
                >[0]
              ) =>
                householdDomain.listHouseholdPeople(input).pipe(
                  Effect.tap(() =>
                    Effect.gen(function* listHouseholdPeople() {
                      privateAuthorityReads += 1;
                      if (privateAuthorityReads === 1) {
                        yield* confirmationBarrier("before-release");
                      }
                      if (
                        request.headers.get(
                          "x-test-private-output-authority-failure"
                        ) === "1" &&
                        privateAuthorityReads === 2
                      ) {
                        return yield* Effect.fail(
                          HouseholdPeopleUnavailable.make({})
                        );
                      }
                      if (
                        privateAuthorityBarrier !== null &&
                        privateAuthorityReads === 2
                      ) {
                        yield* Effect.promise(() =>
                          env.HOUSEHOLD_TEST_OBSERVATIONS.put(
                            `private-output-read:${privateAuthorityBarrier}`,
                            "ready"
                          )
                        );
                        while (
                          yield* Effect.promise(() =>
                            env.HOUSEHOLD_TEST_OBSERVATIONS.get(
                              `private-output-release:${privateAuthorityBarrier}`
                            )
                          ).pipe(Effect.map((value) => value !== "release"))
                        ) {
                          yield* Effect.sleep("10 millis");
                        }
                      }
                    })
                  )
                ),
              mutateInterviewProfile: (
                input: Parameters<
                  HouseholdDomainWorkerMethods["mutateInterviewProfile"]
                >[0]
              ) =>
                confirmationBarrier("before").pipe(
                  Effect.tap(() =>
                    Effect.promise(async () => {
                      const observation = request.headers.get(
                        "x-test-private-confirmation-observation"
                      );
                      if (observation === null) {
                        return;
                      }
                      const key = `private-confirmation-household-calls:${observation}`;
                      const count = Number(
                        (await env.HOUSEHOLD_TEST_OBSERVATIONS.get(key)) ?? "0"
                      );
                      await env.HOUSEHOLD_TEST_OBSERVATIONS.put(
                        key,
                        String(count + 1)
                      );
                    })
                  ),
                  Effect.andThen(() => {
                    const substitutedCommand = request.headers.get(
                      "x-test-private-confirmation-command"
                    );
                    return householdDomain.mutateInterviewProfile(
                      substitutedCommand === null
                        ? input
                        : {
                            ...input,
                            payload: {
                              ...input.payload,
                              command: Schema.decodeUnknownSync(
                                ProfileCommand,
                                { onExcessProperty: "error" }
                              )(JSON.parse(substitutedCommand)),
                            },
                          }
                    );
                  }),
                  Effect.tap(() => confirmationBarrier("after"))
                ),
              readPersonProfile: (
                input: Parameters<
                  HouseholdDomainWorkerMethods["readPersonProfile"]
                >[0]
              ) => householdDomain.readPersonProfile(input),
            };
            const privateResponse = yield* handlePrivateInterviewRequest({
              auth,
              household: privateHousehold,
              output: env.PrivateOutputApi,
              request,
            });
            if (privateResponse !== null) {
              return privateResponse;
            }
            const resolver = makeAuthenticatedOrganizationResolver({ auth });
            const principalResolver = makeAuthPrincipalResolver({ auth });
            const importServices = Layer.mergeAll(
              Layer.succeed(AuthPrincipalResolver, principalResolver),
              Layer.succeed(AuthenticatedOrganizationResolver, resolver),
              Layer.succeed(RecipeImportHouseholdDomain, householdDomain),
              Layer.succeed(
                RecipeImportWorkflowDispatcher,
                RecipeImportWorkflowDispatcher.of({
                  dispatch: ({ admission, committed }) =>
                    Schema.decodeUnknownEffect(
                      HouseholdRecordRecipeImportDispatchInput,
                      { onExcessProperty: "error" }
                    )({
                      admission: {
                        actor: {
                          _tag: "System",
                          purpose: "import_workflow_dispatch",
                        },
                        organizationId: admission.organizationId,
                      },
                      dispatchId: committed.dispatchId,
                      originalTrace: {
                        correlationId: "00000000-0000-4000-8000-000000000188",
                      },
                      outcome: "started",
                      workflowIdentity: committed.workflowIdentity,
                    }).pipe(
                      Effect.flatMap(
                        householdDomain.recordRecipeImportDispatch
                      ),
                      Effect.asVoid,
                      Effect.orDie
                    ),
                })
              )
            );
            const householdLayer = makeHouseholdRequestLayer({
              gateway: makeHouseholdDomainGateway({
                ensureHousehold: householdDomain.ensureHousehold,
              }),
              resolver,
            });
            const mealPlanLayer = makeHouseholdMealPlanRequestLayer({
              gateway: makeHouseholdMealPlanGateway({
                domain: householdDomain,
              }),
              resolver,
            });
            const planningContentLayer =
              makeHouseholdPlanningContentRequestLayer({
                gateway: makeHouseholdPlanningContentGateway({
                  domain: householdDomain,
                }),
                resolver,
              });
            const nativeDepartureWorkflow =
              makeNativeMemberDepartureStarter(env);
            const departureCrash = request.headers.get(
              "x-test-member-departure-crash"
            );
            const forceFinalizationRepair =
              request.headers.get(
                "x-test-member-departure-finalization-repair"
              ) === "1";
            const departureWorkflow: MemberDepartureWorkflowStarter = {
              confirmTerminal: nativeDepartureWorkflow.confirmTerminal,
              ensureStarted: (input) =>
                Effect.gen(function* startFixtureDeparture() {
                  if (forceFinalizationRepair) {
                    yield* Effect.promise(() =>
                      env.HOUSEHOLD_TEST_OBSERVATIONS.put(
                        `member-departure-finalization-repair:${input.operationId}`,
                        "1"
                      )
                    );
                  }
                  yield* nativeDepartureWorkflow.ensureStarted(input);
                  if (departureCrash === "before-removal") {
                    return yield* Effect.die(
                      "Injected crash before membership removal"
                    );
                  }
                }),
              signalRemovalOutcome: (input, outcome) =>
                departureCrash === "after-removal-before-signal"
                  ? Effect.die("Injected crash after membership removal")
                  : nativeDepartureWorkflow.signalRemovalOutcome(
                      input,
                      outcome
                    ),
            };
            const invitationFailure = request.headers.get(
              "x-test-invitation-failure"
            );
            const nativePeopleControlPlane = makeHouseholdPeopleControlPlane({
              auth,
              database: drizzle(env.MealPlannerAuthDatabase),
            });
            const peopleControlPlane: HouseholdPeopleControlPlane = {
              ...nativePeopleControlPlane,
              createInvitation: (input) =>
                invitationFailure === "before-invitation-create"
                  ? Effect.fail(new HouseholdPeopleControlPlaneUnavailable())
                  : nativePeopleControlPlane
                      .createInvitation(input)
                      .pipe(
                        Effect.flatMap((invitation) =>
                          invitationFailure === "after-create-before-response"
                            ? Effect.fail(
                                new HouseholdPeopleControlPlaneUnavailable()
                              )
                            : Effect.succeed(invitation)
                        )
                      ),
            };
            const peopleLayer = makeHouseholdPeopleRequestLayer({
              gateway: makeHouseholdPeopleGateway({
                controlPlane: peopleControlPlane,
                departureWorkflow,
                domain: {
                  archiveHouseholdPerson: (input) =>
                    householdDomain.archiveHouseholdPerson(input),
                  associateAdultInvitation: (input) =>
                    invitationFailure === "after-create-before-association"
                      ? Effect.fail(HouseholdPeopleUnavailable.make({}))
                      : householdDomain.associateAdultInvitation(input),
                  bootstrapCreatorPerson: (input) =>
                    Effect.promise(async () => {
                      await Promise.all([
                        env.HOUSEHOLD_TEST_OBSERVATIONS.put(
                          "people-bootstrap-private-invoked",
                          "true"
                        ),
                        env.HOUSEHOLD_TEST_OBSERVATIONS.put(
                          `people-bootstrap-private-invoked:${input.payload.mutationId}`,
                          "true"
                        ),
                      ]);
                    }).pipe(
                      Effect.flatMap(() =>
                        householdDomain.bootstrapCreatorPerson(input)
                      )
                    ),
                  cancelMemberDeparture: (input) =>
                    householdDomain.cancelMemberDeparture(input),
                  completeAcceptedAdultLink: (input) =>
                    householdDomain.completeAcceptedAdultLink(input),
                  createHouseholdPerson: (input) =>
                    householdDomain.createHouseholdPerson(input),
                  getHouseholdPerson: (input) =>
                    householdDomain.getHouseholdPerson(input),
                  getMemberDeparture: (input) =>
                    householdDomain.getMemberDeparture(input),
                  getMemberDepartureByMutation: (input) =>
                    householdDomain.getMemberDepartureByMutation(input),
                  listHouseholdPeople: (input) =>
                    householdDomain.listHouseholdPeople(input),
                  listProfileVersions: (input) =>
                    householdDomain.listProfileVersions(input),
                  mutatePersonProfile: (input) =>
                    householdDomain.mutatePersonProfile(input),
                  prepareMemberDeparture: (input) =>
                    householdDomain.prepareMemberDeparture(input),
                  preparePersonRemoval: (input) =>
                    householdDomain.preparePersonRemoval(input),
                  readPersonProfile: (input) =>
                    householdDomain.readPersonProfile(input),
                  renameHouseholdPerson: (input) =>
                    householdDomain.renameHouseholdPerson(input),
                  repairAdultAccountLink: (input) =>
                    householdDomain.repairAdultAccountLink(input),
                  restoreHouseholdPerson: (input) =>
                    householdDomain.restoreHouseholdPerson(input),
                  restoreReturningAdultLink: (input) =>
                    householdDomain.restoreReturningAdultLink(input),
                  retryMemberDeparture: (input) =>
                    householdDomain.retryMemberDeparture(input),
                  startMemberDeparture: (input) =>
                    departureCrash === "after-prepare-before-start"
                      ? Effect.die("Injected crash after departure preparation")
                      : householdDomain.startMemberDeparture(input),
                },
                sendInvitationEmail: (input) =>
                  request.headers.get("x-test-invitation-mail-failure") === "1"
                    ? Effect.fail(HouseholdPeopleUnavailable.make({}))
                    : Effect.promise(() =>
                        env.HOUSEHOLD_TEST_OBSERVATIONS.put(
                          `invitation-mail:${input.invitationId}`,
                          input.email
                        )
                      ).pipe(Effect.asVoid),
              }),
              resolver,
            });
            const familyServices = FamilyServiceLive.pipe(
              Layer.provide(HouseholdCreatorLive(householdDomain)),
              Layer.provide(
                FamilyStoreLive(drizzle(env.MealPlannerAuthDatabase))
              )
            );
            const routeHandler = yield* HttpRouter.toHttpEffect(
              Layer.mergeAll(
                familyHttpApiLayer(auth).pipe(
                  Layer.provide(familyServices),
                  HttpRouter.provideRequest(familyServices)
                ),
                householdLayer,
                makePrivateConfirmationHttpLayer({
                  auth,
                  household: privateHousehold,
                  output: env.PrivateOutputApi,
                }),
                mealPlanLayer,
                planningContentLayer,
                makeGroceryPreferencesRequestLayer({
                  domain: householdDomain,
                  resolver,
                }),
                peopleLayer,
                makeRecipeImportHttpApiLayer().pipe(
                  Layer.provide(importServices),
                  HttpRouter.provideRequest(importServices)
                )
              )
            );
            const response = yield* routeHandler.pipe(
              Effect.provideService(
                HttpServerRequest.HttpServerRequest,
                HttpServerRequest.fromWeb(request)
              )
            );
            return HttpServerResponse.toWeb(response);
          });
        }).pipe(Effect.provideService(RuntimeContext, testRuntimeContext))
      )
    );
  },
};
