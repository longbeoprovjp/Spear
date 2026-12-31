import { SecurityReport } from '../../../plugins/spear/api';

/** How old a relay report may be before we say the relay or tunnel may be down. */
const REPORT_STALE_S = 15 * 60;
/** WireGuard renews keys about every 2 minutes while traffic flows; keepalive keeps it busy. */
const HANDSHAKE_OK_S = 3 * 60;

/** What the last report says about the tunnel; an old one says nothing about now. */
export const relayState = (relay: SecurityReport['relay'], now: number) => {
  const r = relay.report;
  const age = relay.received ? now - relay.received : undefined;
  const stale = age === undefined || age > REPORT_STALE_S;
  const peer = r?.wireguard.peers?.[0];
  const hsAge = peer?.latest_handshake && r ? r.generated - peer.latest_handshake : undefined;
  const connected = !!r?.wireguard.up && hsAge !== undefined && hsAge < HANDSHAKE_OK_S;
  let tunnel: 'connected' | 'disconnected' | 'unknown' = connected ? 'connected' : 'disconnected';
  if (stale) tunnel = 'unknown';
  return { age, stale, peer, hsAge, tunnel };
};
