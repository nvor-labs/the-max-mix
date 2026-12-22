// Whether a search for speakers can go out on the network, asked before the sonos-ts library's search (sonos-library.ts).
// That search joins SSDP's multicast group as its socket opens, where nothing can catch an error, and with no network
// yet (the Pi has just started, or its Wi-Fi is gone) the kernel has no interface to join it on: ENODEV, which ended the
// whole service. Its restart then left Spotify Soloist off until the app named its person again, ten minutes at most.
import { createSocket } from 'node:dgram';
import type { Socket } from 'node:dgram';

/** The group SSDP searches go to. */
// eslint-disable-next-line sonarjs/no-hardcoded-ip -- SSDP's own address, the same on every network
const SSDP_GROUP = '239.255.255.250';

/** Joins SSDP's group on a socket of its own, as the library's search does, and says whether that worked. */
export function canSearchNetwork(open: () => Socket = () => createSocket('udp4')): Promise<boolean> {
  return new Promise(resolve => {
    const socket = open();
    const done = (isJoined: boolean) => {
      socket.close();
      resolve(isJoined);
    };
    socket.once('error', () => {
      done(false);
    });
    socket.once('listening', () => {
      try {
        socket.addMembership(SSDP_GROUP);
      } catch {
        done(false);
        return;
      }
      done(true);
    });
    socket.bind();
  });
}
