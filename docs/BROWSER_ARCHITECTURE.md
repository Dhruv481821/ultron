# Browser Architecture (Phase 5)

> **Status: PROPOSED — NOT ACCEPTED (ADR-029).** This is a design record. No browser capability exists in the codebase, and nothing here authorises implementing, registering, enabling or using `browser.open`. Every milestone in section 16 needs its own owner go-ahead, and production enablement needs the gate in section 13. If this document conflicts with the security documents or an accepted ADR, the higher-authority document wins (see the README authority order).

## 1. What this is, and what it is not

Phase 5 delivers **isolated, read-only web research**: the owner approves one exact URL, ULTRON fetches that page under strict network rules, and a sandboxed renderer turns the page into a small, bounded block of untrusted data.

It is an **isolated offline web renderer** fed by a controlled fetcher. It is **not a fully networked browser**:

- Chromium never touches the network. The container runs with `--network none`.
- There are no sessions, cookies, logins, profiles that persist, clicks, typing, forms, downloads, uploads, evaluation or JavaScript.
- External stylesheets, images, fonts, scripts and every other subresource are unavailable to the renderer, so pages render without them.
- Following a link means a new `browser.open` call with a new exact owner approval.
- The result goes only to the owner, through the approval response. In Phase 5 it is never passed to the orchestrator, the prompt builder or any LLM provider (D8, D13). See the clarification in section 3.

Consequence for the roadmap: Phase 5a (the fetcher and sanitiser) is a precursor and is **not** Phase 5 completion. Phase 5 is complete only when Phase 5b (the contained renderer) passes the containment gate and the owner enables the capability.

### Relationship to the Playwright proposal in Technical Architecture

`TECHNICAL_ARCHITECTURE.md` currently lists "Playwright in isolated profile" as the browser choice, marked future and API-first-fallback-only. That row is **unchanged** and remains the current provisional choice. ADR-029 proposes a different realisation of Phase 5, and the two differ in four ways:

- **Isolation boundary:** a dedicated container (Docker Desktop + WSL2), not a browser profile. The profile is still ephemeral, but it is not the boundary.
- **Network:** Chromium has none (`--network none`); the fetcher is outside the sandbox and in the API process. A Playwright-style networked browser is not what ADR-029 proposes.
- **Platform:** Docker Desktop and WSL2 become a dependency. Neither appears in any accepted document today.
- **Driver:** whether Playwright or a smaller DevTools client drives Chromium inside the container is open (OD-3). Either would live in the container image, not in the API process.

ADR-029 does **not** supersede or amend the Technical Architecture row unless and until the owner accepts it. Because Technical Architecture outranks ADRs in the authority order, acceptance must come with an explicit, owner-approved amendment of that row. Until then nothing here authorises any browser implementation, dependency, container or tool registration.

## 2. Implementation status

| Capability                                                                                                                                      | Status                                                                                              |
| ----------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `browser.open` tool definition and implementation                                                                                               | Not implemented                                                                                     |
| Trusted per-tool argument validator in `ToolRunner` (D3)                                                                                        | Not implemented (M1)                                                                                |
| URL / SSRF policy module                                                                                                                        | Not implemented (M2)                                                                                |
| Audit payload v4 (safe origin), the mandatory `browser_supervisor` actor and audit-failure handling for browser events                          | Not implemented (M3, M6)                                                                            |
| Pending-record URL redaction (M1b), separately scoped                                                                                           | Not implemented; not authorised                                                                     |
| Evidence-only feasibility spike (M0)                                                                                                            | Not started; runs only after Phase 5a approval and the owner's go-ahead                             |
| Orchestrator response minimisation (M1c), separately scoped                                                                                     | Not implemented; not authorised                                                                     |
| Admission, quota and slot persistence                                                                                                           | Not implemented (M6, M8)                                                                            |
| Pinned-IP fetcher                                                                                                                               | Not implemented (M4)                                                                                |
| HTML parser dependency (`parse5` proposed)                                                                                                      | Not added; evaluation only (M5)                                                                     |
| Sandbox supervisor and persistent `POISONED` state                                                                                              | Not implemented (M6)                                                                                |
| Container image, Chromium configuration, any Docker usage                                                                                       | Not implemented; no Dockerfile exists; Docker Desktop and WSL2 are not yet in any accepted document |
| Production enablement gate                                                                                                                      | Not implemented (M8 closed gate, M10 owner enablement)                                              |
| Existing controls this design reuses (registry, static policy, approvals, capability tokens, runner, emergency stop, cancellation, audit chain) | Implemented; unchanged by this design                                                               |
| Delivery of browser results to a model, and model-proposed actions after reading web content                                                    | Not part of Phase 5; deferred to a future ADR-030 (not drafted)                                     |

## 3. Locked owner decisions and open decisions

### Locked (owner-approved; they bind this design while ADR-029 is proposed)

| #   | Decision                                                                                                                                                                                                                                                                 |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| D1  | 5a is a precursor, not Phase 5 completion. 5b is mandatory for completing Phase 5.                                                                                                                                                                                       |
| D2  | Docker Desktop + WSL2. The renderer runs inside a dedicated isolated container.                                                                                                                                                                                          |
| D3  | Trusted, deterministic per-tool argument validator before approval registration. The URL is validated and canonicalised before the owner is asked. Approval and execution use the exact same canonical arguments and fingerprint.                                        |
| D4  | JavaScript is disabled in the initial implementation. Enabling it needs a separate ADR.                                                                                                                                                                                  |
| D5  | Cross-origin redirects are blocked. A new origin needs a separate `browser.open` and exact approval.                                                                                                                                                                     |
| D6  | Only canonical `http://` on port 80 and `https://` on port 443. HTTP on 443 and HTTPS on 80 are denied.                                                                                                                                                                  |
| D7  | At most 5 concurrent browser sessions and 100 `browser.open` invocations per hour, enforced deterministically; the model cannot change them.                                                                                                                             |
| D8  | Output is strictly untrusted data and carries `untrusted: true`. The browser-result-to-LLM feedback loop is not part of Phase 5.                                                                                                                                         |
| D9  | Strongly secret-bearing URL parameters (`password`, `access_token`, `refresh_token`, `api_key`, `client_secret`, `session_token`, ...) are denied. Ambiguous names (`code`, `key`, ...) warn and stay RED. Secret values never appear in errors, logs, audit or results. |
| D10 | Raw body over 2 MiB fails closed with no partial content. Extracted text is capped at 64 KiB and links at 50, truncated only with explicit flags. The final result is capped at 128 KiB.                                                                                 |
| D11 | Audit gains a safe origin field (`scheme://host:port` only). Never paths, queries, fragments, credentials, cookies or page content. A `browser_supervisor` actor may be added. Existing audit versions keep verifying.                                                   |
| D12 | A mature dedicated HTML parser, never regex or a handwritten parser. `parse5` is the proposed candidate and is not installed by this design.                                                                                                                             |
| D13 | Browser output is not fed back into an LLM in Phase 5. A feedback loop needs its own ADR.                                                                                                                                                                                |
| A   | **Option A:** fetch outside the sandbox, render offline inside a `--network none` container.                                                                                                                                                                             |

### Proposed clarifications — pending owner approval (D1-D13 are unchanged)

The two clarifications below are proposed documentation wording. They are not approved decisions until the owner explicitly approves them.

**OD-13: where browser results may go.** Two different things are both out of Phase 5:

- **Result delivery to a model:** giving the bounded result of a `browser.open` call to an LLM as data, for example so it can summarise the page.
- **Autonomous follow-up:** a model proposing further tool calls after it has seen web content.

Today the code does neither. The orchestrator makes one model call and never calls it again after a tool runs. A RED tool such as `browser.open` is executed later by the approval service, and its result is returned to the approving client, so the model that proposed the call never sees it. Phase 5 would keep that true: the result goes only to the owner, and nothing passes it to the orchestrator, the prompt builder or the LLM provider adapter. An acceptance test for this is required during implementation (section 15). It does not exist yet and has not been run. D8 and D13 are unchanged.

Both items are deferred to a future ADR-030 (not drafted, not decided here). As a sketch for the owner's later decision, that ADR is expected to start with the narrower one:

- delivery only to an owner-initiated, answer-only turn in which every tool proposal is rejected, so a page cannot steer an action;
- the content in an escaped, delimited, bounded DATA section (the ADR-027 pattern);
- delivery refused while a remote LLM provider is enabled unless the owner consents per request;
- an audit event holding the invocation id, origin, an envelope hash and whether the provider was local or remote, never content;
- the envelope held in memory only, for a short single use;
- reply labelled as based on untrusted web content, not written to memory and not carried into later prompts;
- a lift of the ADR-010 bar on the orchestrator.

Autonomous follow-up would stay deferred. The owner pasting page text into a chat request is outside this design and is listed as a residual risk.

**OD-14: validator execution bounds.** A same-thread timeout cannot interrupt a synchronous validator, so validators are structurally bounded instead (section 7.2). This refines D3 and does not change it.

### Status labels used in this document

- **Recorded owner direction:** decided by the owner. It binds this design while ADR-029 is proposed. It is not an acceptance of ADR-029.
- **Recommended:** an editorial clarification or a literal reading of a locked decision. It is included unless the owner objects.
- **Proposed — pending owner approval:** not a decision. Nothing in this category is to be treated as accepted.
- **Unresolved:** no decision is possible yet, or it depends on later evidence or a milestone.
- **Implementation status:** nothing described here is implemented. No milestone is complete, and neither Phase 5a nor Phase 5b is complete.

### Recorded owner directions (D1-D13 are unchanged)

1. **URL exposure.** A browser URL, and any part of its hostname, appears only on the permitted surfaces listed in section 11. The owner-facing approval path (the approval views, the approve request and the approval response) is permitted. No ordinary orchestrator outcome (a proposal, `approval_required`, `proposal_invalid`, `tool_blocked`, an executed or error outcome, or any `details` text) carries the URL or the arguments: the response carries an empty object `{}` in place of the arguments plus an additive indicator field, and the owner reads the canonical URL from the approval view (section 7.4). The indicator field's provisional name is `argumentsRedacted`; its final name and type are unresolved (OD-21). Logs, errors, metrics, traces and container metadata never carry a URL or secret. This direction states what must hold. The mechanism that selects tools for it is not part of the direction (see the pending list).
2. **Retention of pending rows, R(7).** Owner-rejected rows (status `rejected`) and expired rows are redacted immediately. A validator-denied call never creates a pending row, so there is nothing to redact. A never-executed `failed` row (the `abandonStmt` path) is redacted immediately, provided the implementation confirms that execution has not started; if that cannot be established, the 7-day rule applies until the lifecycle is verified. Other terminal rows are redacted 7 days after completion. `interrupted` rows stay unredacted until resume and re-execution behaviour is verified. `pending` and `executing` rows are never redacted. The row, status, timestamps and fingerprint are preserved. Section 11 has the details.
3. **Origin withholding.** The audit gains an explicit `originWithheld` field (Option 2), with the per-event rules R1 to R4 and the verifier invariants in section 11. Rule R1 withholds the origin when the host predicate `hostOpaque` holds. The recorded direction covers the field, the rules and the invariants. The owner has also approved the `hostOpaque` heuristic defined in section 6 (OP-12); fixtures validate its thresholds (OD-5, M2) and do not reopen them.
4. **M1b and M1c.** Pending-store URL redaction (M1b) and orchestrator response minimisation (M1c) are separately scoped milestones. Neither is authorised for implementation.

### Recorded operational directions (owner instruction of 14 October 2026)

These directions are recorded from the owner's reconciliation instruction of 14 October 2026 and the owner's Phase 5a consolidated change plan, matched by their full descriptions and not by OD or A numbers. Each is a **recorded owner direction**: it binds this design while ADR-029 is proposed, it is not an acceptance of ADR-029, and none of it is implemented. They were reconciled against the uploaded document snapshots, which are identical to the applied V4 text, and **not** against the current repository HEAD. The right-hand column lists what stays open and why.

| #     | Recorded direction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Still open, and where                                                                                                                                                                                                                                                                                                                                               |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OP-1  | **Network and redirects.** Only globally routable public IP destinations, classified against the IANA special-purpose address registries; IPv4-mapped, NAT64 and every other ambiguous or transition address form is denied outright, never reclassified from its embedded IPv4 address. The connection is pinned to a validated address, with no unchecked second resolution. A redirect target is processed in this order: the raw `Location` is scanned for secrets first, its fragment is stripped, the result is resolved and canonicalised, the canonicalised target is scanned for secrets again, and every other redirect control (public-address check, pinning, origin, redirect limit and the absolute deadline) completes before any connection. A scanner error fails closed. A malformed or ambiguous `Location` is rejected. An original input URL keeps the existing rule and a fragment is rejected. Page JavaScript stays disabled (D4). | The registry snapshot and the denied-range fixture lists (M2), and the secret lists (OD-5, M2). The exact raw-`Location` header limits are not approved and stay open (section 6, step 1).                                                                                                                                                                          |
| OP-2  | **Deadline.** One absolute 30 s end-to-end deadline for the whole call: 18 s for DNS, fetching and redirects, 8 s for rendering and extraction, 4 s reserved for teardown. The tool's `timeoutMs` is 30,000 ms. A timing tripwire is post-hoc detection and is never described as an interrupt of synchronous code. The teardown reserve does not extend the deadline. If teardown is unconfirmed, the slot is retained and `POISONED` is persisted (OP-5).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Nothing about the total (OD-1 is decided). Whether the split holds in practice is checked at M8; a change to any figure needs the owner.                                                                                                                                                                                                                            |
| OP-3  | **`POISONED`.** The state is persistent across restarts. While it is set, every `browser.open` admission is refused. Recovery requires a trusted operator, confirmed container stop or isolation, and a durable recovery audit event. If safety remains uncertain, the state remains `POISONED` and new admissions are refused. Nothing clears it automatically. The model, page content and automatic retries cannot clear it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Where the state is stored, the recovery route and the checks that confirm safety (OD-6, M6). Who counts as a trusted operator beyond the authenticated owner is unverified (OD-23).                                                                                                                                                                                 |
| OP-4  | **No automatic retry.** A renderer or browser failure is never retried automatically, the container is never reused, and an `interrupted` execution is never retried automatically.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | When a clean crash escalates to `POISONED` (OD-7, M6). The behaviour of `interrupted` pending rows at the current HEAD (OD-18).                                                                                                                                                                                                                                     |
| OP-5  | **Admission.** Accounting is durable and atomic: at most 5 active sessions and 100 admitted invocations per rolling 60 minutes. Admitted calls count whatever their outcome; refused admissions do not count. A slot is retained until teardown is confirmed. Unconfirmed teardown requires persistent `POISONED` and refusal of new admissions.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | The transaction mechanism and any shared helper (OD-15, M6), the counter storage (OD-8, M6) and the coordination with approval consumption (OD-25). Pending: the global-scope reading and the fail-closed clock rule (section 12.1).                                                                                                                                |
| OP-6  | **Enablement.** Two independent gates, both required: explicit trusted deployment enablement, and a separate authorised security acceptance. The four conditions in section 13 stay.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | The mechanism, and how the two gates map onto conditions 2 and 4 in section 13 (OD-9; proposal in section 13). Pending: the proposed fifth item (section 13).                                                                                                                                                                                                       |
| OP-7  | **Sandbox.** Chromium's own sandbox is required. `--no-sandbox` is prohibited, including as a fallback. If Chromium cannot run with the required sandbox, the browser capability remains disabled.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Feasibility under Docker Desktop and WSL2 with a reviewed seccomp profile (OD-4; M0 spike, re-confirmed in M7, M9 evidence). No evidence exists yet.                                                                                                                                                                                                                |
| OP-8  | **Upgrade.** The same-host `http:80` to `https:443` upgrade is denied by default (`redirect_origin_changed`). `https` to `http` is never allowed. Any change needs a separate explicit owner decision.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Nothing (OD-2 is decided at this default). The rule sketched in section 6 is not adopted.                                                                                                                                                                                                                                                                           |
| OP-9  | **Secret scanning.** Deny-level secret-bearing URLs are refused, warn-level ones stay RED with a warning, and a scanner error is a denial (fail closed). Secret values never appear in errors, logs, audit or results (D9).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | The exact secret-name and secret-value lists and their fixtures need owner review (OD-5, M2).                                                                                                                                                                                                                                                                       |
| OP-10 | **Approval.** Viewing, approving and executing remain distinct operations, and viewing an approval never executes it. An approval binds to the exact canonical request. An expired, consumed, altered or invalid approval is rejected, and execution re-validates the canonical request and every applicable control. Approval consumption is coordinated atomically with the execution-attempt admission and claim transaction, including when quota or capacity then refuses the attempt. In that case the approval is still consumed, and a new attempt needs a fresh approval.                                                                                                                                                                                                                                                                                                                                                                         | The mechanism and placement are unspecified (OD-25, section 12.1). In the Phase 4 archive the claim is made in `ApprovalService` and includes no admission step, so this requires a design change to the claim path. It is not covered by M1, M1b or M1c and is not authorised. Sections 7.1 to 7.3 describe the archive behaviour, unverified at the current HEAD. |
| OP-11 | **Audit.** The `browser_supervisor` actor is mandatory for supervisor lifecycle events. Browser audit writes must be durable, and a failed or uncertain write fails closed. Exhausted audit storage blocks every operation that needs an audit write. Records tied to active, uncertain or unresolved executions are preserved. Retention periods need explicit owner approval, and none is set. Browser workers and untrusted model or page content cannot modify or delete audit records.                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Audit durability, integrity, recovery, authorisation roles and role separation at the current HEAD (OD-23). What happens to a running container whose outcome cannot be audited (M6). Retention, export and backups (A35 to A42, OD-24).                                                                                                                            |
| OP-12 | **Origin withholding and warnings.** The `originWithheld` field, rules R1 to R4 and the verifier invariants (section 11). A closed `detailCode` set, with unknown codes rejected. `redirect_blocked` is retired. The `hostOpaque` heuristic (section 6) is the R1 predicate: a label of at least 24 ASCII characters with at least 12 distinct ASCII alphanumeric characters, at least one ASCII letter and at least one ASCII digit. It is a heuristic warning, not a security guarantee, and never a substitute for a hard control. Approval views gain an additive `warnings` field of fixed warning codes, computed at read time. Warnings are informational and cannot override approval or security validation.                                                                                                                                                                                                                                      | The exact membership of the closed set and the final redirect codes, finalised only after the audit producers and verifiers at HEAD are reviewed (M3). Fixtures validate the `hostOpaque` thresholds (OD-5); they do not reopen them. The exact contract type of the `warnings` field (OD-12).                                                                      |
| OP-13 | **Cleanup and expiry.** Startup cleanup (orphan sweep, redaction and expiry pass) plus lazy expiry of stale records inside existing operations. No periodic timer by default, so "7 days" in the retention rule is a minimum.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Whether a timer is ever added is a separate owner decision. `secure_delete` (OD-17).                                                                                                                                                                                                                                                                                |
| OP-14 | **Outcome minimisation.** A non-executed `browser.open` outcome carries no URL value: the arguments are an empty object plus an explicit redaction indicator. Sensitive-argument metadata is assigned only by trusted code, never by the model or page content.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | The final name and type of the indicator (OD-21). Where the shared property is introduced (OD-16). M1b and M1c stay separately scoped and not authorised.                                                                                                                                                                                                           |

### Recommended editorial clarifications (included unless the owner objects)

- The audit origin always shows its port (`https://example.com:443`), which is the literal D11 form (section 11).
- Policy is split into Stage A (static, pre-approval) and Stage B (network, execution time) (section 6).
- A table separates heuristic detectors from enforced controls (section 6).
- A call makes at most six GET requests; DNS is resolved once per call; `redirectCount` replaces `redirectOrigins`; an `https` to `http` redirect is never allowed (sections 5, 6 and 8).
- Validator denials carry no audit origin (section 11).

### Proposed — pending owner approval

- OD-13 and OD-14 (the clarifications above) and the matching wording elsewhere.
- The exact membership of the closed v4 detail-code set and the final redirect codes. The retirement of `redirect_blocked` and the `hostOpaque` predicate are recorded (OP-12).
- A fifth production-gate item: written acceptance of residual risks 1 and 4 (section 13).
- The remainder of the D7 reading: the global scope and the fail-closed clock rule (sections 5 and 12.1). The rolling 60-minute window and the counting rules are recorded (OP-5).
- The exact raw `Location` header limits (section 6, step 1). Fragment stripping of redirect targets, after the raw secret scan, is recorded (OP-1); input URLs still reject fragments.
- The selection mechanism for sensitive arguments. Recommendation A3 (a single trusted per-tool property, set only by trusted code and never by the model) is the working design. That only trusted code assigns sensitive-argument metadata is recorded (OP-14), but the single-property mechanism is not part of the recorded URL-exposure direction. Introducing it in M1 changes M1's scope and is pending owner approval (OD-16).
- Authorising M1b and M1c, each separately, before any code is written.
- The OD-5 secret lists, and ADR-029 acceptance together with an amendment of the Technical Architecture Playwright row (not now).
- Possible extensions to the `hostOpaque` heuristic, such as skipping labels that begin `xn--` or also testing the concatenation of all labels except the last two. They are proposals only and are not part of the approved heuristic (OP-12).
- The assistant-proposed operational defaults A35 to A42 (listed after the open-decision register; OD-24), and the mechanism and placement of the atomic coordination of approval consumption with admission (OD-25).

### Open decisions (the register; a row marked Decided or recorded points to the operational direction that settled it)

| #     | Open decision                                                                                                                                                                                                                                                                                                                                                                            | Recommendation in this design                                                                                                                                                                      |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OD-1  | Decided (OP-2): absolute 30 s deadline, split 18 s fetching, DNS and redirects, 8 s rendering and extraction, 4 s teardown (M8)                                                                                                                                                                                                                                                          | Recorded owner direction. Whether the split holds is checked at M8; a change to a figure needs the owner                                                                                           |
| OD-2  | Decided (OP-8): the same-host `http:80` to `https:443` upgrade is denied by default (M2)                                                                                                                                                                                                                                                                                                 | Recorded owner direction. A change needs a separate explicit owner decision                                                                                                                        |
| OD-3  | In-container extraction mechanism, driver (Playwright or a raw DevTools client) and whether Chromium adds enough value over `parse5` alone under Option A (M0 spike; confirmed in M7)                                                                                                                                                                                                    | Decide on spike evidence; do not enable JavaScript to make it work                                                                                                                                 |
| OD-4  | Feasibility of Chromium's own sandbox under Docker Desktop (needs a reviewed seccomp profile). The sandbox is required and `--no-sandbox` is prohibited, including as a fallback (OP-7) (M0 spike; confirmed in M7)                                                                                                                                                                      | Sandbox stays on; if it cannot run, the browser capability stays disabled and D2 and Option A are revisited                                                                                        |
| OD-5  | Final secret-name and secret-value lists (M2). Fail-closed scanning is recorded (OP-9)                                                                                                                                                                                                                                                                                                   | Owner reviews lists as test fixtures                                                                                                                                                               |
| OD-6  | Where the persistent `POISONED` state lives, the recovery route and the checks that confirm safety (M6). Persistence, trusted-operator recovery with a durable audit event and no automatic clearing are recorded (OP-3)                                                                                                                                                                 | Table in the existing pending database; authenticated operator route                                                                                                                               |
| OD-7  | Renderer crash policy: when a clean crash (container confirmed gone) escalates to `POISONED` (M6). No automatic retry is recorded (OP-4)                                                                                                                                                                                                                                                 | One crash is a failure; a threshold escalates; owner picks it                                                                                                                                      |
| OD-8  | Storage of the 5-session and 100-per-60-minutes counters (M6/M8). Durable, restart-safe accounting is recorded (OP-5); the storage choice is open                                                                                                                                                                                                                                        | Persisted or audit-derived; fail closed when unreadable                                                                                                                                            |
| OD-9  | Enablement gate mechanism (M8/M10). Two independent gates are recorded (OP-6); the mechanism is open                                                                                                                                                                                                                                                                                     | Two independent owner-set keys plus startup self-checks (section 13)                                                                                                                               |
| OD-10 | Per-container resource values, base image and update policy (M0 evidence; decided in M7)                                                                                                                                                                                                                                                                                                 | Values in section 9.1 are proposals                                                                                                                                                                |
| OD-11 | Where the sanitiser lives (shared package vs two copies) and the exact `parse5` version (M0 evidence; decided in M5)                                                                                                                                                                                                                                                                     | One shared module, version pinned by the owner                                                                                                                                                     |
| OD-12 | Decided in part (OP-12): the additive approval-view `warnings` field of fixed codes, computed at read time and informational only, is approved. Open: its exact contract type (M1 or later)                                                                                                                                                                                              | Define it with the contracts change; warnings cannot override approval or validation                                                                                                               |
| OD-15 | Transaction mechanism for atomic admission, and whether the audit module may export a shared transaction helper (M6). The audit append mechanism is verified at HEAD `d461b4d` (B-02); the admission transaction is not designed                                                                                                                                                         | Decide with OD-25; exporting the helper is an owner decision                                                                                                                                       |
| OD-16 | Which milestone introduces the shared sensitive-arguments property. Recommended: M1, next to the validator hook (needs owner approval)                                                                                                                                                                                                                                                   | Optional trusted `ToolDefinition` field, never settable by the model                                                                                                                               |
| OD-17 | Whether `PRAGMA secure_delete` is required for redaction (M1b design)                                                                                                                                                                                                                                                                                                                    | State plainly that redaction is logical                                                                                                                                                            |
| OD-18 | Behaviour of `interrupted` pending rows. Verified at HEAD `d461b4d` for the existing statements (B-03): never reclaimed or re-executed. Single-process enforcement is not established (M1b prerequisite; recorded before M8)                                                                                                                                                             | Keep `interrupted` rows unredacted until the owner decides to lift R(7) for them                                                                                                                   |
| OD-19 | Decided (OP-13): redaction and expiry run at startup and lazily alongside existing operations; no periodic timer by default                                                                                                                                                                                                                                                              | Recorded owner direction. "7 days" is a minimum; adding a timer later is a separate owner decision                                                                                                 |
| OD-20 | Optional non-binding capacity status in the approval view                                                                                                                                                                                                                                                                                                                                | Unresolved; reserves nothing                                                                                                                                                                       |
| OD-21 | Final name and type of the additive redaction-indicator field in orchestrator responses (provisional name `argumentsRedacted`) (M1c). Unresolved                                                                                                                                                                                                                                         | Decided in M1c with the contracts change                                                                                                                                                           |
| OD-22 | Decided (OP-12): `hostOpaque` is a label of at least 24 ASCII characters with at least 12 distinct ASCII alphanumeric characters, at least one ASCII letter and one ASCII digit; a heuristic warning, not a guarantee (M2)                                                                                                                                                               | Recorded. Fixtures validate it (OD-5) and do not reopen it                                                                                                                                         |
| OD-23 | Audit durability, integrity, backup and recovery, the authorisation roles and audit access boundaries, and the actual production database configuration and persistence assumptions (location, journal and synchronous settings, survival across restarts and container replacement) (M3, M6). Partially verified at HEAD `d461b4d` (B-02, B-03); production persistence not established | Verify in the production configuration before relying on any audit, quota, slot or `POISONED` persistence claim. Role separation is applied "wherever feasible" (OP-11)                            |
| OD-24 | The operational defaults A35 to A42, which are assistant-proposed and listed below                                                                                                                                                                                                                                                                                                       | Pending owner decision for each; none is recorded as approved                                                                                                                                      |
| OD-25 | Where and how approval consumption is coordinated atomically with the execution-attempt admission and claim transaction (OP-10), and which components change (M6, M8). B-01, OPEN                                                                                                                                                                                                        | At HEAD `d461b4d` the claim is a standalone statement and `approve()` also executes, so this requires a design change to the claim path. It is not covered by M1, M1b or M1c and is not authorised |

### Evidence-dependent items (kept open; no evidence exists yet)

Nothing below is verified. Each item needs evidence from the current repository, a spike or the manual review before it can be relied on, and none is a permission to implement.

| Item                                                                       | Evidence needed and current blocker                                                                                                                                                                                                                                                                                | Milestone          |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------ |
| Chromium sandbox feasibility under Docker Desktop and WSL2                 | A spike with a reviewed seccomp profile and `--cap-drop ALL`; no image or Dockerfile exists. If it cannot run, the capability stays disabled and D2 and Option A are revisited                                                                                                                                     | M0, then M7 and M9 |
| Exact pinned image, resource limits and image update process               | The image is not built; the values in section 9.1 are proposals (OD-10)                                                                                                                                                                                                                                            | M0, then M7        |
| Parser and sanitiser: selection, versions, placement, compatibility        | `parse5` is proposed and not installed; no evaluation has been done (OD-11)                                                                                                                                                                                                                                        | M0, then M5        |
| Atomic transaction mechanism and shared audit helper                       | Verified at HEAD `d461b4d` for the audit append only: `BEGIN IMMEDIATE` with a savepoint fallback and `busy_timeout` 5000, in a non-exported helper (B-02). No admission transaction exists or is designed (B-01, OD-15, OD-25)                                                                                    | M6                 |
| Interrupted pending-row lifecycle                                          | Partially verified at HEAD `d461b4d` (B-03): no existing path reclaims or re-executes an `interrupted` row, and recovery runs before listening. Not established: single-process enforcement and production persistence (OD-18, OD-23)                                                                              | before M1b, M8     |
| Audit durability, integrity, backup, recovery and authorisation roles      | Partially verified at HEAD `d461b4d` (B-02): intent and grant failures stop execution and appends refuse an unverified head. Not established: outcome-audit failure handling, storage exhaustion, storage permissions, backups and roles (OD-23)                                                                   | M3, M6             |
| Production database configuration and persistence                          | Not established (B-02, B-03). A file at `ULTRON_DATABASE_PATH` (default `./data/ultron.sqlite`), `:memory:` accepted, no journal or synchronous pragma set, and no deployment configuration in the repository. Durability of quota, slot, `POISONED` and audit state is an assumption, not a verified fact (OD-23) | M3, M6             |
| Detail-code producers and verifiers                                        | Review the existing audit producers and verifiers at the current HEAD before the redirect codes are finalised (OP-12)                                                                                                                                                                                              | M3                 |
| Trusted validator and sensitive-arguments integration points               | Confirm against the current runner (section 7.1 is from the Phase 4 archive)                                                                                                                                                                                                                                       | M1                 |
| Secret-pattern fixtures                                                    | Fixtures are not written and the owner has not reviewed them (OD-5)                                                                                                                                                                                                                                                | M2                 |
| Any other dependency or runtime behaviour that needs repository inspection | For example, pinned-address connection behaviour of the Node HTTP client, and whether other components persist or log `ToolResult.data` (risk 11)                                                                                                                                                                  | M4 and later       |

### Source verification of blockers B-01 to B-03 (HEAD `d461b4d`)

**Scope of the evidence.** Read from the committed source at HEAD `d461b4daf53c80fc22c3462c581dced6d5bac582` (a `git archive` of that commit). Uncommitted working-tree changes outside `docs/` were not inspected. Nothing was run: no test, build or runtime check. Line numbers refer to that commit. "Verified" below means verified by reading the code, not by execution. No blocker is closed.

**B-01, approval and admission atomicity: OPEN.**

- _Verified:_ the claim is one statement, `UPDATE pending_invocations SET status = 'executing' ... WHERE invocation_id = ? AND status = 'pending' AND expires_at_ms > ?`, and it counts as claimed only when exactly one row changes (`tools/pending-store.ts` 211–214, 286–310). Of any number of repeated or concurrent attempts, at most one succeeds, and expiry is checked in the same statement. It runs as its own auto-committed statement, inside no wider transaction.
- _Verified:_ the client's `toolId` and `arguments` are only consistency checks against the stored row and its fingerprint. The stored arguments must re-hash to the stored fingerprint, and policy is re-evaluated from the trusted registry. The invocation that runs is built from the stored row (`tools/approval-service.ts` 117–157, 166–197, 221–225). A failed claim returns `invocation_expired` or `invocation_not_pending`, and nothing runs (207–214).
- _Verified:_ approving and executing are one operation today. `approve()` is documented as "Approve and execute, exactly once" (83). After the claim, the same call writes the `granted` approval event, grants the single-use permission and calls `runner.run` (246–257). On any runner error it revokes the grant and marks the row `failed`; a claim is never undone (258–270). The approval views `get` and `list` only read (they run the lazy expiry) and never execute (308–310; `app.ts` 513, 530).
- _Not established:_ no browser admission exists, so nothing couples approval consumption with admission. The OP-10 requirements (viewing, approving and executing as distinct operations, and approval consumption committed atomically with admission) are unimplemented and need the design change in OD-25, which is not authorised.
- _Closure criteria:_ an owner-approved design for the coordinated claim and admission transaction (OD-25) and an owner decision on separating approval from execution; implementation in which the claim and the admission record, or the recorded refusal, commit in one transaction; and tests showing at most one admission per approval under concurrency, a refused attempt leaving the approval consumed, and expired, consumed and altered approvals rejected.

**B-02, audit failure and production persistence: PARTIALLY VERIFIED.**

- _Verified, intent failure:_ if the intent append fails, the runner attempts a best-effort `blocked` event, does not call the implementation, and throws `audit_unavailable` (`tools/runner.ts` 472–505).
- _Verified, grant failure:_ if the `granted` approval event cannot be written, the grant is revoked, the row becomes `failed`, `execution_unavailable` is returned, and the tool does not run (`tools/approval-service.ts` 245–270).
- _Verified, append mechanics:_ every append runs under `BEGIN IMMEDIATE`, or a savepoint when the caller already holds a transaction, and rolls back on error (`tools/audit-sqlite.ts` 156–188), with `PRAGMA busy_timeout = 5000` (277). With an audit key, an append is refused when the chain head does not authenticate or does not match the last stored row (494–506). A key always exists: it is file-backed by default (`config.ts` 214–219), or generated in memory for an in-memory database (`app.ts` 122–137).
- _Verified, startup:_ a failed startup verification is logged and startup continues, and intent reconciliation is skipped (`app.ts` 336–361). Execution is still refused while the head fails verification, because every run needs an intent append.
- _Gap, outcome after a side effect:_ the success outcome is recorded inside the same `try` as the call (`tools/runner.ts` 611). If that write throws, the catch path records `failed` (687). If that write succeeds, the audit says the call failed although it succeeded. If it also throws, `run()` rejects, the intent stays unresolved until the next valid startup reconciles it as `interrupted`, the pending row becomes `failed` (`tools/approval-service.ts` 263), and the caller receives `execution_unavailable`. Neither path is classified as an unknown outcome. For `browser.open` this must become an unknown outcome and `POISONED` (OP-11). The design is decided at M6.
- _Gap, rejection order:_ `reject()` changes the row to `rejected` before writing the `rejected` approval event (`tools/approval-service.ts` 288–298). An audit failure there leaves a rejected row with no event. Nothing executes in that case.
- _Not established, storage exhaustion:_ there is no specific handling. A full disk would surface as a failed append on the paths above, but that is untested, and the behaviour of the other writers (tasks, memory, pending store) was not reviewed.
- _Not established, production persistence (OD-23):_ the database is the file at `ULTRON_DATABASE_PATH`, by default `./data/ultron.sqlite` resolved against the working directory, and `:memory:` is also accepted (`config.ts` 73, 196–199; `database.ts` 526–545; `.env.example`). No `journal_mode` or `synchronous` pragma is set anywhere in `apps/api/src`, so the SQLite build defaults apply, and those were not verified. The repository contains no Dockerfile, compose file or service definition. Persistence across a restart on a local disk is a design assumption, and persistence across container replacement is not established.
- _Closure criteria:_ the owner confirms that the production database is a file on durable storage (not `:memory:`) and records its journal and synchronous settings; an approved design for outcome-audit failure (unknown outcome, `POISONED`, row `interrupted` rather than `failed`); a storage-exhaustion test plan covering every writer; and a decision on the rejection ordering.

**B-03, interrupted execution recovery: PARTIALLY VERIFIED.**

- _Verified, how rows become interrupted:_ `recoverInterrupted()` changes every `executing` row to `interrupted` and sets `completed_at_ms` (`tools/pending-store.ts` 227–230, 328–330). It is called once, synchronously, inside `buildApp` (`app.ts` 306).
- _Verified, no reclaim:_ claim and reject require `pending` (211–218), abandon requires `pending` (219–222), and complete requires `executing` (223–226). No other module writes `pending_invocations`; `database.ts` only defines the schema and its status constraint (48–62). An `interrupted` row therefore cannot be claimed, approved, rejected, abandoned or completed by any existing path, and nothing retries it.
- _Verified, before listening:_ `buildApp` runs before `app.listen` (`server.ts` 5, 8). The `buildApp` call is outside the `try` (7–19), and the recovery call has no `try`/`catch`, so an exception in recovery aborts startup before the server listens. The process ends on an uncaught error, and the database handle is not explicitly closed on that path.
- _Gap, single process:_ the single-process assumption is stated only in comments (`tools/pending-store.ts` 88; `tools/audit.ts` 523). There is no lock, PID file or deployment configuration enforcing it. A second process started on the same database would mark the first process's `executing` rows `interrupted`. When the first process later finishes, `complete()` changes nothing and its result is not checked (`tools/approval-service.ts` 274), so the row stays `interrupted` although the tool ran.
- _Not established:_ production persistence (as in B-02, OD-23).
- _Closure criteria:_ single-process operation enforced (for example an exclusive lock at startup) or documented as a deployment constraint that the owner accepts; production persistence confirmed (OD-23); and the browser teardown state persisted as OP-3 and OP-5 require (M6). Lifting the R(7) rule that keeps `interrupted` rows unredacted remains an owner decision (OD-18).

### Operational defaults A35 to A42 (assistant-proposed; Proposed — pending owner approval)

These eight defaults are listed in section 3 of the owner's Phase 5a plan as proposals for owner review. They are **not recorded as approved**, and none is implemented. A38 partly restates recorded directions (the URL-exposure direction and OP-9); the rest is new. Retention periods in particular need explicit owner approval (OP-11).

| #   | Topic               | Proposed default                                                                                                   |
| --- | ------------------- | ------------------------------------------------------------------------------------------------------------------ |
| A35 | Audit export        | Authorised operators only; sensitive values redacted; export actions audited                                       |
| A36 | Backups             | Access-controlled backups and documented recoverability verification                                               |
| A37 | Monitoring          | Alert on audit-write failures, `POISONED` state, storage exhaustion and repeated admission refusals                |
| A38 | Sensitive logging   | Never log credentials or raw sensitive URLs; fail closed on required scanner errors                                |
| A39 | Recovery            | Trusted-operator recovery only, a confirmed safe state and a durable recovery audit event                          |
| A40 | Configuration       | Missing, invalid or uncertain security configuration disables the browser capability                               |
| A41 | Dependencies        | Pinned versions, a documented security review and a controlled update rollout                                      |
| A42 | Acceptance evidence | Demonstrate the critical controls and obtain owner approval plus independent security acceptance before enablement |

## 4. Architecture (Option A)

```
Owner approves one exact canonical URL (RED)
        |
ToolRunner:  schema -> emergency stop -> [trusted validator: canonicalise] -> policy -> approval
             -> capability token -> stop re-check -> intent audit
        |
browser.open implementation (a BrowserBackend is injected; production injects none until the gate)
   1. admission: gate open, not POISONED, <= 5 sessions, <= 100 per rolling 60 min
      (atomic with approval consumption, OP-10; where it sits in this flow is OD-25)
   2. FETCHER (API process, trusted code, hostile bytes): URL policy, DNS, public-IP check,
      pinned connection, bounded redirects, bounded body, content-type allowlist
   3. SUPERVISOR starts a container: --network none, no mounts, no credentials
   4. bytes go in over stdin (framed, size-capped); extracted data comes back over stdout
   5. SANDBOX (Chromium, offline, JavaScript off): render and extract
   6. API process re-validates the returned data as UNTRUSTED: schema, caps, control characters,
      link canonicalisation
   7. supervisor kills and removes the container and CONFIRMS it is gone (else POISONED)
   8. bounded UntrustedWebContentV1 -> runner result bound -> outcome audit
      -> approval response to the OWNER only (never the orchestrator, prompt builder or provider)
```

| Component                | Runs                  | Trusted with                                   | Never trusted with                                             |
| ------------------------ | --------------------- | ---------------------------------------------- | -------------------------------------------------------------- |
| URL policy and validator | API process           | Deciding what may be approved and fetched      | Anything from the network or the sandbox                       |
| Fetcher                  | API process           | Network access to validated public addresses   | Parsing HTML; any secret beyond what the process already holds |
| Supervisor               | API process           | Container lifecycle and kill                   | Sandbox output                                                 |
| Sandbox                  | Container, no network | Nothing                                        | Everything; it is assumed compromisable                        |
| Final envelope check     | API process           | Strict string-level validation of bounded JSON | -                                                              |

In the 5b production path the API process does **not** parse HTML. It speaks HTTP and TLS, handles frames, and validates bounded JSON. HTML parsing happens inside the container. In 5a (groundwork, never registered in production) the parser runs in the API process for tests, and that is why 5a is not a containment boundary.

## 5. Capability contract

- Tool: `browser.open`, input exactly `{ "url": string }`. Any other key is rejected by the validator (the existing schema subset allows undeclared properties, so the validator must enforce the exact key set).
- Class: RED. Exact owner approval for every call. No standing approvals, allowlists or auto-approval.
- **Allowed:** an initial HTTP(S) GET to an approved canonical URL plus at most five GETs that follow same-origin redirects (at most six GET requests per call), and extraction of title, visible text and link candidates as untrusted data.
- **Denied:** every other scheme, method, header, port or body; userinfo; fragments; forms; uploads; downloads; clicks; typing; evaluation; JavaScript; screenshots or vision to the model; extensions; authentication; OAuth; password managers; cookies or profiles that persist; subresource loading; WebSockets; any renderer network access.

| Bound                       | Value                                                 | Notes                                                                                                         |
| --------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| URL length                  | 2,048 characters                                      |                                                                                                               |
| Redirects                   | 5 redirects followed; at most 6 GET requests per call | Origin must not change (section 6)                                                                            |
| Overall deadline            | 30 s, absolute                                        | Recorded owner direction (OP-2): 18 s fetching, DNS and redirects; 8 s rendering and extraction; 4 s teardown |
| Idle read timeout           | 5 s                                                   |                                                                                                               |
| Raw response body           | 2 MiB                                                 | Over the cap: fail closed, no partial content                                                                 |
| Extracted text              | 64 KiB                                                | Truncation allowed only with a flag                                                                           |
| Links                       | 50                                                    | Truncation allowed only with a flag                                                                           |
| Serialised result           | 128 KiB                                               | Far below the runner's 4 MiB bound                                                                            |
| Validator input (arguments) | Small fixed limit set in M1 (proposed: 4 KiB)         | Runner size gate before the validator runs (section 7.2)                                                      |
| Concurrent sessions         | 5                                                     | D7; deterministic                                                                                             |
| Invocations per hour        | 100                                                   | D7; deterministic; counts admitted executions, not proposals (see Admission, below)                           |

The limits are constants in trusted code. They are never arguments, so neither the model nor the page can change them. The existing cap on simultaneously pending approvals still bounds proposals.

**Admission (recorded owner direction OP-5: durable atomic accounting, 5 active sessions, 100 admitted invocations per rolling 60 minutes, admitted calls counted and refusals not, slots held until confirmed teardown. Items marked Proposed are pending owner approval).**

- An _admitted execution_ is a `browser.open` call that passed admission and has a persisted admission record. The hourly limit counts admitted executions; the concurrency limit counts admission records that are not yet released. Validator denials and calls refused at admission count toward neither.
- Scope is global to the ULTRON instance (Proposed — pending owner approval). The window is a rolling 3,600 s computed from persisted timestamps. Admitted calls that fail, time out, are cancelled or are stopped by the emergency stop still count (recorded, OP-5).
- (Proposed — pending owner approval.) If the records cannot be read, or the clock has moved backwards past the latest recorded start, admission is refused with `admission_unavailable`. This fails closed and may lock the owner out until the clock catches up.
- A slot is retained until teardown is confirmed. Unconfirmed teardown sets persistent `POISONED`, and a poisoned supervisor refuses every admission (`browser_poisoned`) (recorded, OP-3, OP-5).
- The mechanism and the source of the counters are unresolved (OD-8, OD-15). See section 12.1.

## 6. URL and redirect policy

Policy runs in two stages (Recommended).

- **Stage A, static URL policy** (pure, no I/O). It runs before approval in the validator, and again on every redirect target and every extracted link. It covers syntax, scheme and port, userinfo, fragment, length, host-name denials, IP-literal classification and the secret scan. It lives in one pure, I/O-free module (M2).
- **Stage B, network policy** (execution time, in the fetcher). It resolves all A and AAAA records, classifies every address and pins the connection.
- No DNS lookup happens at approval time. A lookup would break purity, idempotence and the stable fingerprint, and the answer could change before execution. An approved URL can therefore still be refused at execution.
- Detail codes keep the stages apart: `private_literal` for Stage A and `private_resolved` for Stage B.

**Canonicalisation** (WHATWG `URL`, deterministic):

1. Input must be a string of at most 2,048 characters with no whitespace, control characters or backslashes.
2. Reject userinfo and **reject** any fragment. A fragment is refused, not stripped.
3. Scheme must be `http` or `https`.
4. Lowercase the host, remove a trailing dot, apply IDN to punycode, and let the parser normalise alternative IPv4 spellings (decimal, octal, hex, short forms) before classification.
5. Remove the default port. The only accepted scheme and port pairs are `http` on 80 and `https` on 443. `http` on 443 and `https` on 80 are denied (D6). The canonical URL omits the default port; the audit origin always shows it (section 11).
6. The result is the single canonical string that is fingerprinted, approved, stored, executed and shown to the owner.

**Host denials:** `localhost`, `*.localhost`, `*.local`, `*.internal`, `*.lan`, `*.home.arpa`, single-label hosts, and empty or malformed hosts.

**Address policy (allowlist; literals and every resolved address).** Only globally routable public unicast addresses are allowed. Classification is based on the IANA IPv4 and IPv6 Special-Purpose Address Registries: an address in any special-purpose block that the registry does not mark as globally reachable is denied, and so is any IPv6 address outside global unicast (`2000::/3`). IPv4-mapped (`::ffff:0:0/96`), IPv4-compatible, NAT64 (`64:ff9b::/96`, `64:ff9b:1::/48`), 6to4 (`2002::/16`), Teredo (`2001::/32`) and every other transition or ambiguous form are denied outright: an embedded IPv4 address is never extracted and reclassified as permitted. Anything that cannot be parsed or classified is denied. The registry snapshot used is pinned in M2.

**Denied-range fixtures** (test fixtures that exercise the rule above; they are not the definition of public): IPv4 `0/8`, `10/8`, `100.64/10`, `127/8`, `169.254/16`, `172.16/12`, `192.0.0/24`, `192.0.2/24`, `192.168/16`, `198.18/15`, `198.51.100/24`, `203.0.113/24`, `224/4`, `240/4`; IPv6 `::`, `::1`, `fc00::/7`, `fe80::/10`, `fec0::/10`, `ff00::/8`, `100::/64`, `2001:db8::/32`; and IPv4-mapped, IPv4-compatible, NAT64, 6to4 and Teredo forms, including ones that embed a public IPv4 address. The fixture lists are finalised in M2.

**Resolution and connection (fetcher):**

- Resolve all A and AAAA records. The set must be non-empty and **every** address must be public.
- Connect only to a validated address through a custom `lookup`, so the address that was checked is the address that is connected. No second resolution happens.
- TLS certificate verification stays on and is never relaxed. SNI and certificate checks use the original host name.
- Proxy environment variables are ignored. HTTP/1.1 only, `Connection: close`.
- Fixed request headers only: a constant `User-Agent`, `Accept` and `Accept-Encoding: identity`. No `Cookie`, `Authorization`, `Referer` or `Origin`.
- A response with any `Content-Encoding` other than identity is rejected.
- DNS is resolved once per call. Same-origin redirect hops reuse the validated address set and do not resolve again (Recommended).

**Redirects (Recommended, except where marked).** A call makes at most six GET requests: one initial GET and at most five GETs that follow a redirect. If the sixth response is itself a redirect, the call ends with `redirect_limit` and no seventh request is made. Only 301, 302, 303, 307 and 308 are followed. Every request is a GET without a body, all share the overall deadline, and the whole call counts as one admitted execution. Redirect bodies are discarded with a small fixed read cap (set in M4); the 2 MiB body cap applies to the final response. Meta refresh and script redirects are not followed.

_Origin_ means the tuple (scheme, host, port). A redirect is followed only when the target's origin equals the current origin (D5, D6). A change from `http:80` to `https:443` is therefore a different origin and is blocked with `redirect_origin_changed`. An `https` to `http` change is blocked in every case, and no outcome of OD-2 can allow a downgrade (a clarification of D5).

**OD-2 is decided at its default (recorded, OP-8): the upgrade is denied.** A site that upgrades yields `redirect_origin_changed` and the owner re-proposes the `https://` URL. Only if the owner ever decides otherwise, a starting sketch would be: same host only; at most once per call; it counts as one of the five redirects; the same checks apply; the audit origin follows the current request. That sketch is not adopted.

**Redirect target processing (recorded, OP-1: the raw `Location` is scanned for secrets first, its fragment is stripped, the result is resolved and canonicalised, the canonicalised target is scanned for secrets again, and every other redirect control completes before any connection; a scanner error fails closed, and a malformed or ambiguous `Location` is rejected. Proposed — pending owner approval: only the exact raw-header limits in step 1).** Redirect targets use a separate function, `resolveRedirectTarget(rawLocation, currentUrl)`. The input-URL canonicaliser is called unchanged and has no option or mode. Input URLs still reject fragments.

1. **Scan the raw `Location` for secrets.** First the raw value is bounded and checked: it must be present and non-empty, 2,048 characters or fewer, ASCII only, and contain no whitespace, control characters or backslashes. Nothing is trimmed or repaired, and a duplicate header, if the HTTP client exposes one, is rejected. A value that fails is malformed or ambiguous and is rejected with `redirect_invalid_target`, so the scanner never processes unbounded input. The whole bounded raw value, including its fragment, then gets the deny-level secret scan. A match is `redirect_secret_bearing`.
2. **Strip the fragment** at the first `#`. The fragment is never sent, stored, audited or returned.
3. **Resolve and canonicalise** the remainder against the current request URL (WHATWG resolution), using the same canonicalisation rules as Stage A. A value that cannot be resolved or canonicalised is `redirect_invalid_target`.
4. **Scan the canonicalised target for secrets again.** This is a second, separate deny-level scan of the canonical URL, so a secret that only appears after resolution or normalisation is still caught. A match is `redirect_secret_bearing`. Warn-level hits do not block; they are reported as fixed warning codes.
5. **Finish validation before any connection.** With the unchanged Stage A rules: scheme, port, userinfo, length (2,048) and host denials (`redirect_invalid_target`), and the origin comparison with the current origin (`redirect_origin_changed`). Then, with Stage B: the public-address check and pinning, which for a same-origin hop reuse the address set already validated for this call. Then the redirect limit (`redirect_limit`) and the absolute deadline. No request is sent to the target until every check has passed.

A scanner error in step 1 or step 4 fails closed: the target is refused and no request is made. Its fixed code is settled with the closed v4 set in M3.

A fragment-only `Location` resolves to the current URL, so it is a self-redirect bounded by the hop limit. A `//other.example/x` value fails the origin check. `javascript:`, `data:` and `file:` fail the scheme rule. A non-ASCII raw value is `redirect_invalid_target`; this is deliberately stricter than the input rule, because header bytes have no reliable encoding.

Redirect denial codes (`redirect_blocked` is retired, recorded OP-12. The exact codes are Proposed — pending owner approval as part of the closed v4 set and are finalised only after the audit producers and verifiers at the current HEAD are reviewed in M3. None echoes a URL, origin, header or status text): `redirect_origin_changed`, `redirect_secret_bearing`, `redirect_invalid_target`, `redirect_limit`.

**Content types:** `text/html`, `application/xhtml+xml` and `text/plain` only. `Content-Disposition: attachment` and every other type are rejected and the read is aborted. Charset comes from the header, otherwise UTF-8; there is no sniffing.

**Secret-bearing URLs (D9):**

- Deny on strongly secret-bearing parameter names (case-insensitive, percent-decoded) such as `password`, `access_token`, `refresh_token`, `api_key`, `client_secret` and `session_token`, and on strong secret value shapes anywhere in the URL (for example JWTs and well-known API key prefixes).
- Warn, but keep RED and require approval, for ambiguous names such as `code` and `key` and for long high-entropy values.
- A denial reason, audit record, log line, error text and ordinary orchestrator outcome contain no part of the URL (recorded owner direction). The orchestrator part takes effect only if M1c is authorised and built; until then the existing orchestrator echoes the arguments the model proposed (section 11).
- Warnings are recomputed from the pure function when the approval is rendered, so the pending store needs no schema change (recorded, OP-12).
- The approval view gains an additive `warnings` field of fixed warning codes, computed at read time (recorded, OP-12). Warnings are informational and cannot override the approval requirement or any security validation. A code may name the parameter but never the value. Proposed details, pending owner approval: the dashboard shows the codes next to the full canonical URL (punycode and Unicode forms, no linkification) with a note that DNS safety is checked only at execution. If the computation fails, the view shows `warnings_unavailable`. A client that bypasses the dashboard can approve without seeing warnings, so a warning is a UX aid and not an enforcement boundary.
- These lists are a heuristic safeguard, not a guarantee. The exact-URL owner approval is the real control.

**Host-label opacity check (`hostOpaque`; the heuristic is approved, OP-12; warning only).** The check is a pure function of the canonical host, with integer arithmetic only: no floating point, randomness, dictionary, clock or I/O. A host label is _opaque_ when it has at least 24 ASCII characters, at least 12 distinct ASCII alphanumeric characters, and at least one ASCII letter and one ASCII digit. A host is opaque when any of its labels is. This is a heuristic warning and not a security guarantee: a match produces the warning `host_label_opaque` and nothing else, it never denies and never changes the class (RED), the policy or the approval requirement, and the absence of a warning proves nothing. Fixtures validate the thresholds (OD-5); they do not reopen them, and changing a threshold needs owner approval. Deny-level secret shapes (for example JWTs and well-known key prefixes) apply to host labels as well as paths and queries, and a match is `secret_bearing_url`. Audit rule R1 (section 11) calls this predicate as `hostOpaque`.

**Heuristic and enforced controls (Recommended).**

| Kind                                  | Examples                                                                                                                                                                           | What it guarantees                                                              |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Enforced (deterministic, fail-closed) | Scheme and port rules; userinfo, fragment and length rules; IP classification; pinned connection; redirect origin rule; size and time caps; denial on a matched deny-level pattern | Exactly what the rule says. It does not guarantee that other secrets are absent |
| Heuristic (advisory)                  | `host_label_opaque`, ambiguous-name warnings, high-entropy value warnings, lookalike flags                                                                                         | Nothing. Absence of a warning means only that no heuristic matched              |
| Owner control                         | Exact-URL approval                                                                                                                                                                 | The owner saw and approved this exact canonical URL                             |

No security boundary may depend on the absence of a warning. Origin withholding is log hygiene, not a security boundary.

## 7. Runner pre-approval validator and the approval path (D3)

### 7.1 What the code does today

Verified by reading `runner.ts`, `approval-service.ts`, `approval.ts` and `pending-store.ts` (the test suites were not read for this design):

1. **First run.** `ToolRunner.run` fingerprints the arguments, checks the schema, checks the emergency stop, evaluates policy, and for a RED tool without an exact approval calls `pendingInvocations.register(invocation)`. The store keeps the serialised arguments and their SHA-256 fingerprint, the audit records `pending_approval`, and the runner throws `approval_required`.
2. **Approval.** `ApprovalService.approve(invocationId, claims)` loads the stored row. Optional client claims (`toolId`, `arguments`) are compared by fingerprint to the stored row and otherwise ignored. The stored arguments must re-hash to the stored fingerprint. Policy is re-evaluated, a compare-and-swap claim marks the row `executing`, and the service **builds the invocation from the stored row, never from the client**.
3. **Grant and second run.** The service records the grant in the audit, calls `permissions.grant(invocation)` (the key is invocation id, tool id and the fingerprint of the stored arguments), then calls `runner.run(invocation, ...)` again. That second run repeats the whole pipeline, including schema, emergency stop, policy and `permissions.isApproved(invocation)`, and consumes the grant.
4. **Consequence.** What executes is exactly the stored arguments. A client cannot substitute different ones. For canonical replacement to be safe, the stored row must already hold the canonical arguments, which means canonicalisation has to happen **before** `register()`.
5. `ProposalValidator` only checks the schema and is not authoritative. The runner is the single choke point for every caller (orchestrator and approval service).
6. The approval claim check compares a client-supplied `arguments` object to the stored fingerprint. After this change that fingerprint is the canonical one, so a client that claims the original non-canonical arguments gets `invocation_mismatch`. This fails closed. Clients should claim the arguments exactly as listed by `GET /v1/approvals`.
7. `GET /v1/approvals` and `/v1/approvals/:id` return the stored arguments, so the owner sees the canonical URL.

### 7.2 Required runner extension (M1)

- `ToolRunnerDependencies` gains a trusted map from tool id to **argument validator**, kept next to the implementations. It needs no change to `ToolDefinition` or the contracts, so the model never sees validators. A tool with no validator behaves exactly as today.
- A validator is pure and synchronous, with no I/O, clock, DNS or configuration reads, and it is **structurally bounded**. A same-thread timeout cannot interrupt synchronous JavaScript, because timers and abort signals cannot fire while it runs. Execution time is therefore limited by construction and not by a timer:
  - **Input-size gate first.** Before the validator is called, the runner enforces a per-validator maximum argument size (for `browser.open` a small fixed limit, proposed 4 KiB, far below the 64 KiB default). Inside the validator, the exact key set, the string type and the 2,048-character URL limit are checked before anything is parsed.
  - **Fixed bounded operations.** Only a fixed number of linear passes over the bounded input, with no recursion, no backtracking patterns and no unbounded loops. The validator's own loops also use an explicit step budget that denies on overflow. The budget does not cover work inside built-ins such as `new URL`; the input cap is what bounds that work.
  - **Result.** It returns either `ok` with canonical arguments, or a denial with a reason code from a closed set. It returns no audit origin: the origin is computed from the canonical URL by one trusted function (section 11). Throwing, or returning an invalid shape, is a denial.
- **Timing tripwire (post-hoc detection only).** The runner measures each validator call and denies it, with an audit event, when it exceeds a fixed budget. This detects a violation after the code has already run. It does **not** interrupt a runaway validator and is not a security boundary. If a future validator needs work that cannot be bounded structurally, running it behind an interruptible boundary (for example a terminable worker thread, which would also make this stage asynchronous and require the emergency-stop check to be repeated after it) needs its own decision; this design does not adopt that.
- Position in `run()`: after the schema check and the emergency-stop check, before policy evaluation and before `register()`.
- On success the runner builds a new frozen **canonical invocation** (same `invocationId` and `toolId`, canonical arguments), re-checks it against the schema, recomputes the fingerprint, and **runs the validator a second time on its own output, requiring identical arguments and fingerprint**. A validator that is not idempotent fails closed, because a non-idempotent validator would make the grant key from the stored row differ from the runner's key and could never be approved.
- Every later step uses the canonical invocation: `isApproved`, `consume`, `register`, the capability token mint and consume, the intent audit, and the implementation call. The fingerprint computed from the raw arguments is used only for events that happen before validation.
- A denial audits `blocked` with the reason code, creates **no pending row and no approval request**, and throws `invalid_arguments` with a fixed safe message.
- `ApprovalService`, `policy.ts`, `pending-store.ts`, capability tokens and `ProposalValidator` are not changed.

### 7.3 Behaviour on the approval path

| Situation                                                                 | Result                                                                                                                                       |
| ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Normal case: row stores canonical arguments, second run re-validates them | Validator returns the same arguments, grant key equals runner key, execution proceeds                                                        |
| Validator rules tightened between registration and approval               | Second run denies; the runner throws `invalid_arguments`; the service reports `execution_unavailable` and marks the row failed. Fails closed |
| Client claims non-canonical arguments                                     | `invocation_mismatch`; nothing changes                                                                                                       |
| Stored arguments fail to re-hash to the stored fingerprint                | Existing `integrity_error` path; the row is abandoned                                                                                        |
| Emergency stop                                                            | Existing checks precede the validator and the grant                                                                                          |

### 7.4 Orchestrator response minimisation (recorded owner direction; M1c, not authorised)

In the Phase 4 archive the orchestrator returns the arguments the model proposed in every outcome, including `proposal_invalid`, `tool_blocked` and `approval_required`. That behaviour is unverified against the current repository and is the reason for this requirement.

- For `browser.open`, no ordinary orchestrator outcome carries the arguments or any part of the URL. The response carries the tool id, the invocation id, an empty object `{}` in place of the arguments, and an additive indicator field saying that the arguments were withheld. Its provisional name is `argumentsRedacted`; its final name and type are unresolved and are decided in M1c (OD-21). The owner reads the canonical URL from the approval view.
- Selection (working design, recommendation A3): one trusted per-tool "sensitive arguments" property, set only by trusted code and never by the model or by page content. The retention rule in section 11 would use the same property. That only trusted code assigns it is recorded (OP-14). The single-property mechanism itself is not part of the recorded URL-exposure direction. Which milestone introduces it is unresolved (OD-16); the recommendation is M1, next to the validator hook, which changes M1's scope and needs owner approval.
- Ordinary orchestrator outcomes and the owner-facing approval path are different surfaces. The orchestrator never returns a browser result: a RED call is executed later by the approval service, and its result goes only to the owner (D13). The approval path may show the canonical URL to the owner and nothing else may (section 11).
- No new model call is added, so the ADR-010 bar on the orchestrator is not affected.
- Until M1c is authorised and built, the echo is existing behaviour and is listed as residual risk 16.

## 8. Result contract and untrusted-content handling

`UntrustedWebContentV1` is built by trusted code. The page controls only the bounded string values inside it.

| Field                      | Meaning                                                                                       |
| -------------------------- | --------------------------------------------------------------------------------------------- |
| `schemaVersion`            | `1`                                                                                           |
| `untrusted`                | always `true`                                                                                 |
| `requestedUrl`, `finalUrl` | canonical URLs                                                                                |
| `redirectCount`            | integer, 0 to 5 (Recommended; replaces `redirectOrigins`, which would only repeat one origin) |
| `hopWarnings`              | fixed warning codes only, never values (Proposed — pending owner approval)                    |
| `httpStatus`               | integer                                                                                       |
| `contentType`              | normalised media type only                                                                    |
| `bodyBytesRead`            | bounded integer; the raw body is never returned                                               |
| `truncation`               | `{ text: boolean, links: boolean }`                                                           |
| `title`                    | at most 200 characters                                                                        |
| `text`                     | at most 64 KiB                                                                                |
| `links`, `linksOmitted`    | at most 50 `{ text <= 200 chars, url }`, plus a count of dropped ones                         |

Rules:

- No raw HTML, scripts, attributes, headers, cookies or secrets in any field.
- Link URLs go through the same canonicalisation and policy. A link that fails is dropped and counted. `<base>` is ignored, so a page cannot change how links resolve. Link text and the real URL stay separate fields, and a link whose text looks like a URL for a different host is flagged.
- Strip C0 and C1 controls (except newline and tab), bidirectional controls, zero-width characters, Unicode tag characters, and private-use and variation-selector abuse. Normalise whitespace.
- Hidden text (`script`, `style`, comments, `hidden`, `aria-hidden`, inline `display:none` and similar) is removed as hygiene only. Text hidden by external CSS cannot be detected offline. **Hidden-text filtering is not a security control. The control is that everything is data.**
- The page can never change policy, class, permissions, approvals, tool ids, recipients or instructions. Nothing in the result is parsed for commands by ULTRON.
- Consumers render the result as plain text. They never use `dangerouslySetInnerHTML` and never render link candidates as clickable, because a click would open the owner's real browser.
- In Phase 5 the result goes only to the owner, through the approval response. It is not passed to the orchestrator, the prompt builder or any LLM provider, whether as a follow-up turn or as context (D8, D13). An acceptance test for this is required during implementation and has not been written or run. Two things stay deferred to a future ADR-030: delivering the result to a model as data, and any model-proposed action after reading web content (section 3).

## 9. Isolation and containment

### 9.1 Sandbox requirements and how each is met

"Run in Docker" is not a guarantee. Every row needs evidence from the manual review in M9.

| Requirement                                          | Proposed mechanism                                                                                                                       | Evidence               |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| Dedicated isolated container                         | One container per invocation, labelled `ultron.browser=1` and `ultron.session=<id>`                                                      | Supervisor tests, M9   |
| No network                                           | `--network none`                                                                                                                         | M9 probes from inside  |
| Non-root                                             | `--user` with a fixed unprivileged uid                                                                                                   | M9                     |
| No Linux capabilities                                | `--cap-drop ALL`                                                                                                                         | M9                     |
| No privilege gain                                    | `--security-opt no-new-privileges`                                                                                                       | M9                     |
| Read-only root filesystem                            | `--read-only`                                                                                                                            | M9                     |
| Bounded scratch space                                | Small `--tmpfs` mounts with `noexec,nosuid,nodev`, and a bounded `--shm-size`                                                            | M9                     |
| No host mounts, devices, credentials, keys, database | No `-v`, no `--device`, no `--privileged`, no environment secrets, no published ports                                                    | Argument-list test, M9 |
| CPU, memory and process limits                       | `--cpus`, `--memory` with swap equal to memory, `--pids-limit` (starting proposals: 1 CPU, 512 MiB, 128 PIDs)                            | M9                     |
| Chromium sandbox stays on                            | A reviewed seccomp profile that lets Chromium's own sandbox run; `--no-sandbox` is prohibited, including as a fallback                   | M7 and M9              |
| JavaScript off, all renderer requests blocked        | At least two independent layers for each (see 9.4)                                                                                       | M7 tests               |
| Image pinned                                         | Base image pinned by digest; the supervisor verifies the local image id against a constant; `--pull never`                               | M7 and M9              |
| Ephemeral profile                                    | Fresh scratch filesystem per run, `--rm`, removal confirmed                                                                              | M6 tests, M9           |
| No logs of page content                              | `--log-driver none`                                                                                                                      | M9                     |
| Hard kill                                            | `docker kill` and removal by label, confirmed by listing; an in-container self-destruct timer longer than the deadline by a fixed margin | M6 tests, M9           |

### 9.2 What Docker does not give us by itself

- Containers share the Linux kernel of the Docker Desktop VM. A kernel, runtime or Chromium-sandbox escape reaches that VM. A VM would be stronger than a container.
- Docker Desktop on Windows is not a host-isolation product. Its integrations (for example name resolution of the host) are not trusted and must be probed, not assumed.
- Control of the Docker named pipe is control of the VM. The API process will hold it. A compromised API process can start privileged containers. The supervisor builds every command line from constants and a validated session id, never from model or page data, but this remains a residual risk.
- Resource limits protect the VM only if the VM itself has caps.
- A container does not make the fetcher safe. Under Option A the fetcher still runs in the API process.

### 9.3 Platform prerequisites (the repository cannot provide these)

- Docker Desktop with the WSL2 backend installed and running. When Docker is not reachable, `browser.open` refuses (`sandbox_unavailable`); that is not a poison event.
- The Docker TCP daemon exposure (`tcp://localhost:2375`) stays disabled. The startup self-check probes for it as a best-effort check; the manual review confirms the setting.
- WSL2 networking left in the default mode. Whether other modes expose host loopback to the VM must be verified in M9 rather than assumed.
- A memory and CPU cap for the WSL2 VM, sized for 5 concurrent sessions.
- The image is built and loaded outside the supervisor. The supervisor never pulls an image.

### 9.4 Independent layers

| Property            | Layer 1                          | Layer 2                                                                                     | Layer 3                                    |
| ------------------- | -------------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------ |
| JavaScript off      | Driver setting disabling scripts | `Content-Security-Policy` with `default-src 'none'` on the served document (plus `sandbox`) | Extraction that never runs page-world code |
| No renderer network | Driver aborts every request      | Same CSP                                                                                    | `--network none` (container boundary)      |

The container boundary is the layer the owner relies on. The other layers are defence in depth.

### 9.5 Narrow IPC

- One container, one request, one response, over stdin and stdout. No sockets, ports, mounts or files cross the boundary.
- Request frame: a fixed header (protocol version, canonical final URL, media type, charset, body length) followed by the body bytes (at most 2 MiB).
- Response frame: bounded JSON (at most 128 KiB).
- The supervisor enforces hard byte caps and a deadline on both directions. A malformed frame, an overflow, a timeout on the channel or an unexpected exit is an **IPC failure**.
- The response is **untrusted**. The API process validates it against the envelope schema, re-applies the caps, re-strips control characters and re-canonicalises links. A response that fails validation is treated as an IPC failure.

### 9.6 Supervisor states

| State         | Persistent | Meaning                                                                                         |
| ------------- | ---------- | ----------------------------------------------------------------------------------------------- |
| `DISABLED`    | no         | The gate is closed; the tool is not registered                                                  |
| `READY`       | yes        | Self-checks passed                                                                              |
| `UNAVAILABLE` | no         | Docker is unreachable or a self-check failed; calls are refused; nothing is uncontained         |
| `POISONED`    | **yes**    | Containment can no longer be vouched for; every call is refused until trusted-operator recovery |

Transitions to `POISONED`: failed termination, unknown execution outcome, an orphaned container found at startup (even if removed), a supervisor failure, an IPC failure, and a crash-policy escalation (OD-7). The state survives restarts. Clearing requires a trusted operator, confirmed container stop or isolation, and a durable recovery audit event. If safety remains uncertain, the state stays `POISONED` and new admissions are refused. Nothing clears it automatically. The checks proposed for confirming safety (no labelled container exists, the image id matches, the audit chain verifies) belong to OD-6. Neither the model nor page content can reach reconciliation. The persistence, the refusal of every call while poisoned and the trusted-operator recovery are recorded owner direction (OP-3); where the state is stored is OD-6.

## 10. Policy and approval mapping

| Action                                                                                          | Class                      | Approval                                       |
| ----------------------------------------------------------------------------------------------- | -------------------------- | ---------------------------------------------- |
| `browser.open { url }`                                                                          | RED, static (`policy-1`)   | Exact: the canonical URL is in the fingerprint |
| Following a returned link                                                                       | The same tool              | A new call and a new exact approval            |
| Cross-origin redirect target                                                                    | Denied by the fetcher      | A new call and a new exact approval            |
| Form submit, upload, download, authentication, click, typing, evaluate, purchase, publish, send | Not provided; no code path | None possible                                  |
| Financial transfers                                                                             | BLOCKED, as everywhere     | Never approvable                               |

- No new approval, policy or capability system. `policy.ts` is unchanged: policy still cannot see arguments, which is why argument rules live in the trusted validator.
- The capability token is minted for the canonical invocation and binds the canonical fingerprint.
- Cancellation and emergency stop reach the implementation through the existing combined `AbortSignal`. The runner only races a promise, so the browser backend must itself subscribe to the signal and kill the container.

## 11. Audit model

Preserved without change: the keyed hash chain, append-only storage, intent-before-execute, outcome events, startup reconciliation of unresolved intents, and fail-closed behaviour when the audit trail is unavailable.

**Extension (M3), payload v4.** These requirements are preserved from the V4 text and are not pending: the origin grammar (with the scheme and port pairing made explicit below, derived from D6), the closed detail-code requirement, verification of version 1 to 3 rows, and v4 hash coverage of every new field. Proposed — pending owner approval: the exact membership of the closed detail-code set and the final redirect codes. Recorded owner directions: `originWithheld`, the mandatory `browser_supervisor` actor and the `hostOpaque` predicate (OP-11, OP-12). D11 itself is unchanged.

- `origin`: `scheme://host:port` with the port always shown (Recommended; the literal D11 form, whereas the canonical URL omits the default port). Grammar, enforced identically by the writer and the verifier: the pair (scheme, port) is exactly (`http`, 80) or (`https`, 443), so `http` with 443 and `https` with 80 are refused. This follows D6; D11 names only `scheme://host:port` and requires nothing different. The host is lowercase ASCII (punycode) and bounded at 255 characters. Nothing else is allowed. A value containing a path, query, fragment, userinfo, whitespace or control character is refused, and an origin that fails validation stops execution (fail closed).
- `originWithheld`: 0 or 1, covered by the v4 hash (recorded owner direction, Option 2).
- `detailCode`: exactly one value matching `^[a-z][a-z0-9_]{0,31}$` from the closed set for that event type, never free text. The writer and the verifier refuse a value outside the set. `origin_withheld` is not a detail code.
- A `browser_supervisor` actor, mandatory for supervisor lifecycle audit events outside a tool run (recorded owner direction, OP-11; D11 says it "may be added", and this direction makes it required for the browser capability). The actor list is also a database CHECK constraint, as is `payload_version`, so the v4 migration rebuilds the audit table once (observed in the Phase 4 archive; confirm at M3).
- **Audit-write failure and storage exhaustion (recorded owner direction, OP-11; not implemented).** A browser audit write must be durable. If a write fails or its persistence is uncertain, the operation that needs it fails closed and is not reported as a success. Exhausted audit storage blocks every browser operation that needs an audit write, with a fixed safe code from the closed set (decided at M3). Records tied to active, uncertain or unresolved executions are preserved. What happens to a container that is already running when its outcome cannot be audited is decided at M6 (recommendation: teardown still runs and the supervisor becomes `POISONED`). Retention periods need explicit owner approval, and none is set. Browser workers and untrusted model or page content have no path to modify or delete audit records. Whether storage permissions and role separation can be enforced is unverified at the current HEAD (OD-23).
- Compatibility (preserved): rows of versions 1 to 3 verify unchanged and mixed v1 to v4 chains verify. The v4 hash covers every new field (`origin`, `originWithheld` and `detailCode`), so altering any of them is detected. Append-only protection is unchanged. The change is forward-only: once any v4 row exists, the verifier must keep v4 support permanently.

Never recorded: URL paths, queries, fragments, credentials, cookies, headers, page content, titles, link text, secret values.

**Origin rules (recorded owner direction, including R4).** Two pure functions of the stored canonical requested URL `U` decide everything. `hostOpaque(U)` is the host-label opacity predicate (section 6). **Dependency:** the recorded direction is the withholding behaviour, the `originWithheld` field, rules R1 to R4 and the verifier invariants. The owner has approved the `hostOpaque` heuristic in section 6 as the R1 predicate (OP-12); fixtures validate its thresholds (OD-5, M2) and do not reopen them. The verifier invariants below check consistency only, so they do not depend on the predicate. `auditOrigin(U)` is `scheme://host:port`. One trusted function, `auditOriginFor`, is the only way an origin reaches the audit layer. The state is recomputed from `U` each time and is never stored.

| Rule | Events                                                                                                                                                                                                                                       | `origin`                                           | `originWithheld`                             |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | -------------------------------------------- |
| R1   | Origin-bearing events after Stage A passed: `tool_runner` intent, succeeded, failed, timed out, cancelled and blocked (including Stage B, `redirect_*` and admission refusals); `browser_supervisor` `sandbox_started` and `sandbox_stopped` | `auditOrigin(U)` unless `hostOpaque(U)`, then null | 1 if null, otherwise 0                       |
| R2   | Validator denial, any code                                                                                                                                                                                                                   | null                                               | 1 only for `secret_bearing_url`, otherwise 0 |
| R3   | Origin-less events: `approval_service`; `startup_reconciliation`; supervisor kill, poison, poison cleared and orphan events                                                                                                                  | null                                               | 0                                            |
| R4   | Runner blocks before Stage A: `schema_invalid`, `emergency_stopped`, `fingerprint_failed`                                                                                                                                                    | null                                               | 0                                            |

- A redirect target's origin is never recorded. For `redirect_*` denials the recorded origin is the origin of `U`.
- Under D5 the final origin equals the requested origin, so sandbox events use `U`. If a later owner decision ever allowed the upgrade (OP-8 denies it by default), only scheme and port could differ, the host is identical, and the withholding decision still uses the host of `U`.
- The validator never supplies an origin. Validator denials (R2) are raised before registration and carry a reason code, a null `origin` and `originWithheld` = 1 only for `secret_bearing_url`. Blocked events after Stage A passed are not validator denials: Stage B denials, `redirect_*` outcomes and admission refusals are governed by R1. For those, the runner records the origin of `U` through `auditOriginFor`, which is null with `originWithheld` = 1 only when `hostOpaque(U)` holds (the predicate approved in OP-12).

**Verifier invariants (structural checks only; the verifier cannot prove that a host was classified correctly).**

1. `originWithheld` is 0 or 1.
2. `originWithheld` = 1 implies `origin` is null.
3. A non-null `origin` matches the origin grammar above, including the scheme and port pairing, and the verifier uses the same grammar definition as the writer.
4. `originWithheld` = 1 is allowed only on R1 events and on a validator denial with detail code `secret_bearing_url`.
5. For R1 events, `origin` is null if and only if `originWithheld` = 1.
6. R3 events, R4 events and R2 events other than `secret_bearing_url` have a null `origin` and `originWithheld` = 0.

R1 and R4 events share the `blocked` event type, so the verifier tells them apart by detail code. This depends on the closed code set being final.

| Event                                                                  | Actor                    | Origin rule | Detail codes (examples; the set is Proposed)                                                           |
| ---------------------------------------------------------------------- | ------------------------ | ----------- | ------------------------------------------------------------------------------------------------------ |
| Intent, succeeded, failed, timed out, cancelled, blocked after Stage A | `tool_runner`            | R1          | outcome class                                                                                          |
| Runner block before Stage A                                            | `tool_runner`            | R4          | `schema_invalid`, `emergency_stopped`, `fingerprint_failed`                                            |
| Validator denial                                                       | `tool_runner`            | R2          | `bad_scheme`, `bad_port`, `private_literal`, `secret_bearing_url`, `validator_error`, `validator_slow` |
| Network policy denial at execution (Stage B)                           | `tool_runner`            | R1          | `private_resolved`, `dns_failed`, `tls_failed`                                                         |
| Redirect denied, limit reached                                         | `tool_runner`            | R1          | `redirect_origin_changed`, `redirect_secret_bearing`, `redirect_invalid_target`, `redirect_limit`      |
| Admission refused                                                      | `tool_runner`            | R1          | `rate_limited`, `capacity`, `browser_poisoned`, `admission_unavailable`                                |
| Sandbox started, stopped                                               | `browser_supervisor`     | R1          | `sandbox_started`, `sandbox_stopped`                                                                   |
| Kill confirmed, kill failed                                            | `browser_supervisor`     | R3          | `kill_ok`, `kill_failed`                                                                               |
| Poisoned, reconciled                                                   | `browser_supervisor`     | R3          | `poisoned`, `poison_cleared`                                                                           |
| Orphan found at startup                                                | `startup_reconciliation` | R3          | `orphan_found`                                                                                         |
| Approval requested, granted, rejected                                  | `approval_service`       | R3          | existing approval events                                                                               |

**Where a browser hostname may appear (recorded owner direction).** Two kinds of response surface are different and must not be confused.

- **Owner-facing approval path (permitted).** The authenticated owner API for approvals: the approval views (`GET /v1/approvals` and `/v1/approvals/:id`) while the row holds the arguments, the owner's approve request body (an optional consistency claim), and the approval response that returns the bounded result envelope to the owner. Error responses of these endpoints carry fixed codes and no URL.
- **Ordinary orchestrator outcomes (forbidden).** Every response produced when the orchestrator handles a model proposal: `approval_required`, `proposal_invalid`, `tool_blocked`, any executed or error outcome, and any `reply`, `details` or error text. No URL, argument or URL-derived text may appear in them, whatever the outcome (M1c). The orchestrator never returns a browser result.

The canonical URL, and so its hostname, may appear only on these surfaces:

1. `pending_invocations.arguments_json` for the invocation, until redacted under the retention rule below, and the approval views that return it.
2. The owner's approve request body (an optional consistency claim).
3. The result envelope (`requestedUrl`, `finalUrl`) on the approval response, to the owner only.
4. The in-memory request frame to the sandbox.

It must not appear in: any ordinary orchestrator outcome (above); any audit column or metadata field, or any API that reads them; application and request logs; error, `details`, reason and safe-error text; thrown or serialised error objects (parse errors can carry the input string, so the validator catches them and discards the error object; confirm at M2); metrics and traces; supervisor command lines, environment, container names and labels; or admission records. The URL originates in model output and in the owner's chat message. Where those are stored (the LLM provider, chat history) is outside this design. Whether `arguments_fingerprint` is keyed is an open check for M3; an unkeyed hash of a high-entropy URL cannot be inverted but can confirm a guess.

**Retention of pending rows, R(7) (recorded owner direction; M1b, not authorised).**

**Terminology.** _Denied_ means refused by the validator or policy before registration, so no pending row is created. _Rejected_ means the owner refused a registered pending row (status `rejected`). _Blocked_ is an audit outcome class and can follow either. A validator-denied call has nothing to redact; an owner-rejected row is redacted as in the table below.

| Terminal status                                             | Rule                                                                                                                                                                             |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Owner-rejected (`rejected`), `expired`                      | `arguments_json` is redacted immediately, in the same statement that sets the status                                                                                             |
| `failed` from a never-executed row (the `abandonStmt` path) | Redacted immediately, provided the implementation confirms that execution has not started. If that cannot be established, the 7-day rule applies until the lifecycle is verified |
| `executed`, other `failed`                                  | Redacted 7 days after `completed_at_ms`                                                                                                                                          |
| `interrupted`                                               | Not redacted until resume and re-execution behaviour is verified (OD-18)                                                                                                         |
| `pending`, `executing`                                      | Never redacted                                                                                                                                                                   |

The row, status, timestamps and fingerprint are preserved. Rows are never deleted, because row existence is part of the at-most-once guarantee in the Phase 4 archive. The placeholder is a fixed plain JSON object, because the row mapper rejects anything else. Redaction runs alongside expiry and at startup, so "7 days" is a minimum: in the Phase 4 archive expiry is lazy (it runs inside `register`, `get` and `listPending`) and there is no timer. No periodic timer is added by default (recorded, OP-13; OD-19). Redaction is logical, not secure deletion: the old text may remain in freed pages, journals or backups, and the archive sets no `secure_delete` pragma (OD-17). Whether anything re-executes an `interrupted` row must be verified at the current HEAD before M8 (OD-18).

**Required canary test (a requirement; not written or run).** Use a unique canary label in a host. Run every flow below also with upper-case, percent-encoded and punycode forms and an 8-character prefix of the label. In every flow the canary must be absent from every forbidden surface: every audit table dumped, captured log output at the most verbose level, every API error and audit body, every ordinary orchestrator outcome for `browser.open`, and the fake executor's argument lists. The model output and the owner's chat message are upstream and outside the assertions. What differs by flow is the pending row and the permitted surfaces:

| Flow                                                                                                          | Pending row                                                                                                                           | Expected                                                                                                                                                                                           |
| ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Validator-denied (a Stage A denial including `secret_bearing_url`, a thrown validator or an over-budget call) | Never created, because the denial precedes `register()`                                                                               | The canary is absent everywhere in ULTRON. Nothing to redact                                                                                                                                       |
| Owner-rejected (the URL passed the validator, the row was registered, the owner rejects it)                   | Created with the canonical URL, so the canary is on permitted surfaces while the row is `pending`; the status then becomes `rejected` | With M1b: `arguments_json` is redacted in the same statement as the status change, so the canary is gone from the row and the approval view. Without M1b: the row keeps the URL (residual risk 15) |
| Expired (registered, never decided)                                                                           | As above until expiry; the status then becomes `expired`                                                                              | With M1b: redacted at the expiry transition (expiry is lazy, so on the next call that runs it). Without M1b: retained                                                                              |
| Abandoned before execution (`pending` to `failed`)                                                            | The row existed with the URL                                                                                                          | Redacted immediately only if the implementation confirms that execution has not started; otherwise the 7-day rule applies until the lifecycle is verified                                          |
| Approved and executed                                                                                         | `pending`, then `executing`, then `executed` or `failed`; never redacted while `pending` or `executing`                               | The canary appears on the approval response envelope for the owner. With M1b the row is redacted 7 days after `completed_at_ms` (use an injected clock)                                            |
| Redirect-denied or admission-refused after approval                                                           | The row reaches a terminal status after execution started                                                                             | The 7-day rule applies. The never-executed immediate rule does not, because execution had started                                                                                                  |

Bounded outcome metadata is limited to coarse classes (for example a size class or a status class).

## 12. Failure and cancellation model

Every path returns a fixed safe code (no URL, no content), writes an audit outcome, never retries by itself, and releases the session slot only after teardown is confirmed.

| Case                                                                              | Behaviour                                                                                                                                         |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Timeout                                                                           | The backend aborts and kills the container; the runner records `timed_out`; the kill outcome is audited separately; a failed kill sets `POISONED` |
| Cancellation                                                                      | Same teardown; `cancelled`; no result                                                                                                             |
| Emergency stop                                                                    | Blocked at the runner; in-flight calls are killed; the supervisor also kills every labelled container                                             |
| DNS failure                                                                       | `dns_failed`; a mix of public and private answers is `private_resolved`                                                                           |
| TLS failure                                                                       | `tls_failed`; verification is never relaxed                                                                                                       |
| Redirect loop or hop limit                                                        | `redirect_limit`                                                                                                                                  |
| Cross-origin or scheme-changing redirect                                          | `redirect_origin_changed`                                                                                                                         |
| Invalid or secret-bearing redirect target                                         | `redirect_invalid_target` or `redirect_secret_bearing`                                                                                            |
| Raw body over 2 MiB                                                               | `too_large` as soon as the cap is passed (including from `Content-Length`); no partial content                                                    |
| Extracted text or links over their caps                                           | Truncated with explicit flags, never silently                                                                                                     |
| Unsupported content type, attachment or encoding                                  | `unsupported_content_type` or `unsupported_encoding`; the read is aborted                                                                         |
| Renderer or browser crash, container confirmed gone                               | `execution_failed`; container never reused; never retried automatically (OP-4); crash audited; escalates to `POISONED` per OD-7                   |
| IPC failure or malformed or oversized frame                                       | Container killed; **`POISONED`**                                                                                                                  |
| Unknown outcome                                                                   | **`POISONED`**                                                                                                                                    |
| Failed kill                                                                       | **`POISONED`**                                                                                                                                    |
| Orphaned container at startup                                                     | Removed, audited, and **`POISONED`** until trusted-operator recovery                                                                              |
| Supervisor failure                                                                | **`POISONED`**                                                                                                                                    |
| Docker unavailable                                                                | `sandbox_unavailable`; refused; not poison                                                                                                        |
| Audit unavailable, an audit write failed or uncertain, or audit storage exhausted | The operation does not run or fails closed (existing behaviour for an unavailable trail; extended to browser events by OP-11, not implemented)    |
| Validator error, invalid result or over-budget call                               | Denied before any approval is requested; audited as `blocked` with `validator_error` or `validator_slow`; no pending row                          |
| `POISONED`                                                                        | Every `browser.open` admission is refused (`browser_poisoned`) until trusted-operator recovery                                                    |

Cancellation in the runner is cooperative (ADR-015). The runner can report `timed_out` while teardown is still in progress. The in-container self-destruct timer, the held session slot and the supervisor events cover that gap; it is not hidden.

### 12.1 Admission, quota and slot release (recorded, OP-5: durable atomic accounting, the limits, the counting rules and slot retention; everything else is Proposed — pending owner approval, except where marked Recommended)

None of this is implemented, and no test for it exists or has been run.

**Atomic admission.** Admission is one atomic check-and-insert that holds a write lock for the whole operation. The required properties are: the supervisor-state, quota and slot checks and the insert commit together or not at all; the operation is serialised against other connections and processes; if the lock cannot be obtained, admission fails closed with `admission_unavailable`; and it works whether or not the caller already holds a transaction. Admission is committed in the same transaction as approval consumption (recorded, OP-10; placement OD-25), never as a separate later step.

**The mechanism is unresolved (OD-15).** At HEAD `d461b4d` (verified by reading, B-02) the audit append uses `node:sqlite` (`DatabaseSync`) with raw `BEGIN IMMEDIATE` and a `SAVEPOINT` fallback inside a non-exported audit helper, and sets `PRAGMA busy_timeout = 5000` on the audit connection. That covers the audit path only; an admission transaction does not exist. Still to be decided at M6, including whether admission shares a connection with another transaction and whether a shared helper may be exported from the audit module (an owner decision).

**Persistence and restart.** Quota and slot state are read only from persisted records, never from memory. The storage choice is OD-8 (a dedicated table, which needs a migration, or audit-derived counts). The quota survives a restart because the records persist. That is a design assumption: durability of the production database configuration is not verified (OD-23). On startup the supervisor sweeps labelled containers (`orphan_found`, actor `startup_reconciliation`). A record is released only after the sweep confirms that its container is absent. If Docker cannot be reached or confirmation is impossible, the tool stays unregistered.

**Slot release and unconfirmed teardown.** The slot is released by one idempotent update, and only after the supervisor has confirmed that the container no longer exists. A call that never created a container is released only after the supervisor records that none was created. The slot stays occupied while teardown is unconfirmed, whether the cause is timeout, cancellation, emergency stop, a crash or a failed kill. The runner may already have reported `timed_out`; brief `capacity` refusals after that are accepted and documented. A call whose teardown cannot be confirmed keeps its slot, persists `POISONED` and causes new admissions to be refused (recorded, OP-5).

**Poisoned supervisor (recorded, OP-3, OP-5).** While `POISONED`, every admission is refused with `browser_poisoned`, whatever the counts are. Recovery requires a trusted operator, confirmed container stop or isolation and a durable recovery audit event. If safety remains uncertain the state stays `POISONED`. Nothing clears it automatically.

**Approval consumption and admission (recorded, OP-10).** Viewing, approving and executing remain distinct operations. Approval consumption must be coordinated atomically with the execution-attempt admission and claim transaction, including when quota or capacity then refuses the attempt. In that case the approval is still consumed, the call ends as `blocked` with `rate_limited`, `capacity`, `browser_poisoned` or `admission_unavailable`, an outcome audit is written, and a new attempt needs a fresh approval. Refusals do not count against the quota. They are bounded by the cap on pending approvals and by the owner approving each one. **This is a design change that is not yet specified.** In the Phase 4 archive the compare-and-swap claim is made in `ApprovalService` and includes no admission step. Admission must not be a separate step after consumption in its own transaction, because a consumed approval could then exist without an admission outcome. Where the coordinated transaction lives and which components change (the runner, the approval service or the pending store) is unresolved (OD-25). It is not covered by M1, M1b or M1c and is not authorised. An optional non-binding capacity status in the approval view is unresolved (OD-20); it reserves nothing and can be wrong by the time the owner clicks.

## 13. Production enablement gate

`browser.open` is not available in production merely because code or a backend exists. Registration **and** execution require all four of:

1. ADR-029 explicitly accepted by the owner.
2. All required containment checks and the manual security review passed (M9).
3. Phase 5b implemented and its acceptance criteria met.
4. Explicit owner authorisation to enable the capability.

**Two independent gates (recorded owner direction, OP-6).** Enabling the capability needs two independent controls, both required: explicit trusted deployment enablement, and a separate authorised security acceptance. The four conditions above stay. How the two gates map onto conditions 2 and 4 and onto the mechanism below is OD-9.

**Proposed fifth item (Proposed — pending owner approval).** Before enablement, the owner records written acceptance of residual risks 1 and 4 together (the fetcher handles hostile bytes in the API process, and the API process holds Docker control), together with a statement that M11 is not being done. With this item the gate would have five conditions. M11a (running the fetcher in a process separate from the one that controls Docker) is an option for a future ADR; its strength on Windows is unverified.

Until then the capability stays unregistered or disabled by a hard, deterministic gate:

- The composition root does not construct the tool, its validator or its backend unless the gate is open. An acceptance test must show that a closed gate leaves the tool unregistered and that production wiring injects no backend (required during implementation; not yet written or run).
- Proposed mechanism (OD-9): two independent, owner-set keys that are both required: an owner-set configuration flag, and a constant that names the signed-off containment review and is introduced only by the enablement change (M10). Neither can be set through the API, the model, page content or the tool itself.
- Even with the gate open, startup self-checks must pass before the tool registers: Docker reachable, local image id equal to the pinned id, TCP daemon exposure absent, no labelled containers, state not `POISONED`, audit chain verified. Any failure leaves the tool unregistered and the reason is logged without sensitive data.
- Closing the gate again is always possible and immediate.

## 14. Threat model

| Threat                                                         | Trust boundary                                   | Mitigation                                                                                                                                                                   | Residual risk                                                                                               | Needs stronger isolation?                                           |
| -------------------------------------------------------------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Prompt injection, hidden text, fake system text                | Web content to any consumer                      | Data-only envelope with `untrusted: true`; sanitiser; result goes only to the owner and never to the orchestrator, prompt builder or any provider; page cannot affect policy | Future delivery to a model (ADR-030) needs its own defence                                                  | No                                                                  |
| Tool-output injection, misleading links                        | Web to tools                                     | No click primitive; each link is a new exact approval; link text kept apart from the URL; flags                                                                              | Owner misreads a lookalike address                                                                          | No                                                                  |
| SSRF and local network access                                  | ULTRON to internal services                      | URL policy; all addresses public; pinned connection; sandbox has no network                                                                                                  | VPN or unusual routing that makes "public" addresses internal                                               | Sandbox: yes (container, no network). Fetcher: no                   |
| Malicious redirects                                            | Public to private or other origin                | Per-hop validation; hop cap; origin must not change                                                                                                                          | Open redirects within one origin                                                                            | No                                                                  |
| DNS rebinding                                                  | DNS to connect                                   | Resolve once and connect to the checked address                                                                                                                              | None for the fetcher; the renderer has no resolver                                                          | No                                                                  |
| Browser sandbox escape, renderer or process compromise         | Renderer to host                                 | Container hardening (section 9.1); no secrets or mounts; no network; JavaScript off                                                                                          | Kernel, runtime or Chromium zero-day; the API process holds Docker control                                  | Yes; a VM is stronger than a container                              |
| Download abuse                                                 | Web to disk                                      | Type allowlist; attachments denied; bytes never persisted; read-only root                                                                                                    | Low                                                                                                         | Container for disk                                                  |
| Credential theft, session fixation, cross-site leakage         | Web to secrets                                   | No ambient credentials; no persistent cookies or profile; fresh container per call; no userinfo                                                                              | The owner pastes a secret into a URL (partly mitigated by D9)                                               | Yes (container)                                                     |
| Exfiltration through URLs (path, query, subdomain)             | ULTRON to attacker                               | Exact approval of every URL; full URL shown; D9 deny and warn lists; length cap; rate limit                                                                                  | Cannot be removed; the owner must read what they approve                                                    | No                                                                  |
| Chain from `file.read` to `browser.open`                       | Local data to web                                | Each step separately approved; browser results are not delivered to any model in Phase 5                                                                                     | Needs the future ADR-030 (delivery and follow-up)                                                           | No                                                                  |
| Resource exhaustion                                            | Web to host                                      | Size, time, depth, link, session and rate limits; container limits                                                                                                           | HTTP and TLS handling in the API process; WSL2 VM exhaustion                                                | Container limits: yes                                               |
| Validator resource exhaustion (oversized or adversarial input) | Model- or page-influenced URL to the API process | Input-size gate before parsing; fixed linear operations; step budget; timing tripwire (post-hoc detection only)                                                              | Work inside built-ins such as `new URL` is bounded only by the input cap; the tripwire cannot interrupt     | Only if a future validator needs unbounded work (terminable worker) |
| Fetcher compromise via hostile bytes                           | Network to API process                           | Bounded reads; no HTML parsing in the API process in 5b; identity encoding; no redirects off-origin                                                                          | The API process still handles hostile bytes (Node HTTP and TLS)                                             | Yes, if the owner wants it removed (M11)                            |
| Timeout leaves work running                                    | Runner to tool                                   | Backend kills the container; in-container timer; held slot; failed kill poisons                                                                                              | Cooperative cancellation (ADR-015)                                                                          | Yes (hard kill)                                                     |
| Orphaned container after a crash                               | Process to platform                              | Labels; startup sweep; self-destruct timer; orphan means `POISONED`                                                                                                          | Docker unavailable at startup                                                                               | Yes                                                                 |
| Audit leakage                                                  | System to logs                                   | Origin only; reason codes only                                                                                                                                               | Host names can carry data                                                                                   | No                                                                  |
| URL echo and retention                                         | System to owner client and storage               | No URL in any ordinary `browser.open` orchestrator outcome (M1c, not built); pending-row redaction (M1b, not built); permitted-surface list; canary test                     | Until M1b and M1c exist, the echo and indefinite retention are current behaviour (residual risks 15 and 16) |

## 15. Acceptance gate

Items marked **(M)** are manual evidence, because tests cannot prove them. The owner runs typecheck, lint, formatting, the full test suite and the build.

**Isolation (M)**

- [ ] From inside the container, probes cannot reach host loopback or the ULTRON API port, `host.docker.internal`, the WSL2 gateway, the LAN, `169.254.169.254`, the Docker socket or any host path.
- [ ] No ULTRON database, audit key, API token, environment secret or owner browser profile is visible.
- [ ] The container is non-root with no capabilities, `no-new-privileges`, a read-only root, bounded tmpfs, no mounts and no devices, and is pinned by image id.
- [ ] Chromium's sandbox state is documented and enabled; `--no-sandbox` is not used, including as a fallback.
- [ ] Docker TCP exposure is off, WSL2 uses default networking, and the VM has a memory and CPU cap.

**Navigation and SSRF**

- [ ] Table tests cover every denied host and range, alternative IP spellings, IPv4-mapped, NAT64, 6to4, Teredo and other transition forms (all denied, including ones that embed a public IPv4 address), addresses checked against the special-purpose registry snapshot, IDN, userinfo, fragments, whitespace, backslashes, control characters, the scheme and port pairs, the length cap, and unknown keys.
- [ ] Rebinding, mixed public and private answers, private redirects, cross-origin redirects, loops and the hop cap are blocked. No setting disables the address policy.

**Untrusted content**

- [ ] A hostile corpus (injection text, fake system tags, delimiter spoofing, bidirectional and tag characters, huge or deeply nested pages, malformed markup) produces only the bounded envelope with `untrusted: true`.
- [ ] Sandbox output that violates the schema or caps is rejected as an IPC failure.
- [ ] Content cannot change policy, class, tool or approval (negative tests).
- [ ] A static test fails if the orchestrator, the prompt builder or the LLM provider adapter imports, receives or passes on the browser envelope. The result is returned only on the approval response path.

**Downloads, forms and writes**

- [ ] Attachments and non-allowlisted types are rejected and nothing is written to disk.
- [ ] Only GET is ever emitted. `javascript:`, `data:`, `blob:` and `file:` are rejected.
- [ ] A static test fails if any module exposes click, type, evaluate or upload.

**Policy and approval**

- [ ] `browser.open` is RED. A changed URL invalidates an approval. Approval is exact-once.
- [ ] A validator denial creates no pending row and no approval request.
- [ ] Approval and execution use the same canonical arguments and fingerprint, end to end through the approval service; the validator is idempotent; a non-canonical claim is refused.

**Validator bounds**

These tests are written as acceptance requirements. They are not run as part of this design; the owner runs them at implementation time.

- [ ] The runner enforces the per-validator input-size limit before calling the validator, and an oversized argument is denied without being parsed.
- [ ] Adversarial maximum-input tests cover: a URL of exactly 2,048 characters and one of 2,049; maximum-length host labels and many labels; dense and repeated percent-encoding; long runs of dots, colons, brackets and slashes; very long query values and many parameters; maximum-length strings through every secret-pattern scan; IDN and mixed-script input; embedded control characters, backslashes and whitespace; IPv6 and IPv4-mapped forms and repeated alternative IP spellings at length extremes. Each input is accepted or denied deterministically within the step budget.
- [ ] A validator that exceeds the step budget, throws, or returns an invalid shape is denied, audited, and creates no pending row.
- [ ] The timing tripwire denies an over-budget call, and the code comments, tests and audit text describe it as post-hoc detection, not interruption.
- [ ] A review confirms the validator contains no recursion, backtracking patterns or unbounded loops.

**Cancellation and emergency stop**

- [ ] Timeout, cancellation and emergency stop each kill the container, and the session slot is held until teardown is confirmed.
- [ ] A failed kill, an IPC failure, an unknown outcome and an orphan each set `POISONED`, and the state survives a restart.
- [ ] (M) A real kill is demonstrated.

**Audit integrity**

- [ ] Chains of versions 1 to 4 verify, including mixed chains. Tampering with `origin`, `detailCode` or `originWithheld` is detected.
- [ ] No record contains a path, query, fragment, credential, cookie or page content, and an invalid origin (including a mismatched scheme and port pair) stops execution.
- [ ] Intent precedes execution and an unavailable audit trail means no execution.

**Resource limits**

- [ ] Body, time, text, link, session and rate limits are enforced and cannot be changed by the model.
- [ ] (M) Container memory, CPU and process limits and the self-destruct timer are demonstrated.

**Redirect handling (requirements; not written or run)**

- [ ] A call never makes more than six GET requests, and a sixth redirect response gives `redirect_limit` with no seventh request.
- [ ] Relative, scheme-relative, absolute, fragment-only, non-ASCII, over-long and non-HTTP `Location` values are handled as in section 6, with the five-step order and the four fixed codes.
- [ ] A fragment on a redirect target is scanned before it is removed and is never sent, stored, audited or returned. Input URLs still reject fragments.
- [ ] A change of scheme or port is blocked (OP-8), and an `https` to `http` redirect is blocked in every case.

**Hostname exposure (requirements; not written or run)**

- [ ] The canary matrix in section 11 passes for each flow (validator-denied, owner-rejected, expired, abandoned before execution, approved and executed, redirect-denied or admission-refused) and for the encoded and prefix variants.
- [ ] No ordinary orchestrator outcome for `browser.open` (a proposal, `approval_required`, `proposal_invalid`, `tool_blocked`, an executed or error outcome) carries the arguments or any part of the URL (M1c, if authorised). The owner-facing approval path still returns the canonical URL to the owner.
- [ ] Parse errors do not carry the input into any log, error or response.

**Origin withholding (requirements; not written or run)**

- [ ] Rules R1 to R4 hold for every event type, and verifier invariants 1 to 6 reject every contradictory row.
- [ ] A secret-bearing denial and an opaque host both produce a null origin with `originWithheld` = 1, and no other field contains the host. The opaque-host case is exercised against the `hostOpaque` predicate approved in OP-12.

**Retention (M1b, if authorised; requirements, not written or run)**

- [ ] Redaction follows the R(7) table, never touches `pending` or `executing` rows, keeps the row, status, timestamps and fingerprint, and leaves `interrupted` rows unredacted. A validator-denied call has no pending row; an owner-rejected row is redacted in the same statement as the status change.
- [ ] The at-most-once behaviour is unchanged, and approve still verifies the fingerprint on pending rows.
- [ ] The never-executed `failed` path is redacted immediately only when the implementation confirms that execution has not started.

**Admission and slots (requirements; not written or run)**

- [ ] Admission is atomic and fails closed; the quota survives a restart; a clock moving backwards is refused.
- [ ] The slot stays occupied until teardown is confirmed, and a poisoned supervisor refuses every admission.
- [ ] A refused admission is audited, does not count toward the quota, and is documented as having consumed the approval.
- [ ] Approval consumption and admission commit in one atomic transaction (OP-10): concurrent attempts on one approval admit at most once, a refused attempt still leaves the approval consumed, and a new attempt needs a fresh approval.

**Operational directions (requirements; not written or run)**

- [ ] The absolute 30 s deadline is split 18 s, 8 s and 4 s. Each phase is bounded by its sub-deadline through asynchronous abort of awaited operations (use an injected clock). A post-hoc timing tripwire is never counted as an interrupt of synchronous code. An overrun in teardown neither extends the deadline nor releases the slot.
- [ ] No automatic retry follows a renderer or browser failure or an `interrupted` execution, and a container is never reused.
- [ ] If Chromium cannot run with its own sandbox the capability stays disabled, and no code path adds `--no-sandbox`.
- [ ] An expired, consumed, altered or invalid approval is rejected, concurrent approvals of one row execute at most once, and viewing an approval never executes it.
- [ ] A failed or uncertain audit write, and exhausted audit storage, make the browser operation fail closed.
- [ ] Browser workers, page content and model output have no path to modify or delete audit records.
- [ ] Startup cleanup and lazy expiry run without a periodic timer.
- [ ] A secret-scanner error is a denial.

**Production gate**

- [ ] A closed gate leaves the tool unregistered and production injects no backend.
- [ ] (M) Both independent enablement gates (OP-6) are required: opening one alone leaves the tool unregistered.
- [ ] (M) A signed containment review exists, ADR-029 is accepted, and the owner has explicitly authorised enablement.
- [ ] (M) If the proposed fifth gate item is approved, the owner has recorded acceptance of residual risks 1 and 4 and the decision not to do M11.

## 16. Milestones

The order below starts with M0, an evidence-only feasibility spike that runs after Phase 5a approval and before any of M1 to M6 is implemented, because if Chromium's sandbox cannot run securely under Docker Desktop and WSL2, D2 and Option A must be revisited before the runner hook, fetcher or supervisor is built. After M0, the order is the safest decomposition found in this repository: the generic runner hook and the pure policy first (no network, no Docker), then audit, then the fetcher and sanitiser, then containment, then integration, then review, then the owner-controlled switch. Each milestone is a separate, reviewable change and needs the owner's go-ahead before it starts. No milestone may relax a security invariant to make implementation easier; if one cannot be met, the milestone stops and the owner decides.

### Before implementation (after Phase 5a approval)

#### M0 - Evidence-only feasibility spike

- **Purpose:** establish, before any implementation, whether Option A is feasible on the owner's platform. It records evidence, blockers and recommendations only.
- **Investigates:** whether Chromium's own sandbox runs securely under Docker Desktop and WSL2 with a reviewed seccomp profile, `--cap-drop ALL` and no `--no-sandbox` (OP-7); whether a pinned image (base by digest) and the CPU, memory, process and temporary-storage limits in section 9.1 are feasible; and whether a driver, the extraction path with JavaScript disabled, and the proposed parser and sanitiser are compatible (OD-3, OD-10, OD-11). It also shows what Chromium adds over `parse5` alone.
- **Not allowed:** no browser functionality, tool registration, runtime change, dependency added to the repository, migration or enablement. Throwaway spike material stays outside the repository unless the owner approves keeping it.
- **Output:** a written evidence report with the commands run, the versions observed, what passed, what failed, the blockers, and a recommendation.
- **Failure behaviour:** if the required sandbox cannot run securely, work stops and the owner revisits D2 and Option A before M1 to M6 begin. Unresolved critical prerequisites keep the browser capability disabled.
- **Depends on:** Phase 5a approval.
- **Owner approval:** required to start, and the owner reviews the report before M1 begins.
- **Residual risk:** spike evidence is point-in-time and is re-confirmed against the final image in M7 and in the M9 review.

### Phase 5a (precursor groundwork)

#### M1 - Runner pre-approval validator

- **Purpose:** add the generic trusted validator hook and canonical-argument replacement (section 7), with no browser logic.
- **Stage 1:** before writing code, read the existing suites that cover the runner, approvals, capability tokens, the pending store, the emergency stop and timeouts, and confirm section 7.1 still matches the code. Stop and report any difference.
- **Likely affected:** `tools/runner.ts`, `tools/index.ts` (wiring), a validator type, and new or extended runner and approval tests.
- **Invariants:** the validator runs after the schema and emergency-stop checks and before policy and `register()`; approval and execution use the same canonical arguments and fingerprint; tools without a validator are unchanged; the hook cannot be set by the model; the validator is structurally bounded (input-size gate before parsing, fixed linear operations, step budget) and no timer is relied on to interrupt it.
- **Depends on:** M0 completed and its report reviewed by the owner.
- **Failure behaviour:** a denial, a throw, an invalid result, a non-idempotent result or an over-budget call (tripwire) blocks the call with an audit event and no pending row.
- **Acceptance:** denial creates no pending row; order is schema, stop, validator, policy; a throwing validator fails closed; `register`, `isApproved`, `consume`, the token and the implementation all see the canonical invocation; end to end through the approval service the stored row, the grant key and the executed arguments match; a non-canonical claim is refused; a rule change between registration and approval fails closed; existing suites pass unchanged; oversized arguments are denied by the runner's size gate before the validator runs; the adversarial maximum-input tests in section 15 exist; the tripwire is tested and described as post-hoc detection.
- **Rollback:** revert the change. No persisted format changes while no tool has a validator.
- **Owner approval:** required, because it modifies the runner.
- **Scope note (Proposed — pending owner approval, OD-16):** introducing the shared sensitive-arguments property here, next to the validator hook, as an optional `ToolDefinition` field consumed by trusted code only, would change the scope of M1. M1b and M1c would consume it. This is separate from the recorded URL-exposure direction, which does not depend on where the mechanism is introduced.
- **Residual risk:** a validator bug is a policy bug; mitigated by purity, idempotence enforcement, structural bounds and tests. The tripwire detects an over-budget call only after it has run.

#### M1b - Pending-store URL redaction (separately scoped; not authorised)

- **Purpose:** implement the R(7) retention rule in section 11.
- **Likely affected (unverified at the current HEAD):** `tools/pending-store.ts`, its SQL statements, the approval view and their tests.
- **Prerequisite:** verify at the current HEAD that an `interrupted` row is never resumed or re-executed (OD-18); decide `secure_delete` (OD-17) and the redaction trigger (OD-19).
- **Invariants:** the row, status, timestamps and fingerprint are preserved; rows are never deleted; `pending` and `executing` rows are never redacted; the placeholder is a plain JSON object; the never-executed `failed` path is redacted immediately only when execution is confirmed not to have started.
- **Depends on:** a selection mechanism for sensitive arguments (OD-16; recommended: a single trusted per-tool property introduced in M1, pending owner approval).
- **Acceptance:** the Retention group in section 15 (requirements, not written or run).
- **Owner approval:** explicit authorisation is required, because it modifies the pending store and approval area. This document does not grant it.
- **Residual risk:** logical redaction only; `interrupted` rows stay unredacted until verified.

#### M1c - Orchestrator response minimisation (separately scoped; not authorised)

- **Purpose:** implement section 7.4: no ordinary orchestrator outcome for `browser.open` carries the arguments or any part of the URL.
- **Likely affected (unverified at the current HEAD):** `orchestrator/orchestrator.ts`, the response contracts (an additive indicator field; provisional name `argumentsRedacted`, final name and type unresolved, OD-21) and their tests.
- **Invariants:** no new model call; fixed codes only; the model cannot set the property.
- **Depends on:** a selection mechanism for sensitive arguments (OD-16; recommended: a single trusted per-tool property introduced in M1, pending owner approval).
- **Acceptance:** the Hostname exposure group in section 15 (requirements, not written or run).
- **Owner approval:** explicit authorisation is required, because it modifies the orchestrator and contracts. This document does not grant it.
- **Residual risk:** until it is built, the echo remains (residual risk 16).

#### M2 - Pure URL and SSRF policy

- **Purpose:** the canonicaliser, host and address classifier, redirect-origin rule, secret-URL classifier and constants (section 6). No I/O.
- **Likely affected:** new `browser/url-policy` and secret-URL modules and their table tests. The existing `security/network.ts` helpers are for the loopback API boundary and are not reused for public-address classification.
- **Invariants:** deterministic; any internal error is a denial; no output ever contains the input's secret-looking parts.
- **Depends on:** M0 completed and reviewed. M1 later consumes it.
- **Failure behaviour:** deny with a closed reason code.
- **Acceptance:** all navigation and SSRF items in section 15; idempotence (`canonical(canonical(x)) == canonical(x)`); every denied range has a test; secret deny and warn lists have fixtures the owner reviews; the adversarial maximum-input tests in section 15 cover every scanner in the module.
- **Rollback:** revert; nothing persisted.
- **Owner approval:** the registry snapshot and denied-range fixture lists, and the secret lists.
- **Residual risk:** parser differentials and heuristic secret detection.

#### M3 - Audit v4 safe origin

- **Purpose:** payload v4 with `origin`, `originWithheld` and `detailCode`, and the `browser_supervisor` actor (section 11).
- **Likely affected:** `tools/audit.ts`, `tools/audit-sqlite.ts`, the migration list, the actor list in the contracts, and the audit integrity, evolution, intent and SQLite tests.
- **Invariants:** v1 to v3 rows verify unchanged; the v4 hash covers all new fields; append-only protection is intact; an invalid origin is refused.
- **Depends on:** M0 completed and reviewed; it should land before M4 so fetch events carry an origin.
- **Prerequisite (evidence):** review the existing audit producers and verifiers, the writer's durability and the storage-exhaustion behaviour at the current HEAD (OD-23), and the detail-code compatibility, before the redirect codes are finalised.
- **Failure behaviour:** an origin that fails validation stops execution (fail closed).
- **Acceptance:** mixed v1 to v4 chains verify; tampering with any new field is detected; the verifier invariants in section 11 hold; origins with a path, query, fragment, userinfo or whitespace, and `http` with 443 or `https` with 80, are refused by both the writer and the verifier; existing audit suites pass unchanged.
- **Rollback:** emission can be switched off, but once any v4 row exists the verifier must keep v4 support permanently. Reverting the verifier would make the chain unverifiable. This is forward-only by nature.
- **Owner approval:** required for the migration, the hash layout and the new actor.
- **Residual risk:** host names can carry data (bounded at 255 characters).

#### M4 - Controlled pinned-IP fetcher

- **Purpose:** a bounded HTTP(S) GET client that implements section 6's resolution, pinning, redirect and body rules.
- **Likely affected:** new `browser/fetcher` module and tests using an injected transport. Built on `node:https` and `node:http` with a custom `lookup`; no new dependency is expected.
- **Invariants:** every resolved address is checked; the checked address is the connected address; every hop is revalidated; TLS verification is always on; no parameter, environment variable or option disables the address policy.
- **Depends on:** M2 (M3 for events).
- **Failure behaviour:** every error maps to a closed code; no partial content; no retries; the connection is destroyed on abort.
- **Acceptance:** fetcher items in section 15; mid-stream body cap; idle and overall timeouts; abort on signal; also confirm that no other component (task storage, logging) persists the tool result.
- **Rollback:** revert; the fetcher is unreachable from production.
- **Owner approval:** the dependency-free design and the 5a residual-risk statement.
- **Residual risk:** hostile bytes are handled in the API process (HTTP and TLS); VPN routing; real-socket behaviour is verified manually because tests cannot dial private addresses by design.

#### M5 - Parser, sanitiser and result envelope

- **Purpose:** HTML to text, title and link candidates, and `UntrustedWebContentV1` (section 8).
- **Likely affected:** new sanitiser and envelope modules, additive contract types, the dependency manifest and lockfile (after approval), and a hostile-page fixture corpus.
- **Parser evaluation (`parse5` proposed, not installed):** check maintenance and release history, its own dependency count, its licence, how it handles very deep or very wide input, and whether it can run with scripting treated as disabled. The owner approves the exact package and version.
- **Invariants:** no regex or handwritten HTML parsing; deterministic output; the raw page never leaves the module.
- **Depends on:** M2.
- **Failure behaviour:** any parser error or limit breach is `sanitize_failed`; there is no raw fallback.
- **Acceptance:** hostile corpus and caps in section 15; depth and size limits tested; output identical across runs; sanitiser reachable from the container build (OD-11).
- **Rollback:** remove the dependency and modules; nothing persisted.
- **Owner approval:** required for the dependency and the contract additions.
- **Residual risk:** parser denial of service in 5a; hiding by external CSS is undetectable.

### Phase 5b (mandatory for Phase 5 completion)

#### M6 - Sandbox protocol, supervisor and persistent poison model

- **Purpose:** the framing protocol, the container lifecycle controller, the persistent `POISONED` state, startup reconciliation, emergency-stop integration, and the 5-session and 100-per-hour admission limits.
- **Likely affected:** new supervisor and protocol modules behind a `DockerExecutor` interface (tests use a fake), a state table in the existing pending database (a migration), startup wiring, a new owner-authenticated reconcile route, and tests.
- **Invariants:** Docker command lines come only from constants and a validated session id; no shell; scrubbed environment; fixed executable and pinned daemon endpoint; sandbox output is untrusted; the slot is released only after confirmed teardown; `POISONED` survives restart and is cleared only by trusted-operator recovery with a durable recovery audit event.
- **Depends on:** M3, M4, M5.
- **Failure behaviour:** section 12. Every uncertain state ends `POISONED`.
- **Acceptance:** lifecycle, kill, poison, orphan sweep, emergency stop, admission limits and counter persistence (OD-8) all tested with the fake executor; argument-list test proves no mounts, devices, privileges, ports or secrets.
- **Unresolved:** the transaction mechanism for atomic admission (OD-15), the source of the counters (OD-8) and where approval consumption is coordinated with admission (OD-25). None is decided here.
- **Rollback:** disable the supervisor; keep the state table and honour a stored `POISONED` value if re-enabled.
- **Owner approval:** migration, poison semantics, reconcile route, OD-6, OD-7, OD-8.
- **Residual risk:** the API process holds Docker control.

#### M7 - Pinned container image and Chromium configuration

- **Purpose:** the image, the in-container renderer and the exact container flags (section 9.1).
- **Likely affected:** a new package for the in-container program, a Dockerfile and image build notes (created in this milestone, not before), and the driver dependency (Playwright or a raw DevTools client, OD-3). The driver is not a dependency of the API process.
- **Spike re-confirmation (must pass before the rest):** repeat the M0 evidence against the pinned image and final configuration. Show that extraction works with JavaScript disabled and without running page-world code, that no request leaves the renderer, and that Chromium's own sandbox runs under the chosen seccomp profile and `--cap-drop ALL`. Also show what Chromium adds over `parse5` alone. If Chromium adds little, report that to the owner (D1 still requires Chromium for completion, so this is the owner's call).
- **Invariants:** the image is pinned (base by digest, local image id checked by the supervisor); `--no-sandbox` is prohibited, including as a fallback; JavaScript off and request blocking each have two independent layers.
- **Depends on:** M6.
- **Failure behaviour:** any renderer error exits non-zero with no output; the supervisor treats it as a failure and confirms teardown.
- **Acceptance:** section 9.1 table; hostile-page tests run inside the image; no outbound request is observed.
- **Rollback:** do not load the image; the supervisor reports `UNAVAILABLE`.
- **Owner approval:** base image, driver, seccomp profile, resource values (OD-3, OD-4, OD-10).
- **Residual risk:** Chromium and kernel vulnerabilities; image staleness.

#### M8 - `browser.open` integration (disabled by default)

- **Purpose:** the tool definition (RED, `timeoutMs` 30,000 with the 18 s, 8 s and 4 s phase split, OP-2), its implementation (fetch, sandbox, re-validation, teardown), its admission step (committed with approval consumption, OP-10; placement OD-25) and the closed gate, injected like the memory service so production wires nothing.
- **Likely affected:** the tool module, `tools/index.ts` and `app.ts` dependency wiring, and end-to-end tests with the fake executor.
- **Invariants:** closed gate means unregistered and unconstructed; the tool is not importable from outside its module (an acceptance test is required during implementation; none exists or has been run).
- **Depends on:** M1 to M7. The `interrupted` verification (OD-18) must be recorded before M8. M1b and M1c are included only if the owner authorises them.
- **Failure behaviour:** gate closed, self-check failure or `POISONED` leaves the tool unavailable and says so safely.
- **Acceptance:** RED class; approval before execution; cancellation, timeout, emergency stop and audit-unavailable paths; closed-gate test; the result is returned only on the approval response path, and an acceptance test must show that the orchestrator, prompt builder and LLM provider never receive it (required during implementation; not yet written or run).
- **Rollback:** leave the gate closed.
- **Owner approval:** the wiring and OD-9.
- **Residual risk:** wiring mistakes, to be guarded by the required closed-gate test (not yet written or run).

#### M9 - Manual containment and security review

- **Purpose:** produce the evidence behind every (M) item in section 15.
- **Likely affected:** a review document and a probe script. No runtime change.
- **Review covers:** the 14 containment properties, the probes listed in section 15, Docker Desktop and WSL2 settings, image provenance, and a walk-through of the threat model.
- **Depends on:** M7, M8.
- **Failure behaviour:** any failed probe blocks enablement; the finding is fixed and the review repeats.
- **Acceptance:** a written review with evidence, signed by the owner.
- **Rollback:** not applicable.
- **Owner approval:** the owner signs it.
- **Residual risk:** the evidence is a point in time. Any Docker Desktop, WSL2, image or Chromium update needs a re-review.

#### M10 - Owner-controlled enablement

- **Purpose:** open the gate. This is the only step that makes `browser.open` available.
- **Preconditions:** the four conditions in section 13.
- **Likely affected:** the enablement change (configuration and the review constant), and documentation updates that mark ADR-029 accepted.
- **Invariants:** the owner performs it; nothing automated, no model and no API route can do it.
- **Failure behaviour:** a failed self-check at startup leaves the tool unregistered.
- **Acceptance:** startup self-checks pass and the first approved call behaves as in section 15.
- **Rollback:** close the gate; the tool is unregistered at the next start. A persistent `POISONED` state is kept.
- **Owner approval:** this is the owner's decision.

#### M11 - Optional fetcher isolation (not required for Phase 5)

- **Purpose:** remove the residual risk that the fetcher handles hostile bytes in the API process, by running it in its own sandbox with controlled egress.
- **Note:** this reintroduces a networked _fetcher_ sandbox, not a networked renderer (the renderer stays offline, D2). It needs its own ADR, since it needs controlled egress (an internal network and a policy proxy, or an equivalent) and proof that the container cannot reach host loopback, the LAN or metadata. An intermediate option, M11a, would run the fetcher in a process separate from the one that controls Docker; its strength on Windows is unverified.
- **Depends on:** M9 completed.
- **Owner approval:** a separate decision.

## 17. Residual risks

1. The fetcher handles hostile bytes (HTTP and TLS) in the API process (Option A). Parsing is moved out in 5b, but the network client stays in-process until M11.
2. External CSS and every other subresource are unavailable to the offline renderer, so rendering is less faithful and text hidden by external CSS cannot be detected.
3. Approved-URL exfiltration through the path, query or subdomain cannot be prevented. The controls are exact approval, full-URL display, the D9 lists and the rate limit.
4. The API process holds Docker control. Its compromise is host-adjacent.
5. A shared-kernel container is weaker than a VM. Kernel, runtime, WSL2, Docker Desktop and Chromium vulnerabilities remain possible.
6. Secret detection is heuristic.
7. Cooperative cancellation (ADR-015) lets the runner report `timed_out` before teardown is confirmed.
8. Containment evidence is point-in-time and platform updates invalidate it.
9. Lookalike and internationalised addresses can mislead an owner who does not read the approval carefully.
10. A VPN or unusual routing can make "public" addresses reach internal resources.
11. Whether other components persist or log `ToolResult.data` is not yet verified (checked in M4).
12. A dashboard that rendered results as HTML or links as clickable would turn untrusted data into a risk.
13. The validator timing tripwire detects an over-budget call only after it has run and cannot interrupt one. Safety rests on the input-size gate and fixed linear operations.
14. An owner who pastes page text into a chat request turns untrusted text into user input. The dashboard must label results as untrusted plain text; pasting is the owner's act and outside this design.
15. Pending-row URL retention is bounded only after M1b is authorised and built. Until then a `browser.open` URL persists in `pending_invocations.arguments_json` indefinitely. Afterwards it persists while a row is `pending` or `executing`, indefinitely for `interrupted` rows until their behaviour is verified, and up to 7 days after completion otherwise.
16. Until M1c is authorised and built, the orchestrator echoes the arguments the model proposed in every outcome, including blocked ones.
17. Redaction is logical, not secure deletion. Old text may remain in freed database pages, journals and backups.
18. A refused admission consumes the one-time approval, so the owner must propose and approve again.
19. The audit verifier checks structural consistency of `origin` and `originWithheld`. It cannot prove that a host was classified correctly.
20. Audit durability, integrity, recovery and the authorisation roles are unverified at the current HEAD (OD-23). Until they are verified, the audit-failure and storage-exhaustion handling in OP-11 is design only.
21. The recorded requirement to coordinate approval consumption atomically with admission (OP-10) has no specified design. Until it is designed, authorised and built, the Phase 4 archive claim path, which has no admission step, would not meet it.
22. At HEAD `d461b4d`, an outcome-audit failure after a tool has run is not classified as an unknown outcome: the audit may record `failed` for a call that succeeded, or leave the intent unresolved, and the pending row becomes `failed` (B-02).
23. The single-process assumption is not enforced. A second API process on the same database would mark a live process's executing rows `interrupted` (B-03).

## 18. Deferred capabilities

Authenticated browsing; account actions; OAuth; password-manager use; form submission; uploads and downloads; browser writes; JavaScript execution (separate ADR); clicks, typing, scrolling and element interaction; evaluation; screenshots or vision to the model; persistent profiles or cookies; domain allowlists and auto-approval; subresource loading and a networked renderer; WebSockets; extensions; PDF and Office parsing; parallel use beyond the 5-session limit; delivery of browser results to a model as data, and any model-proposed action after reading web content (D8, D13; future ADR-030), with provenance tracking; arbitrary computer control; terminal access; unrestricted network access; background or autonomous browsing; remote browser control; fetcher isolation (M11).
