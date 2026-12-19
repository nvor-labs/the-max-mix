// The requests for the speakers PipeWire plays on:
//   GET  /speakers          {"speakers": ["Kitchen", …]}   the AirPlay and Bluetooth sinks PipeWire made, by name,
//                           plus {"volumes": {"Kitchen": 40, …}}, each speaker's volume in percent, and
//                           {"outputs": [{"id", "name", "kind", "address"?, "volume", "linked"}, …]}: each sink by its
//                           PipeWire node name, "airplay" or "bluetooth", a Bluetooth speaker's address, its volume in
//                           percent or null, and whether the music goes to it now (speakers.ts)
//   POST /audio/route       {"outputs": [id, …]}           route the sound to those outputs (none: the Pi's own output);
//                           {"speakers": [name, …]} still works
//   POST /audio/volume      {"output": id, "volume": 40}   set one output's volume (404: not on the network);
//                           {"speaker": name, …} still works
import type { IncomingMessage } from 'node:http';
import type { Deps } from '../deps.ts';
import { parseJsonBody } from '../http.ts';
import type { Graph } from '../pipewire.ts';
import { speakerSinks, validVolume } from '../speakers.ts';

/** The speaker sinks' names, sorted, once each. */
export const speakerNames = (graph: Graph): string[] =>
  [...new Set(speakerSinks(graph).map(node => node.description))].toSorted((a, b) => a.localeCompare(b));

/** Each AirPlay speaker's volume in percent, for the ones that report one. */
export function speakerVolumes(graph: Graph): Record<string, number> {
  const volumes: Record<string, number> = {};
  for (const node of speakerSinks(graph)) {
    if (node.volume !== null) volumes[node.description] ??= Math.round(node.volume * 100);
  }
  return volumes;
}

/** Sets one output's volume from the body of POST /audio/volume; the status to answer with. */
export async function volumeStatus(request: IncomingMessage, deps: Deps): Promise<number> {
  const body = validVolume(await parseJsonBody(request));
  if (!body) return 400;
  return (await deps.setVolume(body.target, body.volume)) === 0 ? 404 : 204;
}
