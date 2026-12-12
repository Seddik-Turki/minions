# Review what an npm release would ship

A CLI can pass its source-checkout smoke test and still fail for someone installing its tarball. This fixture changes the package manifest's `files` list from `["lib"]` to `["bin"]`. Both source trees contain the same CLI and helper.

From the repository root, run:

```sh
npm --prefix demo/npm-pack-review run --silent replay
```

The replay creates two local tarballs, installs each into a separate temporary consumer offline with lifecycle scripts disabled, and launches the installed manifest's CLI entry with Node. Each output row contains the manifest selection, npm's actual packed file list, and the source and installed outcomes. The fixture has no dependencies or build scripts.

Give Minions the two output rows and ask for a release-review comment. Which file disappeared? Did the launcher ship? What should the maintainer run before publishing?

Both source runs print `hello`. npm includes the declared `bin/greet.mjs` entry in both archives. Only the first archive also contains the imported `lib/message.mjs`. The second consumer exits 1 with `ERR_MODULE_NOT_FOUND`. Restore the helper to the packed files, then install a fresh tarball and verify that its CLI prints `hello` and exits 0. This example exercises local candidate archives. For a project that generates its distributable files, use the project's release build before inspecting its tarball. [npm package file selection](https://docs.npmjs.com/cli/v11/configuring-npm/package-json/#files)
