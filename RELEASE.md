# Release

Nothing has been published yet. `bun run check:release` lists what still blocks a release.

## Before the first release

Three things need a decision or a device:

1. **Name.** `devi` on npm belongs to someone else, and the scope `@devi` is registered, with no public
   package. Unless it is yours, choose another scope. Then replace `@devi/` in the whole repository,
   run `bun install`, `bun run api:update` and all checks.
2. **License.** There is no LICENSE file, and only `core`, `react` and `react-query` name a license (MIT).
   Put the chosen `LICENSE` in the root and in every package folder (npm only packs files from there)
   and set `license` in every `package.json`.
3. **A real device.** Run `@devi/mobile` in an Expo app on iOS and Android: write, restart the app,
   read, and store an empty `Uint8Array`. Then update "Tested so far" in its README.

## Every release

1. Start from an up-to-date `main` without local changes.
2. Set the new version in all five `packages/*/package.json`, including their dependencies on each other,
   and in `examples/nextjs/package.json` and `tests/consumers/*/package.json`. Run `bun install`.
3. In `CHANGELOG.md`, replace "not released" with the date.
4. Run every check:

   ```bash
   bun install --frozen-lockfile
   bun run typecheck
   bun test
   bun run test:consumers
   bun run check:release
   ```

5. Commit, and merge to `main`.
6. Build and publish, in this order, because each package needs the ones before it:

   ```bash
   npm login
   bun run build
   for package in core web mobile react react-query; do
     (cd packages/$package && npm publish) || break
   done
   ```

   If one fails, fix the cause and continue with that package. A published version can't be replaced.
7. Tag the commit and create the GitHub release with the text from the changelog:

   ```bash
   git tag v0.1.0
   git push origin v0.1.0
   gh release create v0.1.0 --title v0.1.0 --notes-file <file with the changelog section>
   ```

8. Install the packages from npm in an empty project and open it once.
