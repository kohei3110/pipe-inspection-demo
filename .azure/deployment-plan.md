# Deployment plan

Status: Validation Blocked

## Approved architecture

- Microsoft 365 Copilot custom engine agent using TypeScript and Microsoft 365 Agents SDK.
- Azure Container Apps hosts the agent and deterministic inspection tools.
- Microsoft Foundry provides the model endpoint and evaluation capabilities; no hosted agent or Agent Service dependency.
- Synthetic inspection data only. Existing Power BI/Fabric workspace is the reporting target.
- Azure Storage persists published snapshots, evidence, and minimal conversation state.
- Managed identities, Azure Bot Service, ACR, and observability support the application.

## Execution boundaries

Local implementation and validation are approved. Before provisioning, identify and confirm the exact subscription, region, model deployment, tenant, workspace, permissions, and cost limit. Do not create resources, grant permissions, or publish an application against inferred targets.

## Preparation steps

1. Inspect tools and authenticated contexts without modifying remote resources.
2. Implement and validate deterministic data, analytics, authorization, and priority rules.
3. Implement Agents SDK transport, Foundry integration, protected evidence, and persistent state.
4. Generate and validate the Power BI model/report and infrastructure.
5. Run azure-validate before azure-deploy, after remote execution prerequisites are confirmed.
6. Verify real Microsoft 365 Copilot and Power BI behavior before declaring deployment complete.

## Pending inputs

- Azure subscription and approved resource group/region.
- Foundry endpoint/model deployment and supported authentication.
- Microsoft 365 tenant, bot identity, app-publication permissions, and test users.
- Existing Power BI/Fabric workspace and publication/refresh permissions.
- Cost ceiling, data retention, operational contacts, and approved network policy.

## Preparation evidence

- Application TypeScript typecheck/build and deterministic domain tests pass.
- Official Agents Playground client completes real loopback channel turns.
- Japanese offline regression cases pass; no live Foundry quality claim is made.
- Three-page PBIR validates with the official report-author CLI without diagnostics.
- AVM Container Apps Bicep compiles without provisioning.
- Docker Desktop was started. Native and linux/amd64 images build; the final amd64 image runs as UID 1000 and passes six isolated SDK/health/boundary checks.
- Agents Toolkit has no authenticated M365 account.

## Infrastructure decision

Reuse approved existing Container Apps Environment, ACR, user-assigned managed identity, Storage, Foundry model and Azure Bot registration. The generated subscription-scope Bicep creates only a dedicated resource group and Container App using `avm/res/app/container-app:0.23.0`. It does not create the remaining services or grant their permissions.

AVM pattern guidance was consulted; broader AI-chat patterns add services outside this limited architecture. The focused official AVM resource module is used instead. Module source: https://github.com/Azure/bicep-registry-modules/tree/main/avm/res/app/container-app

## Release blockers

- Exact approved cloud context, real model endpoint/deployment and cost ceiling are still missing.
- Container image build/run is verified locally. Managed Identity/RBAC, real M365 identity and publication remain unverified.
- Power BI model execution, Service rendering, refresh and non-admin RLS are unverified.
- Browser evidence SSO supports configured Container Apps authentication/token store and revalidates the delegated token; Entra registration, consent, platform configuration and live sign-in are unverified.
- Real Foundry regression passes all 55 cases (47 model calls and deterministic rejections). An independent acceptance set, retention lifecycle, operational notifications and user acceptance remain pending.
- M365 app-catalog access returns HTTP 403 because the current token lacks a required catalog scope. Permissions were not escalated.
- Selected Power BI workspace capacity is Suspended. An attempted model create failed with ModelOperationFailedDueToInvalidCapacityException; subsequent inspection found no created model/report. Capacity was not resumed.

This status permits read-only/local validation, not provisioning. Do not call azure-deploy until these execution gates are resolved and validation authorizes deployment.

## All validation checks pass

| Validation step | Status |
| --- | --- |
| AZD installation | Available |
| azure.yaml schema | Passed through Azure MCP stable-schema validation |
| Environment setup | Blocked: no approved azd environment or target resource IDs |
| Authentication | Azure CLI has a user context; M365 Toolkit is not logged in |
| Subscription/location | Blocked: exact execution target and region require confirmation |
| Aspire checks | Not applicable |
| Provision preview | Not run: execution context, inputs and cost authorization are missing |
| Build verification | TypeScript build and tests passed |
| Docker context | Dockerfile and lockfile are present; final linux/amd64 build and isolated runtime checks pass |
| Package validation | M365 ZIP structure verified with synthetic test-only config; real M365 publication is blocked by catalog permissions |
| Azure Policy validation | Not run: target subscription is not approved |
| Static role verification | Issues pending: required pre-existing identity roles are not represented as new assignments or verified against a target |

## 7. Validation Proof

- `npm run typecheck`: passed.
- `npm test`: 19 passed.
- `npm run evaluate`: 55 offline regression cases passed.
- Live Foundry regression: 55 cases passed, including 47 real model requests; this set was used for debugging, not independent acceptance.
- `npm run test:channel`: passed against the final loopback server.
- `npm run powerbi:validate`: succeeded, zero errors and warnings.
- `npm run build`: passed.
- `az bicep build --file infra/main.bicep --stdout`: compiled official AVM resource module.
- Azure MCP `validate_azure_yaml`: valid against stable schema.
- `npm audit --omit=dev --audit-level=moderate`: zero reported vulnerabilities.
- Final Docker image: linux/amd64, non-root `node` user, ID `sha256:b0e1a9bafbf00795a1979dde3f24c7b5b4d579c1cc2a62658b95ba32486c6ac7`.
- Six final container SDK/health/scope/safety checks: passed; helper containers stopped.
- Live Azure deployment, provision preview, M365 publication and Power BI rendering: not completed.
- Power BI model publication was attempted and failed due to suspended capacity; no model/report was left behind. Durable receipt and operation logs are under ignored `artifacts/`.

Validation is not complete; this plan is **not Validated** and azure-deploy must not be invoked yet.

## Source of truth

The full implementation plan is the current session's `plan.md`. This file records deployment-specific decisions and execution evidence.
