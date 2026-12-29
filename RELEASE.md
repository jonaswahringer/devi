# Release

Nothing has been published yet. `bun run check:release` checks the packages and the changelog.

## Before the first release

1. **The name on npm.** The packages are called `@devi-cache/…`. Create the free organization `devi-cache`
   on npmjs.com, so that the scope is yours. It was still free on 2026-12-26.
2. **A real device.** Run `@devi-cache/mobile` in an Expo app on iOS and Android: write, restart the app,
   read, and store an empty `Uint8Array`. Then update "Tested so far" in its README.

## Every release

1. Start from an up-to-date `main` without local changes.
2. Set the new version in every `packages/*/package.json`, including their dependencies on each other,
   and in the root `package.json`, `examples/nextjs/package.json` and `tests/consumers/*/package.json`.
   Run `bun install`.
3. In `CHANGELOG.md`, give the section of this version a heading with the version and the date, such as
   `## 0.1.0 (2027-01-31)`.
4. Run every check:

   ```bash
   bun install --frozen-lockfile &&
     bun run typecheck &&
     bun test &&
     bun run test:consumers &&
     bun run check:release
   ```

5. Commit, and merge to `main`.
6. Build and publish, in this order, because each package needs the ones before it:

   ```bash
   npm login
   (
     set -e
     bun run build
     for package in core web mobile react react-query; do
       cd "$(git rev-parse --show-toplevel)/packages/$package"
       npm publish
     done
     echo "All packages are published."
   )
   ```

   It stops at the first error. Only go on after the last line has appeared. Otherwise fix the cause and
   run it again, starting with the package that failed. A published version can't be replaced.
7. Save the changelog section of this version as `/tmp/release-notes.md`. Then tag the commit and
   create the GitHub release:

   ```bash
   tag="v$(node -p 'require("./packages/core/package.json").version')"
   git tag "$tag" &&
     git push origin "$tag" &&
     gh release create "$tag" --title "$tag" --notes-file /tmp/release-notes.md
   ```

8. Install the packages from npm in an empty project and open it once.
