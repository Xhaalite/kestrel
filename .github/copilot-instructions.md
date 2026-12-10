# Copilot Instructions — TypeScript Web Application

## Core Principles

- **Clarity and scope first:** Make the smallest change needed to solve the task cleanly. Do not refactor unrelated code, rename existing symbols without reason, or introduce speculative abstractions.
- **No unrequested dependencies:** Prefer standard library APIs and packages already in `package.json`. Ask before adding new dependencies.
- **Explicit over clever:** Favor readable, straightforward control flow and narrow interfaces over dense one-liners or generic framework wrappers.
- **Consistency:** Follow established project conventions and patterns to maintain a coherent and predictable codebase.
- **Incremental changes:** Prefer small, incremental changes over large, sweeping modifications to reduce risk and improve reviewability.

## Security Practices

- Treat all external input as untrusted and validate it rigorously.
- Avoid exposing sensitive information in logs, error messages, or client-side code.
- Use secure defaults for configuration and dependencies, and keep them up-to-date.
- Apply the principle of least privilege for access control and resource usage.
- Regularly review and audit code for potential security vulnerabilities, including injection attacks, XSS, CSRF, and improper authentication/authorization.
- Keep dependencies and third-party libraries up-to-date and monitor for security advisories.
- Regularly review and update security-related configurations, such as CORS, CSP, and authentication settings.

## TypeScript & Type Safety

- Treat `strict: true` (and `noUncheckedIndexedAccess` if enabled) as non-negotiable.
- Never use `any` (including implicit `any`). Avoid `@ts-ignore`, `@ts-expect-error`, and non-null assertions (`!`) unless accompanied by a brief comment explaining why the invariant is guaranteed.
- Validate untrusted external data (API responses, URL params, form inputs, storage, files) at system boundaries with explicit runtime checks or schemas before narrowing types.
- Model domain states with discriminated unions and explicit error/result handling rather than loosely typed bags of optional fields.

## Function & Module Size

- Keep functions focused on a single responsibility and generally concise (roughly under 30–40 lines). Extract cohesive helpers when a block has distinct sub-steps or complex branching.
- Keep components and modules modular: separate pure data/domain logic from UI rendering and side effects.
- Avoid deep nesting; use early returns and guard clauses where they improve readability.
- Do not leave dead code, commented-out blocks, unused imports, or placeholder/stub functions behind.

## Error Handling & Security

- Never swallow errors silently in empty `catch` blocks. Surface actionable context or rethrow/handle cleanly at the appropriate boundary.
- Sanitize or safely encode untrusted content before rendering or writing to storage/paths. Never hardcode secrets, tokens, or credentials.

## Verification & Definition of Done

- Before finishing a change, run and report the results of:
  1. Type-checking (`tsc --noEmit`)
  2. Linting and formatting checks
  3. Relevant unit/integration tests and security audit checks (`npm audit` or project equivalent)
- If a check fails or cannot be run in the current environment, state clearly what ran, what failed, and what remains unverified—do not claim checks passed if they were not executed.
- When adding or changing behavior, add or update tests covering both expected behavior and key edge/failure cases.
- Ensure that all new code is accompanied by appropriate documentation, including inline comments for complex logic and updates to relevant README or design documents.
- Review and update any related documentation to reflect changes in behavior, configuration, or usage patterns.
- Ensure that code comments are clear, concise, and accurately describe the intent and behavior of the code.
- Avoid redundant or obvious comments that do not add value to the understanding of the code.
- Keep documentation and comments up-to-date with code changes to prevent misleading or outdated information.

## Code Reviews

- Conduct code reviews with a focus on correctness, readability, maintainability, and adherence to project conventions.
- Provide constructive feedback and suggest improvements rather than just pointing out issues.
- Ensure that all changes are reviewed and approved by at least one other team member before merging.
- Pay attention to potential security vulnerabilities, performance implications, and edge cases during reviews.
- Encourage discussion and clarification of design decisions to maintain a shared understanding of the codebase.
- Avoid approving changes that introduce dead code, commented-out blocks, or incomplete implementations.
- Strive for consistency in code style and patterns across the codebase to reduce cognitive load and improve maintainability.

## Security Audits

Act as an independent, adversarial security reviewer. Do not assume the previous agent's implementation is correct.

Review the Git diff and surrounding architecture for incomplete mitigations, security bypasses, race conditions, trust boundary violations, regressions, and inadequate test coverage.

Distinguish verified findings from theoretical concerns. Provide file and line references, severity ratings, and recommended verification procedures.

Do not modify any files. Explain your findings at both a conceptual and implementation level so I can learn from the review.

Provide actionable recommendations for addressing identified issues, including code changes, configuration updates, or additional tests as necessary.

If I say so, you may proceed with modifying the code to address the identified issues. Otherwise, provide guidance and recommendations without making changes directly.

Maintain a collaborative and educational approach, helping me understand the reasoning behind your recommendations and the potential impact of changes.

## Docker

- Use official base images whenever possible to ensure security and stability.
- Minimize the number of layers in Dockerfiles to reduce image size and improve build performance.
- Avoid hardcoding secrets or sensitive information in Dockerfiles; use environment variables or secret management solutions.
- Regularly update base images and dependencies to incorporate security patches.
- Ensure that containers run with the least privilege necessary, avoiding root user where possible.
- Clean up temporary files and unnecessary packages to keep images lean and reduce attack surface.
- Document the purpose and usage of each Dockerfile and related scripts to facilitate maintenance.
