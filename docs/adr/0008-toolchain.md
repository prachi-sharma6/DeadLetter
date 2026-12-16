# 0008: Toolchain and runtime choices

- **Node 24 LTS** in CI and production (`.nvmrc`); local development also works on 26.
- **npm workspaces**; install scripts are an explicit allowlist (`allowScripts` in `package.json`).
- **TypeScript 5.9**, strict with `noUncheckedIndexedAccess` and `verbatimModuleSyntax`; `tsc -b` over project references.
- **Express 5** (native async error handling), **Zod 4** for all boundary validation, **Pino** structured logs.
- **Prisma 7** with the `prisma-client` generator (no native query engine) and the `@prisma/adapter-pg` driver adapter. The client is generated into `packages/db/src/generated` (git-ignored); the connection URL lives in `packages/db/prisma.config.ts`. Chosen over 6.x because 6.x pulls dependencies with high-severity advisories and its native engine DLL causes file locks on Windows.
- **Security override:** Prisma pins `effect@3.20.0` (ReDoS advisory GHSA-7589-6fvf-x4pw). Root `overrides` forces `effect@3.22.5` (same major). Remove the override once Prisma ships a patched pin.
- **Security override (2026-12-15):** Prisma's CLI reaches `cross-spawn@7.0.6` (via `@prisma/dev` → `foreground-child`), affected by three Windows command-injection advisories (GHSA-ghv9-86vm-4v8m, GHSA-m6qr-m48x-3xhh, GHSA-w3gc-668g-rf8f). Root `overrides` forces the fixed `cross-spawn@7.1.2` (same major). Remove once Prisma updates its dependency.
- **Security override (2026-12-16):** BullMQ pins `semver@7.8.5` (ReDoS in range parsing, GHSA-rfgr-cjwv-66j6, moderate). Root `overrides` forces the patched `semver@7.8.6` (patch release). Remove once BullMQ updates its pin.
- **tsup 9** compiles API and worker; workspace packages are bundled, npm packages stay external. Production never runs `tsx`.
- **React 19 + Vite 7 + Tailwind 4** for the web app, served by the API from the same origin.
- **ESLint 10** (type-aware), **Prettier**, **husky + lint-staged + commitlint**.
- **Vitest 5**: `unit` project (no services) and `integration` project (real Postgres + Redis). Integration files share one database, so `fileParallelism: false` runs them one at a time, each in a fresh process.
- **Dev tooling advisories (2026-12-16):** fixed by upgrading, with no new override. Vitest 3 → 5 removes the vulnerable `tinypool`, `@vitest/mocker` and `test-exclude` (`glob`, `minimatch`). tsup 8 → 9 moves esbuild from 0.27.7 to 0.28.2 (GHSA-g7r4-m6w7-qqqr, low: file read through esbuild's dev server on Windows, which we never run). tsup 8 only allows esbuild `^0.27.0`, where the only unaffected versions are older than 0.27.3. ESLint's `minimatch` is patched in the lockfile.
