# Publishing `@deadletter/sdk` to npm

Releases are published by GitHub Actions (`.github/workflows/release-sdk.yml`) when you push a tag such as
`sdk-v1.0.0`. The workflow runs the SDK tests, builds it, checks the package contents and publishes with npm
provenance, which links the package to the exact commit that built it. You never publish from your own machine.

## One-time setup (about 10 minutes, no card needed)

1. **Create an npm account** at https://www.npmjs.com/signup and turn on two-factor authentication
   (Account → Two-Factor Authentication).
2. **Create the `deadletter` organization**, which owns the `@deadletter/...` name:
   https://www.npmjs.com/org/create → name `deadletter` → choose the **free** plan (unlimited public packages).
   If the name is taken, pick another (e.g. `deadletter-hq`). Then rename the package in `packages/sdk/package.json`
   (and in the docs and example) to `@<your-org>/sdk`.
3. **Create a publish token:** avatar → **Access Tokens** → **Generate New Token** → **Granular Access Token**.
   - Name: `github-actions-deadletter-sdk`
   - Expiration: 365 days (set a reminder to rotate it)
   - Packages and scopes: **Read and write**, limited to the `deadletter` organization
   - Copy the token. It is shown once. Do not paste it anywhere except the next step.
4. **Store it in GitHub:** repository → **Settings** → **Secrets and variables** → **Actions** →
   **New repository secret** → name `NPM_TOKEN`, value: the token.
5. **Confirm the license.** The SDK is marked MIT (`packages/sdk/LICENSE`). Change it before the first release if you
   want a different one, because a published version cannot be relicensed.

## Releasing a version

1. Update `packages/sdk/CHANGELOG.md`: rename `(unreleased)` to today's date.
2. Bump `version` in `packages/sdk/package.json` and `SDK_VERSION` in `packages/sdk/src/client.ts` to the same value:
   - patch (1.0.1): a fix
   - minor (1.1.0): a new feature, backwards compatible
   - major (2.0.0): a breaking change
3. Commit and push to `main`, and wait for CI to pass.
4. Tag and push the tag:

   ```powershell
   git tag sdk-v1.0.0
   ```

   ```powershell
   git push origin sdk-v1.0.0
   ```

5. Watch **Actions → Release SDK**. When it is green, the package is live:
   https://www.npmjs.com/package/@deadletter/sdk. The workflow fails without publishing if the tag does not match
   `package.json` or if tests fail.

## If something goes wrong

- **`E403` / `E404` on publish:** the token lacks write access to the organization, or the organization name differs
  from the package scope.
- **`ENEEDAUTH`:** the workflow got no token: the repository secret `NPM_TOKEN` is missing or misnamed (check
  Settings → Secrets and variables → Actions → **Repository secrets**).
- **Only `0.0.0-stage` shows on npm right after publishing:** npm is still processing the upload. The real version
  appeared within a few minutes for 1.1.0; nothing to do unless it is still missing after an hour.
- **Token expiry:** npm publish tokens last at most 90 days (7 by default), and tokens that bypass 2FA are being phased
  out. Before the next release, create a new token or switch the workflow to npm trusted publishing.
- **`EOTP`:** you used a classic token that requires 2FA codes. Use a granular or automation token.
- **A bad version went out:** within 72 hours, `npm unpublish @deadletter/sdk@<version>` works. Otherwise run
  `npm deprecate @deadletter/sdk@<version> "use <newer>"` and release a fix.
