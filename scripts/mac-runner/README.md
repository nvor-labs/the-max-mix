# The image build on a Mac mini

Builds the kiosk's image by hand on a runner at home: an Ubuntu machine in [OrbStack](https://docs.orbstack.dev/machines/)
that stays up between jobs and keeps the image's base layer on its disk. The build is the same check build as
[image.yml](../../.github/workflows/image.yml)'s on GitHub's runners: signed with a throwaway key, checked and published
nowhere. Releases are not built here.

## How it is kept apart

This repository is public, and a pull request can put any `runs-on` it likes in a workflow, so no workflow of a public
repository may reach the runner. The jobs come from a private repository, `nvor-labs/mac-builds`, whose workflow
([mac-builds.yml](mac-builds.yml)) runs [bundle.yml](../../.github/workflows/bundle.yml) from here on a ref of your choice.

- **On GitHub**, the runner is in a group of its own, which takes jobs of `mac-builds` alone and none of a public
  repository. It has the label `mac-builds` and no default ones, so a job for `self-hosted`, or for Devi's runners on the
  same Mac (`mac-mini`), does not land on it.
- **On the runner**, [job-started.sh](job-started.sh) stops the runner when a job is not a run by hand, by nvorkinn, on
  `main` of `mac-builds`.
- **The machine** is an isolated one, without the Mac's files, commands or SSH agent, and with no way to the Mac or to
  other OrbStack machines. Its firewall refuses the home network and the tailnet.
- **The job** gets a token that reads `mac-builds` and nothing else: no signing key, no other secret, and no way to
  this repository's releases or its Actions cache, which release builds read.

A build runs the chosen ref's code as root in the machine, and what it leaves there, the next build finds. Only build a ref
you would run on your own computer, and never a pull request from a fork. OrbStack's machines share one kernel, so the
isolation is [not a full security boundary](https://docs.orbstack.dev/machines/isolated).

## Setting it up

1. Install OrbStack, then make the machine: `scripts/mac-runner/setup.sh create`. It ends with a list of checks, which must
   all say `ok`.
2. Make `mac-builds`, private, and add [mac-builds.yml](mac-builds.yml) to its `main` as
   `.github/workflows/max-mix-image.yml`.
3. In the organisation's Settings > Actions > Runner groups, make the group `mac-builds`: selected repositories, the
   repository `mac-builds` only, and **Allow public repositories** off.
4. In Settings > Actions > Runners, New runner > New self-hosted runner shows a token (in its `config.sh` line) that lasts an
   hour. Run `scripts/mac-runner/setup.sh register` and paste it when asked.
5. Start a build in `mac-builds`: Actions > Max Mix image > Run workflow.

The Mac has to be awake, with OrbStack running. `setup.sh check` runs the checks again at any time. To start over, remove the
runner in the organisation's settings, then `orb delete mac-runner` and go from step 1.
