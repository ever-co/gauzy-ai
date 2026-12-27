# Protected analysis jobs

This optional API accepts a short-lived, signed Gauzy delegation for one employee's review. It does not accept a normal tenant API key. It performs no automatic application, hiring, employment, payroll or desktop action. Existing chat and scheduler tasks keep their own authorization. While it is enabled, and also when `GAUZY_ANALYSIS_ENABLED` holds anything other than `true`, `false` or a blank, the older proposal, screening, scoring and rescoring calls answer `403`. Manual drafts and criteria-only matching keep working. The older image routes are retired in every mode.

## Deployment

Start with `GAUZY_ANALYSIS_ENABLED` unset or blank. Apply the registered database migration with the regular release procedure. Provision separate Ed25519 keys on each service. Keep the private keys in separate secret stores, use exact HTTPS origins without a trailing slash and synchronize the system clocks. Exclude these paths and their headers and bodies from proxy and tracing capture.

| Setting | Required value |
| --- | --- |
| `GAUZY_ANALYSIS_PEER_ORIGIN` | Approved Gauzy API origin. The callback paths start with `/api/integration/ai/analysis/`. |
| `GAUZY_ANALYSIS_SIGNING_KEY` | This service's Ed25519 PKCS#8 private key in unpadded base64url DER. |
| `GAUZY_ANALYSIS_PEER_KEY` | Gauzy's Ed25519 SPKI public key in unpadded base64url DER. |
| `GAUZY_ANALYSIS_RULES` | JSON array containing one rule per granted identity. Mirror approved revisions on both sides. |
| `GAUZY_ANALYSIS_TARGETS` | JSON array containing one configured deployment per approved tenant and organization. Use a separate deployment and model credential of at least 32 characters for each organization. |
| `GAUZY_ANALYSIS_DISPATCH` | Explicitly choose `inline` or `trigger`. There is no fallback. |
| `GAUZY_ANALYSIS_ENABLED` | Set to `true` only after configuring both services and the approved deployment. |

An example rule is below. Replace every ID and the expired Unix timestamp. Increase the revision on each policy change. Image access requires the `image` purpose, `"images":true`, and `"vision":true` on the selected deployment. The corresponding capability plugin must be enabled.

```json
[{"tenant":"tenant-id","org":"organization-id","actor":"user-id","employee":"employee-id","revision":1,"expires":1700000000,"purposes":["proposal","screening","score"]}]
```

A target contains only the name of the credential variable. The deployment must support non-streaming OpenAI-compatible chat completions for `Qwen/Qwen4-35B-A3B`. The client sends the selected `X-Ever-Deployment`, a dedicated bearer credential and the job ID as its idempotency key. There is one attempt, a 30-second transport timeout per request and a 1,024-token generation limit. Confirm data processing and retention controls with the operator before any use.

```json
[{"tenant":"tenant-id","org":"organization-id","origin":"https://model.example","deployment":"deployment-id","tokenEnv":"GAUZY_ANALYSIS_MODEL_ORG"}]
```

For Trigger.dev dispatch, enable the existing plugin and configure its SDK on the API. Supply a dedicated random `GAUZY_ANALYSIS_WORKER_KEY` (32 characters minimum) on the API and worker. Set `GAUZY_AI_API_URL` to this API's exact HTTPS origin on the worker. Deploy the `protected-analysis` task using the usual operator process. Do not copy model or signing keys to the worker. Each task carries just `{job}` and calls `POST /api/protected-analysis/run` with `X-Scheduler: trigger-dev` and `X-Analysis-Worker`. Inline deployments need no worker credentials.

## Execution and withdrawal

Gauzy submits `{grant}` to `POST /api/protected-analysis/jobs`. The compact EdDSA JWS type is `gauzy-analysis-grant`. Each grant binds service, audience, tenant, organization, actor, employee, job, resource, exact field names, input digest, policy revision, purpose, prompt revision, schema and a lifetime of at most 120 seconds. Signed callback proofs use type `gauzy-analysis-proof`. Each proof binds the grant hash, job, action, callback body hash and issuance time. Hashes use SHA-256 over UTF-8 compact JSON, in the agreed field order. The worker cannot provide a model, callback URL or prompt text.

The database stores only a job ID, binding fingerprint, expiry, state and an encrypted pending grant. An atomic state transition clears the ciphertext before the first read. A duplicate request for the same grant returns its current state. A conflicting submission is refused. Expired receipts are swept on the next authorized admission. Crashed workers are never replayed automatically. For a deployment with no incoming traffic, remove expired receipts under the normal database retention procedure. Loss of the signing key or a changed deployment binding prevents a queued job from executing.

The API requests only the approved fields from Gauzy and submits the validated response to the issuing service for a fresh permission check. Prompts are pinned in the catalog and this path sends no samples to prompt telemetry. Results contain a draft, a screening answer, a skill comparison with a reason, or a description of a separately approved image. The review inbox belongs to Gauzy. No answer is persisted or returned here.

To withdraw access, disable the feature or remove the approved rule on both services and restart them. Revoke the model credential on suspected exposure. Consumption already in progress cannot be undone. No external deployment or model trial is needed for the signed-job tests.

```sh
yarn test --runInBand packages/trigger/src/analysis-jobs.spec.ts packages/trigger/src/protected-worker.spec.ts
```
