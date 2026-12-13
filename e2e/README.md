# Browser tests

[Playwright](https://playwright.dev) tests of the built app, with Spotify (and, for the kiosk, the Pi's local service and
GitHub) faked. They are for journeys across the app that need the built app or a real browser: a reload, going
offline, a camera or a microphone, focus across dialogs. Run them with `npm run build && npm run test:e2e`.

## Which layer a test belongs in

- Logic, timers, cooldown waits, polling, saves and request counts: a unit test (vitest with fake timers), beside the code.
- How one screen or component looks, fits or is laid out: a visual test beside the component (`*.visual.test.tsx`).
- A journey across the app that needs the built app or a real browser API: an e2e test here.
- An e2e test installs a page clock only to skip a wait inside a journey, never to check when something happens.
- E2E runs at 1280x800 only, with one feature tag per spec file and no tests built in loops.

E2E budget: 25 tests. `scripts/e2e-areas.test.ts` fails when the spec files hold more tests than this.

## Test map

One row for each feature. Before adding a test, find the feature here and extend its spec file and journey rather than
adding a new one. Update this map in the same pull request as the tests: `scripts/e2e-areas.test.ts` fails when a spec
file or a unit test named here does not exist, or a spec file is missing. Unit tests are under `web/src/`.

| Feature (tag)                            | E2E spec files         | Unit tests                                                                                                                                                                                                                                                                                                                                                                                                                            | Visual tests                                                                                                                                                                      |
| ---------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The app as a whole (`@app`)              | `app.spec.ts`          | `brand.test.ts`, `main.test.tsx`, `components/TabletView.test.tsx`                                                                                                                                                                                                                                                                                                                                                                    | `components/dashboard/TabBar.visual.test.tsx`, `components/setup/SetupWizard.visual.test.tsx`                                                                                     |
| First-time setup (`@registration`)       | `registration.spec.ts` | `components/setup/SetupWizard.test.tsx`, `components/setup/PersonWizard.test.tsx`, `components/setup/PersonWizard.pairing.test.tsx`, `components/setup/useRegistration.test.ts`, `hooks/useSoloistKeyStatus.test.ts`, `countdown/registration.test.ts`, `hooks/useSetupStatus.test.ts`, `hooks/useDeviceConfig.test.ts`, `countdown/config.test.ts`, the tests in `wizard/` (the phone's half)                                        | `components/setup/SetupWizard.visual.test.tsx`, `components/setup/PersonWizard.visual.test.tsx`, `wizard/Wizard.visual.test.tsx`                                                  |
| Setup and signing in (`@setup`)          | `setup.spec.ts`        | `components/SpotifySetup.test.tsx`, `spotify/auth.test.ts`, `hooks/usePhoneSignIn.test.ts`                                                                                                                                                                                                                                                                                                                                            | `components/SpotifySetup.visual.test.tsx`                                                                                                                                         |
| Player (`@player`)                       | `player.spec.ts`       | `components/AlbumArtPlayer.test.tsx`, `components/AlbumArtPlayer.volume.test.tsx`, `hooks/useSpotifyPlayer.test.ts`, `hooks/useSpotifyPlayer.soloist.test.ts`, `components/TrackImages.test.tsx`, `components/PersonSwitcher.test.tsx`                                                                                                                                                                                                | `components/AlbumArtPlayer.visual.test.tsx`                                                                                                                                       |
| Queue (`@queue`)                         | `queue.spec.ts`        | `components/TrackQueue.test.tsx`, `components/TabletView.test.tsx`                                                                                                                                                                                                                                                                                                                                                                    | `components/AlbumArtPlayer.visual.test.tsx`                                                                                                                                       |
| Choose music (`@music`)                  | `music.spec.ts`        | `components/MusicPicker.test.tsx`                                                                                                                                                                                                                                                                                                                                                                                                     | `components/MusicPicker.visual.test.tsx`                                                                                                                                          |
| Lyrics (`@lyrics`)                       | `lyrics.spec.ts`       | `components/LyricsPanel.test.tsx`, `lyrics/lrc.test.ts`, `utils/lyricsStyle.test.ts`                                                                                                                                                                                                                                                                                                                                                  |                                                                                                                                                                                   |
| Podcasts (`@podcasts`)                   | `podcasts.spec.ts`     | `components/PodcastsView.test.tsx`, `hooks/usePodcasts.test.ts`, `hooks/usePodcastPlayer.test.ts`, `podcasts/episodes.test.ts`, `podcasts/reporter.test.ts`                                                                                                                                                                                                                                                                           |                                                                                                                                                                                   |
| Speakers (`@speakers`)                   | `speakers.spec.ts`     | `components/SpeakersView.test.tsx`, `components/TabletView.sonos.test.tsx`, `speakers/useSpeakerSelection.test.ts`                                                                                                                                                                                                                                                                                                                    | `components/SpeakersView.visual.test.tsx`                                                                                                                                         |
| Lights (`@lights`)                       | `lights.spec.ts`       | `components/LightsView.test.tsx`, `hooks/useLights.test.ts`, `components/TabletView.test.tsx`                                                                                                                                                                                                                                                                                                                                         |                                                                                                                                                                                   |
| Messages (`@messages`)                   | `messages.spec.ts`     | `components/MessagesView.test.tsx`, `components/messages/ClipComposer.test.tsx`, `components/messages/ClipPlayback.test.tsx`, `hooks/useClipInbox.test.ts`, `clips/recorder.test.ts`                                                                                                                                                                                                                                                  |                                                                                                                                                                                   |
| Settings (`@settings`)                   | `settings.spec.ts`     | `components/SettingsPanel.test.tsx`, `components/KioskSystem.test.tsx`, the tests in `components/settings/`                                                                                                                                                                                                                                                                                                                           | `components/SettingsPanel.visual.test.tsx`, `components/DebugConsole.visual.test.tsx`, the visual tests in `components/settings/`                                                 |
| Screen sleep (`@sleep`)                  | `sleep.spec.ts`        | `hooks/useScreenSleep.test.ts`, `components/SleepScreen.test.tsx`, `utils/screenSleep.test.ts`, `utils/quietHours.test.ts`                                                                                                                                                                                                                                                                                                            |                                                                                                                                                                                   |
| Software update (`@update`)              | `update.spec.ts`       | `components/KioskSystem.test.tsx`, `components/RestartCountdown.test.tsx`, `hooks/useKioskUpdate.test.ts`, `utils/kioskService.test.ts`, `countdown/health.test.ts`                                                                                                                                                                                                                                                                   | `components/RestartCountdown.visual.test.tsx`                                                                                                                                     |
| Playback status and recovery (`@status`) | `status.spec.ts`       | `spotify/api.test.ts`, `spotify/http.test.ts`, `spotify/polling.test.ts`, `components/TabletView.polling.test.tsx`, `components/TabletView.offline.test.tsx`, `components/PlaybackNotice.test.ts`                                                                                                                                                                                                                                     |                                                                                                                                                                                   |
| Dashboard (`@dashboard`)                 | `dashboard.spec.ts`    | `components/Dashboard.test.tsx`, `components/dashboard/dashboard-animations.test.tsx`, `components/dashboard/dashboard-parts.test.tsx`, the tests in `dashboard/`                                                                                                                                                                                                                                                                     | `components/Dashboard.visual.test.tsx`, the visual tests in `components/dashboard/`                                                                                               |
| Bike share (`@bikes`)                    |                        | `bikes/nearby.test.ts`, `bikes/board.test.ts`, `bikes/bikes.test.ts`, `bikes/useBikes.test.ts`, `bikes/tab.test.ts`, `bikes/camera.test.ts`, `bikes/pins.test.ts`, `bikes/brands.test.ts`, `bikes/mapStyle.test.ts`, `bikes/mapTiles.test.ts`, `components/bikes/BikesMap.test.tsx`, `components/bikes/ScooterMap.test.tsx`, `components/bikes/VehiclePin.test.tsx`, `hooks/useChangeCount.test.ts`, `components/TabletView.test.tsx` | `components/dashboard/BikesBoard.visual.test.tsx`, `components/BikesView.visual.test.tsx`, `components/dashboard/TabBar.visual.test.tsx`                                          |
| Layout (`@layout`)                       |                        | `components/PanelNav.test.tsx`, `hooks/usePanelView.test.ts`                                                                                                                                                                                                                                                                                                                                                                          | `components/AlbumArtPlayer.visual.test.tsx`, `components/SettingsPanel.visual.test.tsx`, `components/SpeakersView.visual.test.tsx`, `components/dashboard/TabBar.visual.test.tsx` |

Each spec file is one `test.describe('<Feature>', { tag: '@feature' }, …)`, so the report reads _Feature › what it
checks_. `fake-spotify.ts` is the shared fake account (and counts its playback reads), with the kiosk's own player,
Spotify Soloist, set up and passing the account's playback on behind the Pi service's `/soloist` WebSocket
(`fake-soloist.ts`), as the app plays nothing without it; Soloist is the active device once the account plays on it; `settings.ts`
opens Settings on a section; `spotify-tab.ts` opens the app (which starts on the Dashboard) on the Spotify tab;
`clock.ts` moves a faked clock where a journey has to skip a wait. `fake-countdown.ts`'s `fakeSetup` is the setup
both the kiosk and its owner's phone follow: `fake-phone.ts` serves a second page the phone's half of the wizard
(`web/src/wizard/`, built into `web/dist-wizard` by `npm run build`) from the fake settings site, with the routes it
asks answered from that setup and from `fake-wizard.ts`: countdown-api's own examples of those routes
(`setup_wizard.json` and `locate.json`), which the wizard's unit and visual tests answer with too.

## Screenshots: the visual tests

How a screen or a component looks, fits or is laid out is checked by the visual tests instead, one component at a time:
a `*.visual.test.tsx` beside the component, run in Chrome by vitest's Browser Mode (the `visual` project in
`vitest.config.ts`, `npm run test:visual`). Each renders the component in the markup `TabletView` puts around it
(`web/src/test/visual.tsx`), with the app's stylesheets and the fakes in this folder. Where a picture is the point, it
compares it with its baseline in `__screenshots__/<test file>/` beside the test. Where the point is a box, a size, one
line, a colour, contrast or focus, it measures what the CSS laid out, with the helpers at the end of `visual.tsx` (touch
targets of 44 px, 60 px on the Settings pages, and nothing scrolling sideways).

The phone's half of the setup wizard (`web/src/wizard/`) is not part of the tablet's app, so its visual tests run in a
project of their own, `visual-phone`: a page the size of a phone, with the wizard's stylesheet alone, as
countdown-server serves it. `npm run test:visual` runs both.

The baselines are only compared in CI's Chrome, so they are made there too. When a screenshot differs from its
baseline, or has none yet, the `visual` job of the Tests workflow fails and uploads the `visual-screenshots` artifact:
`<name>-actual.png` and `<name>-diff.png` for a difference, and `<name>-reference.png`, the new image, for a missing
baseline. The pull request comment shows them. To accept a new look, look at the images and add the
`accept-screenshots` label to the pull request: it commits the new ones as the baselines without running CI again. Pull
the branch afterwards. A push by hand that only changes baselines skips lint and the unit tests.

## Finding the tests for a pull request

The pull request comment (made by `scripts/screenshot-comment.ts`) has a **Tests for this change** section: it maps the
files the PR changes to features with `scripts/e2e-areas.ts`, and lists those features' tests with their result and a
link to each in the Playwright report. In the report itself, type a tag such as `@update` in the search box to see one
feature's tests.

When you add a feature:

1. Add an area for it to `scripts/e2e-areas.ts` (its source files and a tag), so changes to it find its tests.
2. Add a row for it to the test map above.
3. Tag its spec file with the same tag. A feature with an area but no tests shows up in the comment as _no browser
   test covers it yet_: that is on purpose, and the unit tests in `scripts/e2e-areas.test.ts` keep the tags, areas and
   this map in step.

## Traces

CI runs every test in one job, four at a time. Each test runs once, with no retries, so a flaky test fails the run. CI records no traces, because tracing every test
took a third or more of the run. For a report with a trace of every test, dispatch the workflow on a branch:
`gh workflow run e2e.yml --ref <branch>` (or **Run workflow** on the E2E workflow's page), then download the run's
`playwright-report` artifact and open it with `npx playwright show-report`. Locally, a failed test keeps its trace.
