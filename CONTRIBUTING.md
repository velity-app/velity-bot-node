# Contributing to the Velity Bot SDK

Use a current Node.js 22 or 24 release. Fork the repository, branch from main and run the following checks.

```sh
npm ci --ignore-scripts
npm run lint
npm run typecheck
npm test
npm run check:upload
npm run check:package
```

The upload check needs OpenSSL on PATH. It generates a temporary certificate and runs two local HTTPS servers to verify the file bytes, credential isolation and redirect cancellation.

For a bug, include a failing test with a synthetic event. For an API change, include a consumer example, compatibility notes and tests for cancellation, failure and redelivery. Do not submit live transcripts, credentials or private dependencies.

## Pull requests

Use a Conventional Commit title such as `fix: preserve the reply key after a timeout`. Describe the observable behavior and link the issue. Use a `BREAKING CHANGE:` footer describing the affected API for incompatible changes. Maintainers should keep this footer in the squash commit. Resolve review comments and obtain a fresh maintainer review after changes. Workflow, release and dependency changes need code owner review.

## Releases

Maintainers protect main, require the title and all three verification jobs, disallow direct pushes and use squash merges. Restrict the npm environment to main. Keep forks on GitHub-hosted runners, with no organization runner access. Configure npm trusted publishing for the `velity` package, the `velity-app/velity-bot-node` repository, `release.yml` and the `npm` environment. Version tags continue from the 1.x SDK. Never publish a new build under the former package name. After verifying ownership and the publisher, set the NPM_RELEASE_ENABLED repository variable to `true`. Run Verify and release on main for the initial release. This manual trigger runs the same checks and version calculation as a push. It cannot choose a version or publish another branch. No long-lived registry token is needed.

The release toolchain has its own [manifest](release/package.json) and lockfile. On Node.js 26.15.1 run the regular checks above, then run the following checks without credentials.

```sh
npm audit
npm ci --prefix release --ignore-scripts
npm audit --prefix release
npm run check:release
```

The [workflow](.github/workflows/release.yml) audits both dependency trees including development tools. The [release entry point](release/run.mjs) uses the official semantic-release core, Conventional Commits and GitHub plugins. Its [npm step](release/npm.mjs) checks the repository, workflow identity, revision and package metadata, then publishes the tested archive with OIDC and provenance. The job checks its SHA-512 integrity against the public registry. npm can take several minutes to make an accepted version visible. Verification retries public reads for up to eight minutes. An integrity mismatch stops the job immediately. Update the runner Node.js and npm versions as security fixes become available. The CLI itself is outside the project lockfiles. The tests check version selection, release notes, package contents and consumer types without creating tags or publishing. A queued publish skips a revision that has been superseded on main.

After successful checks, semantic-release evaluates commits since the last tag, generates notes and publishes to npm and GitHub. A fix normally increments the patch, a feature the minor and a breaking change the major. Documentation-only updates do not release.

If a publish is interrupted, disable the release variable. Compare the tag, source revision, registry integrity and release notes. If the package matches, restore only the missing GitHub release. If the package is missing, investigate the tagged revision before retrying. Never substitute a different tarball for an existing version. Restore automatic releases after verifying a clean consumer installation.
