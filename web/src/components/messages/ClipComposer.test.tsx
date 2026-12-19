import { act, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClipRecorder, openMicrophone, pictureTrack } from '../../clips/recorder';
import type { Recording } from '../../clips/recorder';
import { clipRecipients, sendClip } from '../../countdown/clips';
import ClipComposer from './ClipComposer';

vi.mock('../../countdown/clips', () => ({ clipRecipients: vi.fn(), sendClip: vi.fn() }));
vi.mock('../../clips/recorder', async importOriginal => {
  const actual = await importOriginal<typeof import('../../clips/recorder')>();
  return { ...actual, openMicrophone: vi.fn(), pictureTrack: vi.fn(), ClipRecorder: vi.fn() };
});

const KITCHEN = { deviceId: 'kitchen', name: 'Kitchen' };
const HALLWAY = { deviceId: 'hallway', name: 'hallway' };
const RECORDING: Recording = { blob: new Blob(['clip'], { type: 'audio/webm' }), kind: 'audio', durationMs: 4200 };

const track = (kind: string) => ({ kind, stop: vi.fn() });
let micTracks: ReturnType<typeof track>[];
let finish: (recording: Recording) => void;
const recorder = { elapsed: vi.fn(() => 15_000), stop: vi.fn(), cancel: vi.fn() };

const settle = () => act(() => vi.advanceTimersByTimeAsync(0));

beforeEach(() => {
  vi.useFakeTimers();
  micTracks = [track('audio')];
  vi.mocked(openMicrophone).mockResolvedValue({
    getTracks: () => micTracks,
    getAudioTracks: () => micTracks
  } as unknown as MediaStream);
  vi.mocked(ClipRecorder).mockImplementation(function (
    this: unknown,
    _stream: MediaStream,
    _kind: string,
    onDone: (recording: Recording) => void
  ) {
    finish = onDone;
    return recorder as unknown as ClipRecorder;
  });
  vi.mocked(pictureTrack).mockReturnValue({ track: track('video') as unknown as MediaStreamTrack, stop: vi.fn() });
  vi.stubGlobal(
    'MediaStream',
    class {
      readonly tracks: unknown[];
      constructor(tracks: unknown[]) {
        this.tracks = tracks;
      }
    }
  );
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:clip'), revokeObjectURL: vi.fn() }));
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  vi.mocked(clipRecipients).mockResolvedValue([HALLWAY, KITCHEN]);
  vi.mocked(sendClip).mockResolvedValue({ sentTo: ['kitchen'] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function compose(hasCamera = false, wrapper?: typeof StrictMode) {
  const props = { onClose: vi.fn(), onSent: vi.fn(), onSound: vi.fn() };
  render(<ClipComposer hasCamera={hasCamera} {...props} />, { wrapper });
  return props;
}

async function recordVoice() {
  fireEvent.click(screen.getByRole('button', { name: 'Voice' }));
  await settle();
  fireEvent.click(screen.getByRole('button', { name: 'Record' }));
}

describe('ClipComposer', () => {
  it('offers Video only with a camera', () => {
    compose();
    expect(screen.queryByRole('button', { name: 'Video' })).not.toBeInTheDocument();
    screen.getByRole('button', { name: 'Cancel' }).click();
  });

  it('records a voice with a countdown, plays it back and sends it to the tablets picked', async () => {
    const props = compose();
    await recordVoice();
    expect(props.onSound).toHaveBeenCalled();
    expect(screen.getByRole('timer')).toHaveTextContent('1:00 left');
    await act(() => vi.advanceTimersByTimeAsync(250));
    expect(screen.getByRole('timer')).toHaveTextContent('0:45 left');
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(recorder.stop).toHaveBeenCalled();
    act(() => finish(RECORDING));
    // The microphone is let go once the recording is done.
    expect(micTracks[0]?.stop).toHaveBeenCalled();
    expect(screen.getByText('0:00 / 0:04')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Choose who gets it' }));
    await settle();
    const send = screen.getByRole('button', { name: 'Send' });
    expect(send).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Everyone' }));
    expect(screen.getByRole('button', { name: 'Send to 2 tablets' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'No one' }));
    fireEvent.click(screen.getByRole('button', { name: 'Kitchen' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send to 1 tablet' }));
    await settle();
    expect(sendClip).toHaveBeenCalledWith({ ...RECORDING, recipients: ['kitchen'] });
    expect(props.onSent).toHaveBeenCalledWith(['Kitchen']);
  });

  it('records again, and goes back from the tablets to the recording', async () => {
    compose();
    await recordVoice();
    act(() => finish(RECORDING));
    fireEvent.click(screen.getByRole('button', { name: 'Choose who gets it' }));
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    fireEvent.click(screen.getByRole('button', { name: 'Record again' }));
    await settle();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:clip');
    expect(screen.getByRole('button', { name: 'Record' })).toBeEnabled();
  });

  it('says why a clip did not go, and that there is no one to send to', async () => {
    vi.mocked(sendClip).mockResolvedValue({ error: 'too-big' });
    vi.mocked(clipRecipients).mockResolvedValue([KITCHEN]);
    compose();
    await recordVoice();
    act(() => finish(RECORDING));
    fireEvent.click(screen.getByRole('button', { name: 'Choose who gets it' }));
    await settle();
    // With one other tablet, it is picked already.
    fireEvent.click(screen.getByRole('button', { name: 'Send to 1 tablet' }));
    await settle();
    expect(screen.getByRole('alert')).toHaveTextContent('too big');
  });

  it('says when the other tablets cannot be found, and asks again', async () => {
    vi.mocked(clipRecipients).mockResolvedValue(null);
    compose();
    await recordVoice();
    act(() => finish(RECORDING));
    fireEvent.click(screen.getByRole('button', { name: 'Choose who gets it' }));
    await settle();
    expect(screen.getByRole('alert')).toHaveTextContent('couldn’t be found');
    vi.mocked(clipRecipients).mockResolvedValue([]);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await settle();
    expect(screen.getByText('There are no other tablets to send to yet.')).toBeInTheDocument();
  });

  it('says when there is no microphone', async () => {
    vi.mocked(openMicrophone).mockRejectedValue(new DOMException('', 'NotFoundError'));
    compose();
    fireEvent.click(screen.getByRole('button', { name: 'Voice' }));
    await settle();
    expect(screen.getByRole('alert')).toHaveTextContent('No microphone found');
    expect(screen.getByRole('button', { name: 'Record' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Voice' })).toBeInTheDocument();
  });

  it('records a video from the camera’s picture with the microphone, once the picture is in', async () => {
    compose(true);
    fireEvent.click(screen.getByRole('button', { name: 'Video' }));
    await settle();
    const picture = screen.getByRole('img', { name: 'What the camera sees' });
    expect(picture).toHaveAttribute('src', 'http://127.0.0.1:7341/camera/stream?mode=clip');
    expect(screen.getByRole('button', { name: 'Record' })).toBeDisabled();
    fireEvent.load(picture);
    fireEvent.click(screen.getByRole('button', { name: 'Record' }));
    expect(pictureTrack).toHaveBeenCalledWith(picture);
    const [stream, kind] = vi.mocked(ClipRecorder).mock.calls[0] ?? [];
    expect(kind).toBe('video');
    expect((stream as unknown as { tracks: { kind: string }[] }).tracks.map(item => item.kind)).toEqual([
      'video',
      'audio'
    ]);
    // Leaving midway throws the recording away and turns the camera off.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(recorder.cancel).toHaveBeenCalled();
    expect(picture).not.toHaveAttribute('src');
  });

  it('says when the camera shows no picture', async () => {
    compose(true);
    fireEvent.click(screen.getByRole('button', { name: 'Video' }));
    await settle();
    fireEvent.error(screen.getByRole('img', { name: 'What the camera sees' }));
    expect(screen.getByRole('alert')).toHaveTextContent('The camera isn’t showing a picture.');
  });

  it('lets go of a microphone that opens after it was left', async () => {
    let open: (stream: MediaStream) => void = () => {};
    vi.mocked(openMicrophone).mockReturnValue(
      // The app's lib has no Promise.withResolvers.
      // eslint-disable-next-line unicorn/prefer-promise-with-resolvers -- see above
      new Promise(resolve => {
        open = resolve;
      })
    );
    compose();
    fireEvent.click(screen.getByRole('button', { name: 'Voice' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    open({ getTracks: () => micTracks } as unknown as MediaStream);
    await settle();
    expect(micTracks[0]?.stop).toHaveBeenCalled();
  });

  it('shows how loud the microphone is, and closes its audio when done', async () => {
    const close = vi.fn(() => Promise.resolve());
    vi.stubGlobal(
      'AudioContext',
      class {
        createAnalyser = () => ({
          fftSize: 0,
          getFloatTimeDomainData: (samples: Float32Array) => samples.fill(0.1)
        });
        createMediaStreamSource = () => ({ connect: vi.fn() });
        close = close;
      }
    );
    compose();
    fireEvent.click(screen.getByRole('button', { name: 'Voice' }));
    await settle();
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(screen.getByRole('meter', { name: 'Microphone level' })).toHaveValue(40);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(close).toHaveBeenCalled();
  });

  it('keeps the recording to play back under StrictMode, which runs effects twice in development', async () => {
    compose(false, StrictMode);
    await recordVoice();
    act(() => finish(RECORDING));
    expect(screen.getByText('0:00 / 0:04')).toBeInTheDocument();
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
  });

  it('shows the camera picture under StrictMode, which turns it off and on again', async () => {
    compose(true, StrictMode);
    fireEvent.click(screen.getByRole('button', { name: 'Video' }));
    await settle();
    expect(screen.getByRole('img', { name: 'What the camera sees' })).toHaveAttribute(
      'src',
      'http://127.0.0.1:7341/camera/stream?mode=clip'
    );
  });

  it('says nothing of a clip that was sent after the composer was left', async () => {
    let answer: (result: { sentTo: string[] }) => void = () => {};
    vi.mocked(sendClip).mockReturnValue(
      // eslint-disable-next-line unicorn/prefer-promise-with-resolvers -- the app's lib has no Promise.withResolvers
      new Promise(resolve => {
        answer = resolve;
      })
    );
    vi.mocked(clipRecipients).mockResolvedValue([KITCHEN]);
    const props = { onClose: vi.fn(), onSent: vi.fn(), onSound: vi.fn() };
    const { unmount } = render(<ClipComposer hasCamera={false} {...props} />);
    await recordVoice();
    act(() => finish(RECORDING));
    fireEvent.click(screen.getByRole('button', { name: 'Choose who gets it' }));
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Send to 1 tablet' }));
    unmount();
    answer({ sentTo: ['kitchen'] });
    await settle();
    expect(props.onSent).not.toHaveBeenCalled();
  });

  it('stops drawing the camera picture, and says so, when the recording cannot start', async () => {
    const stopPicture = vi.fn();
    vi.mocked(pictureTrack).mockReturnValue({
      track: track('video') as unknown as MediaStreamTrack,
      stop: stopPicture
    });
    vi.mocked(ClipRecorder).mockImplementation(function () {
      throw new DOMException('', 'NotSupportedError');
    });
    compose(true);
    fireEvent.click(screen.getByRole('button', { name: 'Video' }));
    await settle();
    fireEvent.load(screen.getByRole('img', { name: 'What the camera sees' }));
    fireEvent.click(screen.getByRole('button', { name: 'Record' }));
    expect(stopPicture).toHaveBeenCalledOnce();
    expect(screen.getByRole('alert')).toHaveTextContent('microphone');
    expect(screen.getByRole('button', { name: 'Record' })).toBeEnabled();
  });
});
