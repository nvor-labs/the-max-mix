# Pull request workflows

`all-checks.yml` and `create-global-pr-status.yml` are thin callers of the reusable workflows in
[nvorkinn/.github](https://github.com/nvorkinn/.github/tree/main/.github/workflows), pinned to a commit and kept in line
with the other repositories (for example [countdown](https://github.com/nvor-labs/countdown/tree/main/.github/workflows)).
`create-global-pr-status.yml` opens a **Global PR Status** check on each PR's head commit, Renovate's included, and
`all-checks.yml` completes it, and approves the PR, once every other workflow and check on that commit has passed. Pull
requests opened by a bot (Renovate) are not auto-approved or auto-merged, so each one waits for a manual review and
merge. Fork pull requests get no check.

`tests.yml` runs the tests, the browser tests and the production build on every pull request and push to `main`. It is
listed in `all-checks.yml`, so Global PR Status waits for it. The browser tests are in `e2e.yml`, which `tests.yml`
calls, in one job. Dispatch `e2e.yml` on its own for a report with a trace of every test.

A new commit on a pull request cancels the Tests, Lint and Image bundle runs still going for the commit before it
(`concurrency` with `cancel-in-progress`). Runs on `main` are never cancelled: Tests and Lint give each push to `main` a
group of its own, and Image bundle only cancels on pull requests. Global PR Status looks only at the newest commit, so
the cancelled runs on the old one do not matter.

On a pull request, its `screenshots` job copies the Playwright report (without traces; see `e2e.yml`) and the
screenshots that differ from their baselines to the `gh-pages` branch, under `pr-<number>/`, and keeps one comment on
the PR up to date: baseline, new and difference images for each screen that changed, before and after images for each
baseline the PR updates, and a link to the report on GitHub Pages. `pr-screenshots-cleanup.yml` removes the folders of all closed PRs
whenever a PR closes. Both rebuild `gh-pages` as a single commit, so old reports do not pile up. Fork PRs are skipped,
because their token cannot write.

- **Repository setting:** Settings > Pages > Build and deployment > Deploy from a branch, `gh-pages`, `/ (root)`, so
  the report links work. The screenshots in the comment come from the branch directly and work without it.

`lint.yml` (**Lint**) runs on the same triggers, over every file, in two jobs. **Lint** runs the pre-commit hook's
checks (`lint-staged.config.ts`) apart from ESLint: Prettier, spelling, editorconfig-checker, ShellCheck, markdownlint,
Stylelint and the package.json and lockfile checks, then the whole-project ones a hook can't do on staged files (knip,
unused CSS, the image lists and actionlint over `.github/workflows/*.yml`). Each check is a step of its own that runs
even after an earlier one failed, so one run shows every failure. **Type-aware lint** runs the slow checks that read
TypeScript's types: ESLint (with its cache, saved by pushes to `main`) and `tsc -b`. The system tools are pinned and
checked against a SHA-256 before running. It is listed in `all-checks.yml` too.

A beta tag (`v1.2.3-beta`, `v1.2.3-beta.2`) is released by GitLab's pipeline, not by a workflow here (see below): it
checks the tag is on `main`, builds the Pis' signed update bundle from the tag, which carries the web app with the dev
config, publishes it as a pre-release and points the rolling `beta` pre-release, which beta Pis follow, at it.
`release.yml` is now only run by hand with an existing tag, to make that release current again. `promote.yml` (run by
hand with a beta tag, or by the Promote button of the GitHub dashboard or Devi) starts a stable release: it puts the
stable tag on the beta's commit, and GitLab's pipeline does the rest. `start-build-host.yml` turns on GitLab's build host
at Oracle Cloud for a release tag, while the variable `START_BUILD_HOST` is `true`
([scripts/mac-runner](../scripts/mac-runner/README.md#gitlabs-jobs-at-oracle)). None of them runs on pull requests, so
none is in `all-checks.yml`.

`image.yml` builds the Pis' A/B update bundle (`bundle.yml`, on arm64 runners with a cached base layer) as a check, on
every merge to `main`, on pull requests that change `image/` and when run by hand on a branch. It signs the bundle with
a throwaway key, tries a promotion's steps on it (the stable bundle and the cards) and publishes nothing: bundles
reach the Pis only through GitLab's pipelines. Only the build on `main` saves the base layer's cache, which pull
requests read: one that misses it builds the layer without saving.

`bundle.yml` can also run on a Mac mini at home, by hand and from a private repository only: see
[scripts/mac-runner](../scripts/mac-runner/README.md). No workflow in this repository may use that runner.

A GitLab project that mirrors this repository makes the beta releases, and stable ones from them, on a runner at Oracle
Cloud ([.gitlab-ci.yml](../.gitlab-ci.yml), [scripts/mac-runner](../scripts/mac-runner/README.md)): a beta tag's
pipeline builds and signs the bundle and the phone's wizard and publishes them on this repository's release
(`scripts/ci/publish-release.sh`). A stable tag's pipeline repacks the bundle of the beta that the tag names with the
production config (`image/build.sh promote`), publishes it as the latest release (`scripts/ci/publish-promotion.sh`) and
puts it on the Raspberry Pi Imager card images, on the rolling `flash-image` pre-release
(`scripts/ci/publish-cards.sh`). The runner takes only a commit that a trusted key signed, or a tag on it: the beta's
signed tag lets its stable one in too. Its jobs and `bundle.yml` build and check with the same scripts, in
`scripts/ci/`.

countdown-server takes the wizard on either of two proofs: the signature GitLab's pipeline puts on the release, which is
the only one a promotion takes, or, for a wizard that `release.yml` built, the attestation it made of it.

The Actions cache holds 10 GB per repository, and a pull request's caches can only be read by that pull request, so
the large caches (the base layer and `node_modules`) are saved only on `main`, and pull requests read those.
`pr-screenshots-cleanup.yml` also deletes a pull request's own caches when it closes.

`audit.yml` scans the lockfile weekly with `npm audit`. It does not run on pull requests, so it is deliberately not in
`all-checks.yml`.

`stale-words.yml` checks weekly that cspell still needs every word in the `words` list of `cspell.json`
(`npm run lint:stale-words`, which runs `cspell-check-unused-words`). It does not run on pull requests either, so it is not in `all-checks.yml`.

Dependency updates come from [Renovate](https://docs.renovatebot.com/) (the Mend Renovate GitHub App), configured in
`renovate.json` at the root, which extends the shared preset in
[nvorkinn/.github](https://github.com/nvorkinn/.github/blob/main/default.json), pinned to a release (Renovate bumps
the pin in its own PRs). The preset gives one `chore(deps)` update PR for the whole project (npm in `/` and `/server`,
and the GitHub Actions) on Renovate's daily schedule, Europe/London time; `renovate.json` adds rebasing it whenever
`main` moves past it, the paths left alone below, and holds on TypeScript minor/major and `@types/node` major updates. The **Dependency
Dashboard** issue lists every pending update and has checkboxes to force or retry one, and each Renovate PR has a
checkbox to rebase or recreate it; commits pushed to a Renovate branch by hand stop Renovate updating it, and ticking
that checkbox discards them. `image/` (the Pi's hash-pinned wheels), `vendor/` (the countdown-api submodule, bumped by
`bump-countdown-api.yml`) and `.nvmrc` are left alone. Renovate also opens security PRs, at any time, from the
repository's Dependabot alerts, which must stay enabled; Dependabot's own security updates are off, so they don't
duplicate them.

- **Required check:** `Global PR Status`.
- **Repository setting:** Settings > Actions > General > Workflow permissions >
  **Allow GitHub Actions to create and approve pull requests** must stay enabled.
- `CodeQL` (code scanning, an advanced setup defined in `codeql.yml`) runs weekly and on every push to `main`, not on
  pull requests, so it is not in `all-checks.yml`.
- When you add a workflow that runs on pull requests, add its `name` to `workflows:` in `all-checks.yml`.
