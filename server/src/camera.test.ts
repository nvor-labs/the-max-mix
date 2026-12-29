import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  Camera,
  cameraSensor,
  CLIP_STREAM_COMMAND,
  EXIT_WAIT_MS,
  FIND_WEBCAMS,
  FrameSplitter,
  KILL_AFTER_MS,
  RECHECK_MS,
  scanCommand,
  webcamCommand
} from './camera.ts';
import type { CameraProcess, Viewer } from './camera.ts';
import type { Result, Run } from './run-command.ts';

/** For a camera without settings of its own, or one not asked about yet. */
const STREAM_COMMAND = scanCommand(undefined);

// rpicam-hello --list-cameras on the-max-mix-max (Pi 5, Waveshare RPI-HMI-101D) on 2026-11-26.
const LISTED = `Available cameras
-----------------
0 : ov5647 [2592x1944 10-bit GBRG] (/base/axi/pcie@1000120000/rp1/i2c@80000/ov5647@36)
    Modes: 'SGBRG10_CSI2P' : 640x480 [62.50 fps - (16, 0)/2560x1920 crop]
`;

/** The list of a kiosk whose camera has `sensor`. */
const listed = (sensor: string) => LISTED.replaceAll('ov5647', () => sensor);

// The 8MP USB webcam, as udev links it on the-max-mix (Pi 5).
const WEBCAM = '/dev/v4l/by-id/usb-8MP_USB_Camera_8MP_USB_Camera_2022051301-video-index0';
const FORMATS = `\tType: Video Capture

\t[0]: 'MJPG' (Motion-JPEG, compressed)
\t[1]: 'YUYV' (YUYV 4:2:2)
`;

const jpeg = (...body: number[]) => Buffer.from([0xff, 0xd8, ...body, 0xff, 0xd9]);

const answers =
  (result: Partial<Result>): Run =>
  () =>
    Promise.resolve({ code: 0, stdout: '', stderr: '', ...result });

/** A Pi with no ribbon-cable camera and these webcams plugged in, each with what it says its formats are. */
const withWebcams =
  (webcams: Map<string, string>): Run =>
  argv => {
    const result = { code: 0, stdout: '', stderr: '' };
    if (argv[0] === 'rpicam-hello') return Promise.resolve({ ...result, stdout: 'No cameras available!\n' });
    if (argv[0] === 'find') return Promise.resolve({ ...result, stdout: [...webcams.keys(), ''].join('\n') });
    return Promise.resolve({ ...result, stdout: webcams.get(argv[2] ?? '') ?? '' });
  };

/**
 * Stands in for rpicam-vid: the test sends what it would write, and ends it. One that `lingers` takes its time to quit
 * (`exit`), and one that is `stuck` ignores SIGTERM too.
 */
function fakeProcess(how: 'quits' | 'lingers' | 'stuck' = 'quits') {
  const onData: ((chunk: Buffer) => void)[] = [];
  const onEnd: Record<'close' | 'error', (() => void)[]> = { close: [], error: [] };
  const emit = (event: 'close' | 'error') => {
    const listeners = onEnd[event];
    for (const listener of listeners) listener();
  };
  const kill = vi.fn((signal?: NodeJS.Signals) => {
    if (how === 'quits' || (how === 'lingers' && signal === 'SIGKILL')) emit('close');
  });
  const process: CameraProcess = {
    stdout: {
      on: (_event, listener) => {
        onData.push(listener);
      }
    },
    on: (event, listener) => {
      onEnd[event].push(listener);
    },
    kill
  };
  const write = (chunk: Buffer) => {
    for (const listener of onData) listener(chunk);
  };
  return {
    process,
    kill,
    write,
    fail: () => {
      emit('error');
    },
    exit: () => {
      emit('close');
    }
  };
}

function viewer() {
  const frames: Buffer[] = [];
  const end = vi.fn();
  const watching: Viewer = {
    frame: frame => {
      frames.push(frame);
    },
    end
  };
  return { watching, frames, end };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('cameraSensor', () => {
  it('names the sensor of the camera in the list', () => {
    expect(cameraSensor(LISTED)).toBe('ov5647');
    expect(cameraSensor(listed('imx708_noir'))).toBe('imx708_noir');
  });

  it('names the first of two, which is the one rpicam-vid reads', () => {
    expect(cameraSensor(`${listed('imx708')}1 : ov5647 [2592x1944 10-bit GBRG] (/base/axi)\n`)).toBe('imx708');
  });

  it('finds none when there is none', () => {
    expect(cameraSensor('No cameras available!\n')).toBeUndefined();
    expect(cameraSensor('')).toBeUndefined();
  });
});

/** What `command` has after `option`. */
const valueOf = (command: readonly string[], option: string) => command[command.indexOf(option) + 1];

describe('scanCommand', () => {
  it.each(['imx708', 'imx708_noir', 'imx708_wide'])('has the settings of the Camera Module 3 for %s', sensor => {
    const command = scanCommand(sensor);
    expect(valueOf(command, '--ev')).toBe('-0.5');
    expect(valueOf(command, '--metering')).toBe('average');
    expect(valueOf(command, '--contrast')).toBe('1.5');
  });

  it.each(['ov5647', 'imx219', undefined])('is only darker than the camera would choose for %s', sensor => {
    const command = scanCommand(sensor);
    expect(valueOf(command, '--ev')).toBe('-1.5');
    expect(command).not.toContain('--metering');
    expect(command).not.toContain('--contrast');
  });
});

describe('FrameSplitter', () => {
  it('cuts frames that arrive whole, in pieces and several at once', () => {
    const splitter = new FrameSplitter();
    const first = jpeg(1, 2, 3);
    const second = jpeg(4);
    expect(splitter.push(first)).toEqual([first]);
    expect(splitter.push(first.subarray(0, 3))).toEqual([]);
    const restAndMore = Buffer.concat([first.subarray(3), second, second.subarray(0, 1)]);
    expect(splitter.push(restAndMore)).toEqual([first, second]);
    expect(splitter.push(second.subarray(1))).toEqual([second]);
  });

  it('skips what is not a frame', () => {
    const splitter = new FrameSplitter();
    expect(splitter.push(Buffer.from('noise'))).toEqual([]);
    const noiseThenFrame = Buffer.concat([Buffer.from('more'), jpeg(9)]);
    expect(splitter.push(noiseThenFrame)).toEqual([jpeg(9)]);
  });
});

describe('Camera', () => {
  it('asks once whether there is a camera', async () => {
    const run = vi.fn(answers({ stdout: LISTED }));
    const camera = new Camera(run, vi.fn());
    await expect(camera.available()).resolves.toBe(true);
    await expect(camera.available()).resolves.toBe(true);
    expect(run).toHaveBeenCalledOnce();
    expect(run.mock.calls[0]?.[0]).toEqual(['rpicam-hello', '--list-cameras']);
  });

  it('has none when the list is empty or rpicam-hello is missing', async () => {
    const empty = new Camera(answers({ stdout: 'No cameras available!\n' }), vi.fn());
    await expect(empty.available()).resolves.toBe(false);
    const missing = new Camera(answers({ code: 127, stderr: 'spawn ENOENT' }), vi.fn());
    await expect(missing.available()).resolves.toBe(false);
  });

  it('asks again a minute after it found none, in case that was a passing failure', async () => {
    vi.useFakeTimers();
    const list = vi
      .fn<Run>()
      .mockResolvedValueOnce({ code: 1, stdout: '', stderr: 'timed out' })
      .mockRejectedValueOnce(new Error('spawn failed'))
      .mockResolvedValue({ code: 0, stdout: LISTED, stderr: '' });
    const noWebcams = withWebcams(new Map());
    const camera = new Camera(argv => (argv[0] === 'rpicam-hello' ? list(argv) : noWebcams(argv)), vi.fn());
    await expect(camera.available()).resolves.toBe(false);
    await vi.advanceTimersByTimeAsync(RECHECK_MS - 1);
    await expect(camera.available()).resolves.toBe(false);
    expect(list).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    await expect(camera.available()).resolves.toBe(false);
    await vi.advanceTimersByTimeAsync(RECHECK_MS);
    await expect(camera.available()).resolves.toBe(true);
    await vi.advanceTimersByTimeAsync(10 * RECHECK_MS);
    await expect(camera.available()).resolves.toBe(true);
    expect(list).toHaveBeenCalledTimes(3);
  });

  it('reads a USB webcam when there is no other camera, in either mode', async () => {
    const run = vi.fn(withWebcams(new Map([[WEBCAM, FORMATS]])));
    const start = vi.fn(() => fakeProcess().process);
    const camera = new Camera(run, start);
    await expect(camera.available()).resolves.toBe(true);
    expect(run.mock.calls.map(([argv]) => argv)).toEqual([
      ['rpicam-hello', '--list-cameras'],
      [...FIND_WEBCAMS],
      ['v4l2-ctl', '--device', WEBCAM, '--list-formats']
    ]);
    camera.watch(viewer().watching)();
    camera.watch(viewer().watching, 'clip');
    expect(start.mock.calls).toEqual([[webcamCommand(WEBCAM, 'scan')], [webcamCommand(WEBCAM, 'clip')]]);
  });

  it('notices a webcam plugged in or out the next time it is asked', async () => {
    const webcams = new Map<string, string>();
    const camera = new Camera(withWebcams(webcams), vi.fn());
    await expect(camera.available()).resolves.toBe(false);
    webcams.set(WEBCAM, FORMATS);
    await expect(camera.available()).resolves.toBe(true);
    webcams.clear();
    await expect(camera.available()).resolves.toBe(false);
  });

  it('passes over a webcam that does not make JPEGs', async () => {
    const raw = '/dev/v4l/by-id/usb-0_Raw-video-index0';
    const webcams = new Map([[raw, "\t[0]: 'YUYV' (YUYV 4:2:2)\n"]]);
    const start = vi.fn(() => fakeProcess().process);
    const camera = new Camera(withWebcams(webcams), start);
    await expect(camera.available()).resolves.toBe(false);
    webcams.set(WEBCAM, FORMATS);
    await expect(camera.available()).resolves.toBe(true);
    camera.watch(viewer().watching);
    expect(start).toHaveBeenCalledExactlyOnceWith(webcamCommand(WEBCAM, 'scan'));
  });

  it('runs one rpicam-vid for everyone watching, and stops it when the last one leaves', () => {
    const { process, kill, write } = fakeProcess();
    const start = vi.fn(() => process);
    const camera = new Camera(answers({}), start);
    const first = viewer();
    const second = viewer();
    const stopFirst = camera.watch(first.watching);
    const stopSecond = camera.watch(second.watching);
    expect(start).toHaveBeenCalledExactlyOnceWith(STREAM_COMMAND);
    write(jpeg(1));
    expect(first.frames).toEqual([jpeg(1)]);
    expect(second.frames).toEqual([jpeg(1)]);
    stopFirst();
    expect(kill).not.toHaveBeenCalled();
    write(jpeg(2));
    expect(first.frames).toHaveLength(1);
    expect(second.frames).toHaveLength(2);
    stopSecond();
    expect(kill).toHaveBeenCalledOnce();
    // Whoever left by themselves is not told that the camera stopped.
    expect(second.end).not.toHaveBeenCalled();
  });

  it('reads a code with the settings for its camera, and a video message as that camera chooses', async () => {
    const start = vi.fn(() => fakeProcess().process);
    const camera = new Camera(answers({ stdout: listed('imx708_noir') }), start);
    await camera.available();
    camera.watch(viewer().watching);
    camera.watch(viewer().watching, 'clip');
    expect(start.mock.calls).toEqual([[scanCommand('imx708_noir')], [CLIP_STREAM_COMMAND]]);
  });

  it('starts it again for the next one to watch', () => {
    const start = vi.fn(() => fakeProcess().process);
    const camera = new Camera(answers({}), start);
    camera.watch(viewer().watching)();
    camera.watch(viewer().watching);
    expect(start).toHaveBeenCalledTimes(2);
  });

  it('starts it again in the mode a new viewer asks for, and they all get that picture', () => {
    const scan = fakeProcess();
    const clip = fakeProcess();
    const start = vi.fn().mockReturnValueOnce(scan.process).mockReturnValueOnce(clip.process);
    const camera = new Camera(answers({}), start);
    const first = viewer();
    const second = viewer();
    camera.watch(first.watching);
    camera.watch(second.watching, 'clip');
    expect(start.mock.calls).toEqual([[STREAM_COMMAND], [CLIP_STREAM_COMMAND]]);
    expect(scan.kill).toHaveBeenCalledOnce();
    // The first rpicam-vid ending is not the camera stopping.
    scan.fail();
    expect(first.end).not.toHaveBeenCalled();
    clip.write(jpeg(1));
    expect(first.frames).toEqual([jpeg(1)]);
    expect(second.frames).toEqual([jpeg(1)]);
    camera.watch(viewer().watching, 'clip');
    expect(start).toHaveBeenCalledTimes(2);
  });

  it('starts the new rpicam-vid only once the old one has let go of the camera', () => {
    vi.useFakeTimers();
    const scan = fakeProcess('lingers');
    const clip = fakeProcess();
    const start = vi.fn().mockReturnValueOnce(scan.process).mockReturnValueOnce(clip.process);
    const camera = new Camera(answers({}), start);
    const first = viewer();
    camera.watch(first.watching);
    camera.watch(viewer().watching, 'clip');
    camera.watch(viewer().watching, 'clip');
    expect(scan.kill).toHaveBeenCalledExactlyOnceWith();
    expect(start).toHaveBeenCalledOnce();
    // What the old one still writes as it quits is not the new mode's picture.
    scan.write(jpeg(9));
    scan.exit();
    expect(start.mock.calls).toEqual([[STREAM_COMMAND], [CLIP_STREAM_COMMAND]]);
    expect(first.end).not.toHaveBeenCalled();
    clip.write(jpeg(1));
    expect(first.frames).toEqual([jpeg(1)]);
  });

  it('waits for the old one when the camera is turned off and straight on again, and kills one that will not quit', () => {
    vi.useFakeTimers();
    const old = fakeProcess('lingers');
    const next = fakeProcess();
    const start = vi.fn().mockReturnValueOnce(old.process).mockReturnValueOnce(next.process);
    const camera = new Camera(answers({}), start);
    camera.watch(viewer().watching)();
    camera.watch(viewer().watching, 'clip');
    expect(start).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(KILL_AFTER_MS - 1);
    expect(old.kill).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1);
    expect(old.kill).toHaveBeenLastCalledWith('SIGKILL');
    expect(start.mock.calls).toEqual([[STREAM_COMMAND], [CLIP_STREAM_COMMAND]]);
  });

  it('starts the new one anyway when the old one never ends', () => {
    vi.useFakeTimers();
    const stuck = fakeProcess('stuck');
    const next = fakeProcess();
    const start = vi.fn().mockReturnValueOnce(stuck.process).mockReturnValueOnce(next.process);
    const camera = new Camera(answers({}), start);
    camera.watch(viewer().watching);
    camera.watch(viewer().watching, 'clip');
    vi.advanceTimersByTime(EXIT_WAIT_MS - 1);
    expect(start).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1);
    expect(start).toHaveBeenCalledTimes(2);
    // The stuck one ending late changes nothing.
    stuck.exit();
    camera.watch(viewer().watching, 'clip');
    expect(start).toHaveBeenCalledTimes(2);
  });

  it('starts nothing when everyone left while the old one was quitting', () => {
    vi.useFakeTimers();
    const old = fakeProcess('lingers');
    const start = vi.fn().mockReturnValueOnce(old.process);
    const camera = new Camera(answers({}), start);
    const stopFirst = camera.watch(viewer().watching);
    const stopSecond = camera.watch(viewer().watching, 'clip');
    stopFirst();
    stopSecond();
    old.exit();
    vi.advanceTimersByTime(EXIT_WAIT_MS);
    expect(start).toHaveBeenCalledOnce();
  });

  it('turns the camera off after the longest it may stay on, and tells whoever watches', () => {
    vi.useFakeTimers();
    const { process, kill } = fakeProcess();
    const start = vi
      .fn()
      .mockReturnValueOnce(process)
      .mockImplementation(() => fakeProcess().process);
    const camera = new Camera(answers({}), start, 1000);
    const watching = viewer();
    camera.watch(watching.watching);
    vi.advanceTimersByTime(999);
    expect(kill).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(kill).toHaveBeenCalledOnce();
    expect(watching.end).toHaveBeenCalledOnce();
    expect(start).toHaveBeenCalledOnce();
  });

  it('tells whoever watches when rpicam-vid would not start', () => {
    const { process, fail } = fakeProcess();
    const camera = new Camera(answers({}), () => process);
    const watching = viewer();
    camera.watch(watching.watching);
    fail();
    expect(watching.end).toHaveBeenCalledOnce();
  });
});
