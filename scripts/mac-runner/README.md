<!-- cspell:ignore limactl sigstore softstop ocid nftables -->

# The image build on a Mac mini

Runners at home for the kiosk's image, which builds natively on the Mac's ARM processor. Each is an Ubuntu virtual
machine made with [Lima](https://lima-vm.io/), which stays up between jobs and keeps the image's base layer on its disk.
There are two kinds, each in a machine of its own: [GitHub's](#github), which builds by hand, and [GitLab's](#gitlab),
which only takes commits signed with a key you chose. GitLab's jobs run on
[an instance at Oracle Cloud](#gitlabs-jobs-at-oracle), which the same scripts set up. The Mac's machine for them can
take them instead. A third machine on the Mac runs [GitLab's checks](#gitlabs-checks), and has no part in a release. What
follows here is about the two that build.

Each machine has a kernel of its own: the image build needs loop devices, which a container that shares a kernel with
others does not get. It has none of the Mac's folders, no forwarded ports and no SSH agent, and its firewall refuses the
Mac, the home network and the tailnet. A build runs its commit's code as root in the machine, and what it leaves there,
the next build finds, so only build what you would run on your own computer.

A machine may use 12 GB of memory, and keeps what it has once used. So it restarts itself when it has run a job and then
none for a quarter of an hour, which gives the memory back to macOS. It is away for under a minute, and a job that comes
meanwhile waits for it.

The Mac has to be awake. The machines start when you log in. `setup.sh check KIND` runs a machine's checks again at any
time, and `limactl list` shows whether they are running.

## GitHub

Builds a ref by hand. The build is the same check build as
[image.yml](../../.github/workflows/image.yml)'s on GitHub's runners: signed with a throwaway key, checked and published
nowhere. Releases are not built here.

### How it is kept apart

This repository is public, and a pull request can put any `runs-on` it likes in a workflow, so no workflow of a public
repository may reach the runner. The jobs come from a private repository, `nvor-labs/mac-builds`, whose workflow
([mac-builds.yml](mac-builds.yml)) runs [bundle.yml](../../.github/workflows/bundle.yml) from here on a ref of your choice.

- **On GitHub**, the runner is in a group of its own, which takes jobs of `mac-builds` alone and none of a public
  repository. It has the label `mac-builds` and no default ones, so a job for `self-hosted`, or for Devi's runners on the
  same Mac (`mac-mini`), does not land on it.
- **On the runner**, [job-started.sh](job-started.sh) stops the runner when a job is not a run by hand, by nvorkinn, on
  `main` of `mac-builds`.
- **The job** gets a token that reads `mac-builds` and nothing else: no signing key, no other secret, and no way to
  this repository's releases or its Actions cache, which release builds read.

Never build a pull request from a fork here.

### Setting up the GitHub runner

1. Install Lima (`brew install lima`), then make the machine: `scripts/mac-runner/setup.sh create github`. It ends with a list of checks,
   which must all say `ok`.
2. Make `mac-builds`, private, and add [mac-builds.yml](mac-builds.yml) to its `main` as
   `.github/workflows/max-mix-image.yml`.
3. In the organisation's Settings > Actions > Runner groups, make the group `mac-builds`: selected repositories, the
   repository `mac-builds` only, and **Allow public repositories** off.
4. In Settings > Actions > Runners, New runner > New self-hosted runner shows a token (in its `config.sh` line) that lasts an
   hour. Run `scripts/mac-runner/setup.sh register github` and paste it when asked.
5. Start a build in `mac-builds`: Actions > Max Mix image > Run workflow.

To start over, remove the runner in the organisation's settings, then `limactl delete --force mac-runner` and go
from step 1.

## GitLab

For a GitLab project that runs CI/CD for this repository. Before each job, and before any of the job's code, the runner looks
up the job's commit on GitHub ([check-signature.sh](check-signature.sh)). The job fails unless a key the runner trusts
signed either that commit or a tag on it. What the job says about itself doesn't count, and nor does GitHub's own signature,
which is on every merge and on any commit made on its website.

### Approving a commit

Most commits here are not signed by you: GitHub signs the merges on `main` and Renovate's commits, and Claude signs its own.
Look at what the commit changes, then sign a tag on it and push that:

```sh
git fetch origin
git tag --sign --message=approve approve/renovate <commit>
git push origin approve/renovate
```

Retry the job in GitLab and it runs. The branch stays as it was, so Renovate goes on updating it, and a new commit there needs
a new approval. A release whose own tag is signed (`git tag --sign v1.2.3-beta`) is approved by that, and so is one made
with the dashboard's passkey, which signs the release's tag. The approval tag can go once the job has run.

The check is worth as much as the key. Use one that asks for you each time, such as a key in 1Password or Secretive with
Touch ID, and don't have git sign every commit with it (`commit.gpgsign`): an agent that commits on your Mac would then
sign as you.

### Setting up the GitLab runner

1. Have git sign with your SSH key: `git config --global gpg.format ssh`, and `user.signingkey` set to its `.pub` file.
2. Install Lima (`brew install lima`), then make the machine, with that same public key:
   `scripts/mac-runner/setup.sh create gitlab ~/.ssh/<key>.pub`. It ends with a list of checks, which must all say `ok`.
3. In the GitLab project's Settings > CI/CD > Runners, create a project runner with the tag `mac-image` and **Run untagged
   jobs** off. GitLab shows its token once.
4. Run `scripts/mac-runner/setup.sh register gitlab`, paste the token when asked and press Enter for the rest.

A job goes to this runner with `tags: [mac-image]`, which no job has now. To start over, remove the runner in GitLab, then
`limactl delete --force mac-runner-gitlab` and go from step 2.

After a change to these scripts, `scripts/mac-runner/setup.sh update gitlab` copies them to the machine, restarts it and
checks it again, so run it when no job is under way.
The keys that let commits in stay as they are.

### Trusting other keys, or a passkey

The runner takes a tag signed by a browser's passkey as it takes one signed by an SSH key: OpenSSH reads both, and the
passkey's public key is a `.pub` line like any other. The dashboard's settings show that line when they create the
passkey. Save it as `passkey.pub`, then:

```sh
scripts/mac-runner/setup.sh trust gitlab ~/.ssh/<key>.pub passkey.pub
```

This replaces the whole list. A key that is not named is no longer trusted, so name your SSH key again to keep it, and
leave a key out to stop trusting it. A tag counts only while the key that signed it is in the list. If a file holds
anything that is not a public key, nothing changes. The machine does not restart, and the next job goes by the new list.

A machine made before `trust` was there needs the new script first, once: `scripts/mac-runner/setup.sh update gitlab`,
which restarts it.

The runner does not check that Face ID or Touch ID was used for a passkey's signature: OpenSSH has no setting for that.
The dashboard asks the passkey for it and refuses an answer without it. The passkey's key also names its website, and a
signature made for another site is refused here.

### What runs on it

[.gitlab-ci.yml](../../.gitlab-ci.yml) makes the releases, each from a tag on GitHub, which the mirror brings here. A
beta tag is built, signed and published on GitHub, where the Pis and countdown-server read releases. A stable tag,
which GitHub's `promote.yml` puts on a beta's commit, releases that beta's bundle as the stable version. It has no
signature of its own: the beta's tag on the same commit lets it in. Nothing else starts a pipeline, and none can be
started by hand. Retry on a failed one runs its failed jobs again: what the others made stays on the machine for a day
at least.

The mirror makes the tags and starts the pipelines as the GitLab account that set it up. So that account has to stay
among those allowed to create the protected tags `v*`: with "No one" there, no release starts and the mirror's updates
fail.

Only `signed` and the jobs that publish read a secret. `signed` takes the bundle that `bundle` built, or in a promotion
the stable one that `promote` made from the beta's, puts the real key's signature in place of the throwaway one's
(`scripts/ci/resign-bundle.sh`) and checks it against the keyring the Pis have. The key is in the job's own checkout
while it signs, which the runner deletes after every job, one it had to kill included. `publish` then puts the release
on GitHub (`scripts/ci/publish-release.sh`): the bundle and the app, the wizard with its signature, and last
`bundle.txt` and the beta channel, so no Pi and no phone sees half a release. In a promotion it makes a draft release,
which becomes the latest one when it holds everything, unless the Pis were rolled back in the meantime
(`scripts/ci/publish-promotion.sh`), and `publish-cards` then replaces the cards for Raspberry Pi Imager
(`scripts/ci/publish-cards.sh`). Both secrets come from OpenBao, which lets a job in on its GitLab id token as the role
`gitlab-the-max-mix` (cloud-stack's `openbao/roles.json`), so GitLab holds no secret. OpenBao does not see whether the
commit was signed: that is this runner's check, before any job starts.

The `wizard` job also signs the phone's wizard as itself, with [Sigstore](https://www.sigstore.dev/) and no key
(`scripts/ci/sign-wizard.sh`): the signature says that this project's pipeline built those bytes for that tag.
Sigstore's log is public and permanent, and each signature adds the project's path, the tag, the commit and the job's
address to it. It goes on the release as `wizard-<tag>.tar.gz.sigstore.json`, and countdown-server checks it before it
serves the wizard to a phone.

The jobs that publish read a GitHub token (`the-max-mix/github-release`, key `token`): a fine-grained token for this
repository alone, with read and write access to its contents. Such a token could also delete a release or replace its
files, though not make a bundle the Pis would install, which takes the signing key.

The runner takes four jobs at once, so a release's web app, wizard and base layer build side by side, and a job that
only uploads holds none of them up. Each job's
processes are in a systemd scope of their own, which ends with the job, and each has its own checkout. What the jobs keep
between pipelines is in `/var/cache/the-max-mix`: the base layers, Node.js, and a folder for each pipeline under way, where
its jobs hand each other the bundle and the cards.

In the GitLab project:

- Settings > CI/CD > Runners: the runner is **Protected**, and instance runners are off for the project, so no job runs
  anywhere else.
- Settings > Repository > Protected tags: `v*`. Protected branches: `main`.
- Settings > CI/CD > General pipelines: a timeout of 1 h 30, and auto-cancel of redundant pipelines off.
- Settings > General > Visibility: CI/CD for project members only.

## GitLab's jobs at Oracle

The same runner on an arm64 instance at Oracle Cloud with Ubuntu 24.04, which `ssh oracle-build` reaches as a user who may
`sudo`. The scripts are the ones the Mac's machines have, and every job passes the same
[check-signature.sh](check-signature.sh) first. Every job has its tag, `oracle-image`, as the default in
[.gitlab-ci.yml](../../.gitlab-ci.yml). A pipeline's jobs hand each other files on the runner's disk, so they all have to
go to the same runner.

`machine.sh` does three things in another way there:

- **The firewall** goes beside the rules Oracle's image came with, in a table of its own. Oracle has the boot disk, the
  name server and the instance's metadata in 169.254.0.0/16, and its own rules for that stay as they are. Never start or
  stop `nftables.service` there: stopping it removes everyone's rules.
- **An idle instance stops** instead of restarting, a quarter of an hour after its last job, or after its start if no job
  came. It asks Oracle's API for that (`SOFTSTOP`), since a shutdown from inside does not end the bill. A job that comes
  does not start it: [start-build-host.yml](../../.github/workflows/start-build-host.yml) on GitHub does, for every
  release tag. Run it by hand before a Retry in GitLab.
- **cosign** comes from its own release on GitHub, with the checksum in `machine.sh`, as Ubuntu 24.04 has no package of it.

To work on the instance for longer, `sudo systemctl stop mac-runner-idle.timer` keeps it on until its next start.

### Letting the instance stop itself

The instance asks as itself (an instance principal), so there is no key on it. Jobs are root there and can ask the same, so
the policy is what limits them. `OCID` is the instance's, on its page in Oracle's console.

1. Identity & Security > Domains > Default > Dynamic groups: make `oracle-image-runner` with the rule
   `instance.id = 'OCID'`.
2. Identity & Security > Policies, in the instance's compartment: make a policy with this one statement. For an instance
   in the root compartment, `in tenancy` takes the place of `in compartment NAME`.

   ```text
   Allow dynamic-group 'Default'/'oracle-image-runner' to {INSTANCE_POWER_ACTIONS} in compartment NAME where target.instance.id = 'OCID'
   ```

Oracle has one permission for all power actions, so a job could also restart this instance, but not delete or change it, nor
touch another. Don't use `use instances` or `manage instances` in its place, which allow more. `setup.sh check oracle` ends
with a `TODO` line for as long as the instance may not stop itself.

### Letting GitHub start the instance

`start-build-host.yml` runs on GitHub's own runners and logs in to Oracle as the user `github-build-host`, which has an API
key and no password. Its group of the same name has one policy, for looking at this instance and turning it on and off:

```text
Allow group 'Default'/'github-build-host' to {INSTANCE_READ, INSTANCE_POWER_ACTIONS} in tenancy where target.instance.id = 'OCID'
```

The key is the secret `OCI_KEY` of the repository's environment `build-host`, which only `main` and tags `v*` may use. The
environment's variables say whose key it is and which instance to start: `OCI_USER`, `OCI_TENANCY`, `OCI_REGION`,
`OCI_FINGERPRINT` and `OCI_INSTANCE`. To replace the key, add a new one to the user in Oracle's console, change `OCI_KEY`
and `OCI_FINGERPRINT`, and delete the old one. Oracle takes a minute to know a new key.

### Setting up the Oracle runner

1. Save the keys that let commits in, the same as on the Mac:
   `limactl shell --workdir / mac-runner-gitlab cat /opt/mac-runner/allowed_keys.pub > allowed_keys.pub`.
2. `scripts/mac-runner/setup.sh create oracle allowed_keys.pub`. It restarts the instance and ends with the checks.
3. In the GitLab project, create a project runner as for the Mac, **Protected** too, with the tag `oracle-image`. Then
   `scripts/mac-runner/setup.sh register oracle` asks for its token. `gitlab-runner register` without `sudo` does not do:
   it writes to your own home, which the service does not read.
4. Make the policy above.

`check`, `update` and `trust` work as they do for `gitlab`. A key you add or take away on one runner has to be changed on
the other too.

## GitLab's checks

The checks of [checks.yml](../../.gitlab/ci/checks.yml) run on every push to `main`, beside GitHub's own, which still
decide. Their runner is a machine of its own on the Mac, `mac-checks`, set up by
[checks-machine.sh](checks-machine.sh).

It takes any commit, signed or not: most commits on `main` are merges that GitHub signed, which the release runners
refuse. What keeps it harmless is that it has nothing to give away and nowhere to go:

- **No secrets.** GitLab holds none for this project, and OpenBao lets in only jobs for a protected tag `v*`. Keep it
  that way: a CI/CD variable of the project, also a protected one, reaches the checks on `main`.
- **A container for each job**, without rights over the machine, and the machine has a kernel of its own, apart from the
  Mac's. The jobs do share the folder with the caches, so a job can change what the next one starts from.
- **The same firewall** as the other machines, and a job can't take it away: the internet and DNS, and not the Mac, the
  machine itself, the home network or the tailnet.
- **Nothing shared with a release**: another machine, another disk and another tag.

Like the others it restarts when it has been idle for a quarter of an hour, which gives its memory back to macOS.

### Setting up the checks' runner

1. Install Lima (`brew install lima`), then make the machine: `scripts/mac-runner/setup.sh create checks`. It ends with a
   list of checks, which must all say `ok`.
2. In the GitLab project's Settings > CI/CD > Runners, create a project runner with the tag `mac-checks`, and both
   **Run untagged jobs** and **Protected** off. GitLab shows its token once.
3. Run `scripts/mac-runner/setup.sh register checks`, paste the token when asked and press Enter for the rest.
4. In Settings > CI/CD > Variables, add `CHECKS_RUNNER` with the value `mac-checks`, and **Protect variable** and **Mask
   variable** off. The next push to `main` runs the checks, and without the variable none does.

To start over, remove the runner in GitLab, then `limactl delete --force mac-checks` and go from step 1.
