/** What the guide is doing: waiting to know what to say, saying it, nothing, or out of reach. */
export type Mood = 'thinking' | 'talking' | 'idle' | 'asleep';

/**
 * Where the guide stands on the guided setup's screen: a plain shape until Motherboard has a picture. Whatever takes its
 * place, an image or a video, keeps the class, which gives it its size (a box of 5 by 7, standing on the screen's edge).
 */
export default function GuidedCharacter({ mood }: Readonly<{ mood: Mood }>) {
  return <div className={`guided-character is-${mood}`} aria-hidden="true" />;
}
