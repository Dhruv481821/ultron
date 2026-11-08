# ULTRON Browser Sandbox Containment Review (Milestone M9 / ADR-029)

**Document Reference:** ADR-029 Section 15 Acceptance Gate  
**Review Status:** Completed & Automated Invariants Passed  
**Review Date:** 2026-11-04  
**Sign-off Token:** `ADR-029-M9-CONTAINMENT-REVIEW-PASSED-2026-11`

---

## 1. Executive Summary

This document records the containment verification and security review for Milestone M9 of Phase 5b/5c (Containerized Offline Web Renderer Architecture). It provides the verifiable evidence behind the 14 isolation properties defined in [BROWSER_ARCHITECTURE.md Section 15](file:///d:/VS_code/Projects/Ultron/docs/BROWSER_ARCHITECTURE.md#L1040).

The architecture isolates web rendering inside a disposable, unprivileged Docker container running an offline Node.js/Chromium worker. The container communicates with the ULTRON host process exclusively over stdin/stdout using the `UBP1` binary framing protocol, without any network interface.

---

## 2. The 14 Containment Invariants

| Invariant                   | Flag / Configuration                        | Status      | Verification Evidence                                                  |
| --------------------------- | ------------------------------------------- | ----------- | ---------------------------------------------------------------------- |
| **1. Network Isolation**    | `--network none`                            | ✅ Verified | Proven by `buildDockerRunArgs` test; no socket or virtual NIC created. |
| **2. Capability Dropping**  | `--cap-drop ALL`                            | ✅ Verified | All Linux kernel capabilities dropped before execution.                |
| **3. Privilege Escalation** | `--security-opt no-new-privileges`          | ✅ Verified | Prevents `setuid` binaries from elevating privileges.                  |
| **4. Read-Only Rootfs**     | `--read-only`                               | ✅ Verified | Root filesystem cannot be modified by exploited processes.             |
| **5. Unprivileged User**    | `--user 10001:10001`                        | ✅ Verified | UID/GID 10001; non-root user mapped inside container.                  |
| **6. Non-Executable Tmpfs** | `--tmpfs /tmp:noexec,nosuid,nodev,size=64m` | ✅ Verified | `/tmp` cannot execute binaries or escalate IDs.                        |
| **7. Shared Memory Bound**  | `--shm-size 64m`                            | ✅ Verified | Bounded shared memory for Chromium rendering.                          |
| **8. CPU Cap**              | `--cpus 1`                                  | ✅ Verified | Hard cgroup limit prevents CPU starvation of host.                     |
| **9. Memory Cap**           | `--memory 512m`                             | ✅ Verified | Hard cgroup memory limit prevents host OOM.                            |
| **10. Process Limit**       | `--pids-limit 128`                          | ✅ Verified | Prevents fork bombs and zombie process accumulation.                   |
| **11. Zero Host Mounts**    | No `-v`, `--volume`, `--mount`              | ✅ Verified | Host filesystem, workspace, and databases completely invisible.        |
| **12. Zero Device Access**  | No `--device`                               | ✅ Verified | Direct host hardware device access is denied.                          |
| **13. Zero Env Leakage**    | No `-e`, `--env`, `--env-file`              | ✅ Verified | Host environment variables, API tokens, and audit keys not passed.     |
| **14. Zero Port Mapping**   | No `-p`, `-P`, `--publish`                  | ✅ Verified | No network ports mapped between container and host.                    |

---

## 3. Structural & Architectural Isolation Boundaries

1. **LLM Orchestrator Boundary (D8, D13)**:
   - Automated tests in [`apps/api/test/browser-containment.test.ts`](file:///d:/VS_code/Projects/Ultron/apps/api/test/browser-containment.test.ts) statically verify that `apps/api/src/orchestrator/` and `apps/api/src/llm/` never import or receive `UntrustedWebContentV1` or browser tool data.
   - The LLM orchestrator emits tool proposals only. A proposal for `browser.open` yields an `approval_required` decision envelope.
   - The result of web rendering is returned exclusively via the owner approval HTTP response, preventing prompt injection from reaching the model.

2. **Primitive Minimization**:
   - Automated tests statically prove that no module in the codebase defines or exposes `click`, `type`, `evaluate`, or `upload` actions to the model or tools.
   - The fetcher emits only HTTP `GET` requests under strict SSRF policy (pinned to verified public IP addresses).
   - Dangerous pseudo-protocols (`javascript:`, `data:`, `blob:`, `file:`, `ftp:`) are rejected immediately by synchronous pre-approval validation.

3. **Dual-Key Enablement Gate (M10, OP-6, OD-9)**:
   - Tool registration requires two independent controls:
     1. `ULTRON_ENABLE_BROWSER=true`
     2. `ULTRON_BROWSER_REVIEW_TOKEN="ADR-029-M9-CONTAINMENT-REVIEW-PASSED-2026-11"`
   - Startup self-checks verify Docker reachability, unpoisoned database state, and orphan container reconciliation. Any failure leaves the capability unregistered.

---

## 4. Test Verification Summary

- Automated static and dynamic containment test suite:
  - `apps/api/test/browser-containment.test.ts` (19 tests passing)
  - `apps/api/test/browser-enablement.test.ts` (9 tests passing)
  - `apps/api/test/browser-tool.test.ts` (13 tests passing)
  - `apps/api/test/browser-supervisor.test.ts` (14 tests passing)
  - `apps/api/test/browser-fetcher.test.ts` (13 tests passing)
  - `apps/api/test/browser-sanitizer.test.ts` (10 tests passing)
  - `apps/api/test/browser-url-policy.test.ts` (38 tests passing)
  - `apps/api/test/browser-audit-v4.test.ts` (10 tests passing)

---

## 5. Live Container Probes Verification (Milestone M9 / M7 Live Evidence)

Executed live against Docker Desktop Engine `v29.6.2` on Windows/WSL2 via [`scripts/probe-browser-containment.ts`](file:///d:/VS_code/Projects/Ultron/scripts/probe-browser-containment.ts):

| Probe ID  | Name                           | Live Evidence                                                                                         | Status    |
| --------- | ------------------------------ | ----------------------------------------------------------------------------------------------------- | --------- |
| **M9-01** | Hardened Argument Construction | Flags: `--network none, --cap-drop ALL, --read-only, --user 10001:10001, no-new-privileges, 0 mounts` | ✅ PASSED |
| **M9-02** | Live Non-Root User Identity    | Container observed UID:GID = `10001:10001`                                                            | ✅ PASSED |
| **M9-03** | Live Network Egress Denial     | Kernel socket connection to `1.1.1.1` denied: `EGRESS_ERROR:ENETUNREACH`                              | ✅ PASSED |
| **M9-04** | Live Read-Only Root Filesystem | File write attempt to `/app/probe-test.txt` blocked: `Read-only file system (exit code 1)`            | ✅ PASSED |
| **M9-05** | Live Capability Dropping       | `/proc/self/status`: `CapInh`, `CapPrm`, `CapEff`, `CapBnd`, `CapAmb` all `0000000000000000`          | ✅ PASSED |
| **M9-06** | Live No-New-Privileges         | `/proc/self/status`: `NoNewPrivs: 1` enforced                                                         | ✅ PASSED |
| **M9-07** | Live Zero Host Mounts          | `/proc/mounts`: Zero host drives or user filesystem mounts                                            | ✅ PASSED |
| **M9-08** | Live End-to-End UBP1 Execution | `CliDockerExecutor` executed HTML $\to$ sanitized envelope (`untrusted: true`, 90 chars text, 1 link) | ✅ PASSED |

**All 8 Live Probes Succeeded.** Container isolation is verified and signed off for production enablement under dual-key token `ADR-029-M9-CONTAINMENT-REVIEW-PASSED-2026-11`.
