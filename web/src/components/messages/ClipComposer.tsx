import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { Circle, Mic, RotateCcw, Send, Square, Video, X } from 'lucide-react';
import {
  ClipRecorder,
  clipTime,
  MAX_CLIP_MS,
  microphoneProblem,
  openMicrophone,
  pictureTrack
} from '../../clips/recorder';
import type { MicrophoneProblem, Recording } from '../../clips/recorder';
import { clipRecipients, sendClip } from '../../countdown/clips';
import type { ClipKind, ClipRecipient, SendResult } from '../../countdown/clips';
import type { StringId } from '../../i18n/strings';
import { useT } from '../../i18n/translate';
import { CLIP_CAMERA_STREAM } from '../../utils/kioskCamera';
import ClipPlayback from './ClipPlayback';
import RecipientPicker from './RecipientPicker';

const PROBLEMS: Record<MicrophoneProblem, StringId> = {
  'no-microphone': 'messages.no_microphone',
  'not-allowed': 'messages.mic_not_allowed',
  failed: 'messages.mic_failed'
};

const SEND_PROBLEMS: Record<'too-big' | 'rejected' | 'failed', StringId> = {
  'too-big': 'messages.send_too_big',
  rejected: 'messages.send_failed',
  failed: 'messages.send_failed'
};

/** How loud the microphone is, from 0 to 1, read ten times a second; null without Web Audio (or a microphone). */
function useMicLevel(stream: MediaStream | null): number | null {
  const [level, setLevel] = useState<number | null>(null);
  useEffect(() => {
    if (!stream || typeof AudioContext === 'undefined') return;
    const context = new AudioContext();
    const analyser = context.createAnalyser();
    analyser.fftSize = 512;
    context.createMediaStreamSource(stream).connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    const timer = setInterval(() => {
      analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (const sample of samples) sum += sample * sample;
      // A speaking voice is around 0.05 to 0.2 RMS; the meter fills at about 0.25.
      setLevel(Math.min(1, Math.sqrt(sum / samples.length) * 4));
    }, 100);
    return () => {
      clearInterval(timer);
      void context.close().catch(() => null);
    };
  }, [stream]);
  return stream ? level : null;
}

/**
 * Recording: the microphone (and for a video the camera's picture, mirrored so it moves as the person does) opened at
 * once, with a meter of how loud the microphone is; then the record button, a countdown from 60 seconds and the stop
 * button. The recording stops by itself at 60 seconds and goes to `onRecorded`.
 */
function RecordStep({
  kind,
  onRecorded,
  onSound,
  onCancel
}: Readonly<{
  kind: ClipKind;
  onRecorded: (recording: Recording) => void;
  onSound: () => void;
  onCancel: () => void;
}>) {
  const t = useT();
  const [mic, setMic] = useState<MediaStream | null>(null);
  const [problem, setProblem] = useState<MicrophoneProblem | null>(null);
  const [hasPicture, setHasPicture] = useState(false);
  const [pictureFailed, setPictureFailed] = useState(false);
  const [elapsedMs, setElapsedMs] = useState<number | null>(null);
  const pictureRef = useRef<HTMLImageElement>(null);
  const recordingRef = useRef<{ recorder: ClipRecorder; stopPicture?: () => void } | null>(null);
  const onRecordedRef = useRef(onRecorded);
  useEffect(() => {
    onRecordedRef.current = onRecorded;
  });
  const level = useMicLevel(mic);

  useEffect(() => {
    let isOver = false;
    let stream: MediaStream | null = null;
    openMicrophone()
      .then(opened => {
        if (isOver) {
          for (const track of opened.getTracks()) track.stop();
          return;
        }
        stream = opened;
        setMic(opened);
      })
      .catch((error: unknown) => {
        if (!isOver) setProblem(microphoneProblem(error));
      });
    // Set here rather than in the JSX, so StrictMode's second run turns the camera on again after its cleanup.
    const picture = pictureRef.current;
    if (picture) picture.src = CLIP_CAMERA_STREAM;
    return () => {
      isOver = true;
      const recording = recordingRef.current;
      recordingRef.current = null;
      recording?.recorder.cancel();
      recording?.stopPicture?.();
      const tracks = stream?.getTracks() ?? [];
      for (const track of tracks) track.stop();
      // Ends the camera's request, which turns it off.
      picture?.removeAttribute('src');
    };
  }, []);

  const recording = elapsedMs !== null;
  useEffect(() => {
    if (!recording) return;
    const timer = setInterval(() => setElapsedMs(recordingRef.current?.recorder.elapsed() ?? 0), 250);
    return () => clearInterval(timer);
  }, [recording]);

  const start = () => {
    if (!mic || recordingRef.current) return;
    let stream = mic;
    let stopPicture: (() => void) | undefined;
    const picture = pictureRef.current;
    if (kind === 'video' && picture) {
      const drawn = pictureTrack(picture);
      stream = new MediaStream([drawn.track, ...mic.getAudioTracks()]);
      stopPicture = drawn.stop;
    }
    onSound();
    let recorder: ClipRecorder;
    try {
      recorder = new ClipRecorder(stream, kind, done => {
        stopPicture?.();
        recordingRef.current = null;
        setElapsedMs(null);
        onRecordedRef.current(done);
      });
    } catch (error) {
      // The browser would not record the stream: the camera's picture stops being drawn, and the page says so.
      stopPicture?.();
      setProblem(microphoneProblem(error));
      return;
    }
    recordingRef.current = { recorder, ...(stopPicture && { stopPicture }) };
    setElapsedMs(0);
  };

  const ready = mic !== null && (kind === 'audio' || hasPicture);
  const leftMs = MAX_CLIP_MS - (elapsedMs ?? 0);
  return (
    <div className="clip-record" data-kind={kind}>
      {kind === 'video' ? (
        <img
          ref={pictureRef}
          crossOrigin="anonymous"
          alt={t('messages.camera_picture')}
          className="clip-picture clip-camera"
          onLoad={() => setHasPicture(true)}
          onError={() => setPictureFailed(true)}
        />
      ) : (
        <div className="clip-voice" aria-hidden="true">
          <Mic className="lucide" />
        </div>
      )}
      {problem && (
        <p role="alert" className="clip-problem">
          {t(PROBLEMS[problem])}
        </p>
      )}
      {pictureFailed && (
        <p role="alert" className="clip-problem">
          {t('messages.no_camera_picture')}
        </p>
      )}
      <div className="clip-record-bar">
        <button type="button" className="clip-round clip-cancel" aria-label={t('common.cancel')} onClick={onCancel}>
          <X className="lucide" aria-hidden="true" />
        </button>
        {recording ? (
          <button
            type="button"
            className="clip-round clip-stop"
            aria-label={t('messages.stop')}
            onClick={() => recordingRef.current?.recorder.stop()}
          >
            <Square className="lucide" aria-hidden="true" />
          </button>
        ) : (
          <button
            type="button"
            className="clip-round clip-record-button"
            aria-label={t('messages.record')}
            disabled={!ready}
            onClick={start}
          >
            <Circle className="lucide" aria-hidden="true" />
          </button>
        )}
        <div className="clip-record-status">
          {recording ? (
            <span className="clip-countdown" role="timer" aria-live="off">
              {t('messages.left', { time: clipTime(leftMs + 999) })}
            </span>
          ) : (
            <span className="clip-countdown">{clipTime(MAX_CLIP_MS)}</span>
          )}
          {level !== null && (
            <span
              className="clip-meter"
              role="meter"
              aria-label={t('messages.mic_level')}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(level * 100)}
              style={{ '--level': level } as CSSProperties}
            />
          )}
        </div>
      </div>
      {recording && (
        <div
          className="clip-record-progress"
          style={{ '--progress': elapsedMs / MAX_CLIP_MS } as CSSProperties}
          aria-hidden="true"
        />
      )}
    </div>
  );
}

/** Choosing the tablets to send to, and sending. */
function SendStep({
  recording,
  onSent,
  onBack
}: Readonly<{ recording: Recording; onSent: (names: string[]) => void; onBack: () => void }>) {
  const t = useT();
  const [tablets, setTablets] = useState<readonly ClipRecipient[] | 'loading' | 'failed'>('loading');
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<StringId | null>(null);
  const [asked, setAsked] = useState(0);
  const isLeftRef = useRef(false);
  useEffect(() => {
    isLeftRef.current = false;
    return () => {
      isLeftRef.current = true;
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void clipRecipients(controller.signal).then(answer => {
      if (controller.signal.aborted) return;
      setTablets(typeof answer === 'string' || answer === null ? 'failed' : answer);
      // With one other tablet there is nothing to choose.
      if (typeof answer === 'object' && answer?.length === 1 && answer[0]) setPicked(new Set([answer[0].deviceId]));
    });
    return () => controller.abort();
  }, [asked]);

  const send = async () => {
    if (typeof tablets === 'string') return;
    setSending(true);
    setFailure(null);
    const result: SendResult = await sendClip({ ...recording, recipients: [...picked] });
    if (isLeftRef.current) return;
    setSending(false);
    if ('error' in result) {
      setFailure(SEND_PROBLEMS[result.error]);
      return;
    }
    const sentTo = new Set(result.sentTo);
    onSent(tablets.filter(tablet => sentTo.has(tablet.deviceId)).map(tablet => tablet.name));
  };

  let body;
  if (tablets === 'loading') body = <p className="clip-note">{t('messages.loading_tablets')}</p>;
  else if (tablets === 'failed') {
    body = (
      <div className="clip-note">
        <p role="alert">{t('messages.recipients_failed')}</p>
        <button type="button" className="button button-secondary" onClick={() => setAsked(count => count + 1)}>
          {t('common.try_again')}
        </button>
      </div>
    );
  } else if (tablets.length === 0) body = <p className="clip-note">{t('messages.no_recipients')}</p>;
  else body = <RecipientPicker tablets={tablets} picked={picked} onChange={setPicked} />;

  return (
    <div className="clip-send">
      <h2 className="clip-heading">{t('messages.choose_recipients')}</h2>
      {body}
      {failure && (
        <p role="alert" className="clip-problem">
          {t(failure)}
        </p>
      )}
      <div className="clip-actions">
        <button type="button" className="clip-action" onClick={onBack} disabled={sending}>
          <RotateCcw className="lucide" aria-hidden="true" />
          {t('common.back')}
        </button>
        <button
          type="button"
          className="clip-action clip-action-main"
          disabled={sending || picked.size === 0}
          onClick={() => void send()}
        >
          <Send className="lucide" aria-hidden="true" />
          {sending ? t('messages.sending') : t('messages.send', { count: picked.size })}
        </button>
      </div>
    </div>
  );
}

/**
 * A new message: Voice or Video (Video only on a kiosk with a camera), recorded for up to 60 seconds, played back, and
 * recorded again or sent to the tablets picked. `onSound` is told when the page is about to record or play, so the
 * music can pause; `onSent` gets the names of the tablets it went to.
 */
export default function ClipComposer({
  hasCamera,
  onClose,
  onSent,
  onSound
}: Readonly<{ hasCamera: boolean; onClose: () => void; onSent: (names: string[]) => void; onSound: () => void }>) {
  type Stage =
    | { step: 'choose' }
    | { step: 'record'; kind: ClipKind; take: number }
    | { step: 'preview' | 'send'; recording: Recording; url: string };
  const t = useT();
  const [stage, setStage] = useState<Stage>({ step: 'choose' });
  const url = 'url' in stage ? stage.url : null;
  useEffect(
    () => () => {
      if (url) URL.revokeObjectURL(url);
    },
    [url]
  );

  if (stage.step === 'record') {
    return (
      <RecordStep
        key={stage.take}
        kind={stage.kind}
        onSound={onSound}
        onCancel={() => setStage({ step: 'choose' })}
        onRecorded={recording => setStage({ step: 'preview', recording, url: URL.createObjectURL(recording.blob) })}
      />
    );
  }
  if (stage.step === 'preview') {
    const again = () => setStage({ step: 'record', kind: stage.recording.kind, take: Date.now() });
    return (
      <div className="clip-preview">
        <ClipPlayback
          src={stage.url}
          kind={stage.recording.kind}
          durationMs={stage.recording.durationMs}
          onPlay={onSound}
        />
        <div className="clip-actions">
          <button type="button" className="clip-action" onClick={onClose}>
            <X className="lucide" aria-hidden="true" />
            {t('common.cancel')}
          </button>
          <button type="button" className="clip-action" onClick={again}>
            <RotateCcw className="lucide" aria-hidden="true" />
            {t('messages.record_again')}
          </button>
          <button
            type="button"
            className="clip-action clip-action-main"
            onClick={() => setStage({ ...stage, step: 'send' })}
          >
            <Send className="lucide" aria-hidden="true" />
            {t('messages.next')}
          </button>
        </div>
      </div>
    );
  }
  if (stage.step === 'send') {
    return (
      <SendStep recording={stage.recording} onSent={onSent} onBack={() => setStage({ ...stage, step: 'preview' })} />
    );
  }
  return (
    <div className="clip-choose">
      <h2 className="clip-heading">{t('messages.choose_kind')}</h2>
      <div className="clip-kinds">
        <button
          type="button"
          className="clip-kind"
          onClick={() => setStage({ step: 'record', kind: 'audio', take: 0 })}
        >
          <Mic className="lucide" aria-hidden="true" />
          {t('messages.voice')}
        </button>
        {hasCamera && (
          <button
            type="button"
            className="clip-kind"
            onClick={() => setStage({ step: 'record', kind: 'video', take: 0 })}
          >
            <Video className="lucide" aria-hidden="true" />
            {t('messages.video')}
          </button>
        )}
      </div>
      <button type="button" className="clip-action" onClick={onClose}>
        <X className="lucide" aria-hidden="true" />
        {t('common.cancel')}
      </button>
    </div>
  );
}
