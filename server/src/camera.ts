// The camera built into the kiosk's screen, for reading a QR code held up to it (the app's Wi-Fi settings) and for the
// picture of a video message (the Messages tab): whether there is one, and its picture as JPEG frames while the app
// shows it. A CSI camera on a Pi 5 is reached through
// libcamera only, which Chromium under Cage cannot open, so rpicam-vid reads it here and the app decodes the frames.
// It runs only while someone is watching, and never longer than MAX_WATCH_MS.
import { spawn } from 'node:child_process';
import { runCommand } from './run-command.ts';
import type { Run } from './run-command.ts';

const LIST_TIMEOUT_MS = 10_000;
/** How long no camera is believed before asking again, since rpicam-hello may fail once (on a busy first boot, say). */
export const RECHECK_MS = 60_000;
/** A stopped rpicam-vid gets this long to quit before it is killed. */
export const KILL_AFTER_MS = 2000;
/**
 * The longest a new rpicam-vid waits for the one before it to end. A Pi 5 camera takes one process at a time, so the new
 * one waits; but one that never ends must not keep the camera off for good.
 */
export const EXIT_WAIT_MS = 5000;
/** The camera goes off after this long however many are watching, so it is never left on. */
const MAX_WATCH_MS = 3 * 60_000;
/** A frame is some hundred kilobytes; more than this without the end of one is not a JPEG stream. */
const MAX_FRAME_BYTES = 8 * 1024 * 1024;

const START_OF_IMAGE = Buffer.from([0xff, 0xd8]);
const END_OF_IMAGE = Buffer.from([0xff, 0xd9]);

/**
 * rpicam-vid's arguments. The sensor's full picture, since a code on a phone held at arm's length is small in it, and
 * darker than the camera would choose: a phone's screen is far brighter than the room, and its code washes out
 * otherwise (the-max-mix-max, 2026-11-26: none of 20 frames read as metered, 6 of 6 at -1.5).
 */
export const STREAM_COMMAND: readonly string[] = [
  'rpicam-vid',
  '--timeout',
  '0',
  '--nopreview',
  '--codec',
  'mjpeg',
  '--width',
  '2592',
  '--height',
  '1944',
  '--framerate',
  '5',
  '--ev',
  '-1.5',
  '--output',
  '-'
];

/**
 * rpicam-vid's arguments for a video message, which the app draws onto a canvas and records: a small picture, at the
 * frame rate it records (web/src/clips/recorder.ts), metered as the camera chooses.
 */
export const CLIP_STREAM_COMMAND: readonly string[] = [
  'rpicam-vid',
  '--timeout',
  '0',
  '--nopreview',
  '--codec',
  'mjpeg',
  '--width',
  '640',
  '--height',
  '480',
  '--framerate',
  '15',
  '--output',
  '-'
];

/** What the picture is for: reading a code (the full picture, slowly) or a video message (small and smooth). */
export type CameraMode = 'scan' | 'clip';

const COMMANDS: Record<CameraMode, readonly string[]> = { scan: STREAM_COMMAND, clip: CLIP_STREAM_COMMAND };

/** A running rpicam-vid, as far as the camera needs one; tests pass a fake. */
export interface CameraProcess {
  stdout: { on: (event: 'data', listener: (chunk: Buffer) => void) => unknown };
  on: (event: 'close' | 'error', listener: () => void) => unknown;
  /** SIGTERM when no signal is given. */
  kill: (signal?: NodeJS.Signals) => unknown;
}

export type Start = (argv: readonly string[]) => CameraProcess;

const COMMAND_ENV = { LC_ALL: 'C', PATH: '/usr/sbin:/usr/bin:/sbin:/bin' };

const startCommand: Start = ([file = '', ...args]) =>
  // The command is the fixed STREAM_COMMAND, found on COMMAND_ENV's PATH.
  // eslint-disable-next-line sonarjs/no-os-command-from-path -- see above
  spawn(file, args, { env: COMMAND_ENV, stdio: ['ignore', 'pipe', 'ignore'] });

/** Whether `rpicam-hello --list-cameras` printed a camera ("0 : ov5647 [2592x1944 …]"). */
export function hasCamera(output: string): boolean {
  return output.split('\n').some(line => /^\d+ : /.test(line.trimStart()));
}

/** Cuts a stream of JPEGs, one after another, into frames. */
export class FrameSplitter {
  private pending: Buffer = Buffer.alloc(0);

  /** The frames `chunk` completes, in order. */
  push(chunk: Buffer): Buffer[] {
    this.pending = this.pending.length === 0 ? chunk : Buffer.concat([this.pending, chunk]);
    const frames: Buffer[] = [];
    for (;;) {
      const start = this.pending.indexOf(START_OF_IMAGE);
      if (start === -1) {
        // Keep a last 0xff, which may be the first half of a start.
        this.pending = this.pending.subarray(Math.max(0, this.pending.length - 1));
        break;
      }
      const end = this.pending.indexOf(END_OF_IMAGE, start + START_OF_IMAGE.length);
      if (end === -1) {
        this.pending = this.pending.length - start > MAX_FRAME_BYTES ? Buffer.alloc(0) : this.pending.subarray(start);
        break;
      }
      frames.push(this.pending.subarray(start, end + END_OF_IMAGE.length));
      this.pending = this.pending.subarray(end + END_OF_IMAGE.length);
    }
    return frames;
  }
}

/** Someone watching the camera: each frame as it comes, and the end when the camera stops by itself. */
export interface Viewer {
  frame: (jpeg: Buffer) => void;
  end: () => void;
}

/** A stopped rpicam-vid that may still hold the camera, and the timers that kill it and stop waiting for it. */
interface Quitting {
  process: CameraProcess;
  kill: NodeJS.Timeout;
  giveUp: NodeJS.Timeout;
}

export class Camera {
  private found: Promise<boolean> | undefined;
  private readonly viewers = new Set<Viewer>();
  /** The rpicam-vid whose frames the viewers get. */
  private running: { process: CameraProcess; mode: CameraMode } | undefined;
  /** The mode the newest viewer asked for. */
  private mode: CameraMode = 'scan';
  /** No new rpicam-vid starts while this one is quitting. */
  private quitting: Quitting | undefined;
  private limit: NodeJS.Timeout | undefined;
  private readonly run: Run;
  private readonly start: Start;
  private readonly maxWatchMs: number;

  constructor(run: Run = runCommand, start: Start = startCommand, maxWatchMs = MAX_WATCH_MS) {
    this.run = run;
    this.start = start;
    this.maxWatchMs = maxWatchMs;
  }

  private async find(): Promise<boolean> {
    try {
      const result = await this.run(['rpicam-hello', '--list-cameras'], '', LIST_TIMEOUT_MS);
      return result.code === 0 && hasCamera(`${result.stdout}\n${result.stderr}`);
    } catch {
      return false;
    }
  }

  private turnOn(mode: CameraMode): void {
    const process = this.start(COMMANDS[mode]);
    const splitter = new FrameSplitter();
    this.running = { process, mode };
    process.stdout.on('data', chunk => {
      if (this.running?.process !== process) return;
      for (const frame of splitter.push(chunk)) for (const viewer of this.viewers) viewer.frame(frame);
    });
    const ended = () => {
      this.quit(process);
      if (this.running?.process !== process) return;
      this.running = undefined;
      clearTimeout(this.limit);
      this.endAll();
    };
    process.on('close', ended);
    // rpicam-vid is missing or would not start.
    process.on('error', ended);
    this.limit = setTimeout(() => {
      // Everyone first, so the camera does not start again for them as this one quits.
      this.endAll();
      this.turnOff();
    }, this.maxWatchMs);
  }

  /** Tells everyone watching that the camera stopped. */
  private endAll(): void {
    const watching = [...this.viewers];
    this.viewers.clear();
    for (const viewer of watching) viewer.end();
  }

  /** Asks rpicam-vid to quit, and kills it when it does not. */
  private stop(process: CameraProcess): void {
    if (this.quitting) {
      clearTimeout(this.quitting.kill);
      clearTimeout(this.quitting.giveUp);
    }
    this.quitting = {
      process,
      kill: setTimeout(() => process.kill('SIGKILL'), KILL_AFTER_MS),
      giveUp: setTimeout(() => {
        this.quit(process);
      }, EXIT_WAIT_MS)
    };
    process.kill();
  }

  /** `process` has ended (or is given up on): the camera starts again for whoever is waiting for it. */
  private quit(process: CameraProcess): void {
    if (this.quitting?.process !== process) return;
    clearTimeout(this.quitting.kill);
    clearTimeout(this.quitting.giveUp);
    this.quitting = undefined;
    if (this.viewers.size > 0 && !this.running) this.turnOn(this.mode);
  }

  private turnOff(): void {
    clearTimeout(this.limit);
    const running = this.running;
    this.running = undefined;
    if (running) this.stop(running.process);
  }

  /**
   * Whether the Pi has a camera. A camera on a ribbon cable is not plugged in while the Pi runs, so one found is kept;
   * none found is asked again after RECHECK_MS, in case rpicam-hello only failed that once.
   */
  available(): Promise<boolean> {
    if (this.found) return this.found;
    const found = this.find();
    this.found = found;
    void found.then(isFound => {
      if (isFound) return;
      setTimeout(() => {
        if (this.found === found) this.found = undefined;
      }, RECHECK_MS);
    });
    return found;
  }

  /**
   * Turns the camera on for `viewer` in `mode`, if it is not on already, or starts it again in `mode` when it is on in
   * the other (whoever watched before then gets the new picture); the function returned stops their watching.
   */
  watch(viewer: Viewer, mode: CameraMode = 'scan'): () => void {
    this.viewers.add(viewer);
    this.mode = mode;
    if (this.running && this.running.mode !== mode) this.turnOff();
    // While an rpicam-vid is still quitting, the camera starts once it has (quit).
    if (!this.running && !this.quitting) this.turnOn(mode);
    return () => {
      this.viewers.delete(viewer);
      if (this.viewers.size === 0) this.turnOff();
    };
  }
}
