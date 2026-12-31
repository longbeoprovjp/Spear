// Spear: Settings -> Security (admins only). Who tried to log in, scan or probe the server: failed
// and blocked logins, locked accounts, scans for things like /wp-admin or /.env, and the
// addresses behind them. Data: Caddy's access log of requests without a signed-in session,
// plus the login guard (api/src/security.rs, api/src/login.rs).
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Box,
  Button,
  Chip,
  color,
  config,
  Icon,
  IconButton,
  Icons,
  Scroll,
  Spinner,
  Text,
  toRem,
} from 'folds';
import { Page, PageContent, PageHeader } from '../../../components/page';
import { SequenceCard } from '../../../components/sequence-card';
import { SequenceCardStyle } from '../styles.css';
import { useClient } from '../../../hooks/useClient';
import { getSecurityReport, SecurityKind, SecurityReport } from '../../../plugins/spear/api';

const RANGES = [
  { hours: 24, label: '24 hours' },
  { hours: 24 * 7, label: '7 days' },
  { hours: 24 * 30, label: '30 days' },
];

const KINDS: { kind: SecurityKind; label: string; help: string }[] = [
  { kind: 'login_failed', label: 'Wrong logins', help: 'Wrong username or password' },
  {
    kind: 'login_blocked',
    label: 'Blocked logins',
    help: 'Refused by the per-address limit or an account lock',
  },
  { kind: 'probe', label: 'Scans', help: 'Looked for things like /wp-admin, /.env or .php files' },
  {
    kind: 'federation',
    label: 'Server probes',
    help: 'Tried to talk server-to-server (switched off here)',
  },
  { kind: 'rate_limited', label: 'Rate limited', help: 'Too many requests elsewhere' },
];

const n = (v?: number) => (v ?? 0).toLocaleString();
const when = (ts: number) =>
  new Date(ts * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
const mins = (s: number) => Math.max(1, Math.ceil(s / 60));

function Stat({ label, value, help }: { label: string; value: string; help: string }) {
  return (
    <Box
      direction="Column"
      gap="100"
      title={help}
      style={{
        flex: `1 1 ${toRem(130)}`,
        padding: config.space.S300,
        borderRadius: config.radii.R400,
        background: color.SurfaceVariant.Container,
      }}
    >
      <Text size="T200" priority="300">
        {label}
      </Text>
      <Text size="H3">{value}</Text>
    </Box>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Box direction="Column" gap="100">
      <Text size="L400">{title}</Text>
      <SequenceCard
        className={SequenceCardStyle}
        variant="SurfaceVariant"
        direction="Column"
        gap="200"
      >
        {children}
      </SequenceCard>
    </Box>
  );
}

const mono: React.CSSProperties = {
  fontFamily: 'ui-monospace, Consolas, monospace',
  wordBreak: 'break-all',
};

const bytes = (b: number) => {
  if (b >= 1e9) return `${(b / 1e9).toFixed(1)} GB`;
  if (b >= 1e6) return `${(b / 1e6).toFixed(1)} MB`;
  return `${Math.round(b / 1e3)} kB`;
};
const ago = (s: number) => {
  if (s < 90) return `${Math.round(s)} s ago`;
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  return `${Math.round(s / 3600)} h ago`;
};

/** How old a relay report may be before we say the relay or tunnel may be down. */
const REPORT_STALE_S = 15 * 60;
/** WireGuard renews keys about every 2 minutes while traffic flows; keepalive keeps it busy. */
const HANDSHAKE_OK_S = 3 * 60;

function RelaySection({ relay, now }: { relay: SecurityReport['relay']; now: number }) {
  if (!relay.enabled) {
    return (
      <Section title="Relay server">
        <Text size="T300" priority="300">
          Relay reports are off (SPEAR_RELAY_REPORT_KEY isn&apos;t set; see
          relay/install-relay-report.sh).
        </Text>
      </Section>
    );
  }
  const r = relay.report;
  const age = relay.received ? now - relay.received : undefined;
  const stale = age === undefined || age > REPORT_STALE_S;
  const peer = r?.wireguard.peers?.[0];
  const hsAge = peer?.latest_handshake && r ? r.generated - peer.latest_handshake : undefined;
  const tunnelOk = !!r?.wireguard.up && hsAge !== undefined && hsAge < HANDSHAKE_OK_S;

  return (
    <>
      <Section title="Relay server: WireGuard tunnel">
        {stale && (
          <Text size="T300" style={{ color: color.Warning.Main }}>
            ⚠{' '}
            {age === undefined
              ? 'No report from the relay since the server last restarted. The first one arrives within 5 minutes.'
              : `The relay hasn't reported for ${ago(age)}. The relay or the tunnel may be down.`}
          </Text>
        )}
        {r && (
          <>
            <Text
              size="T300"
              style={{ color: tunnelOk ? color.Success.Main : color.Critical.Main }}
            >
              {tunnelOk ? '● Connected' : '● Not connected'}
              <Text as="span" size="T300" priority="300">
                {' '}
                ({r.wireguard.up ? `interface ${r.wireguard.interface}` : r.wireguard.error})
              </Text>
            </Text>
            {peer && (
              <>
                <Text size="T200" priority="300">
                  Last handshake: {hsAge !== undefined ? ago(hsAge) : 'never'} · home server seen at{' '}
                  <span style={mono}>{peer.endpoint ?? 'unknown'}</span>
                </Text>
                <Text size="T200" priority="300">
                  Through the tunnel: {bytes(peer.tx_bytes)} to Spear, {bytes(peer.rx_bytes)} back
                  (since the relay last started)
                </Text>
              </>
            )}
            <Text size="T200" priority="300">
              Report from {when(r.generated)}
              {age !== undefined ? ` (${ago(age)})` : ''}.
            </Text>
          </>
        )}
      </Section>

      {r && (
        <>
          <Box gap="200" wrap="Wrap">
            <Stat
              label="SSH login attempts (24 h)"
              value={n(r.ssh.failed_24h)}
              help="Failed SSH logins on the relay. It accepts keys only, so these can't succeed."
            />
            <Stat
              label="SSH attempts (last hour)"
              value={n(r.ssh.failed_last_hour)}
              help="Failed SSH logins in the last hour"
            />
            <Stat
              label="SSH addresses (24 h)"
              value={n(r.ssh.addresses)}
              help="Different addresses that tried"
            />
          </Box>

          <Section title="Relay SSH: usernames bots tried (24 h)">
            {r.ssh.top_usernames.length === 0 ? (
              <Text size="T300" priority="300">
                None.
              </Text>
            ) : (
              <Box gap="100" wrap="Wrap">
                {r.ssh.top_usernames.map((u) => (
                  <Chip key={u.username} radii="Pill" variant="Surface">
                    <Text size="T200">
                      {u.username} · {n(u.count)}
                    </Text>
                  </Chip>
                ))}
              </Box>
            )}
          </Section>

          <Section title="Relay SSH: busiest addresses (24 h)">
            {r.ssh.top_addresses.length === 0 ? (
              <Text size="T300" priority="300">
                None.
              </Text>
            ) : (
              r.ssh.top_addresses.map((a) => (
                <Box key={a.ip} gap="200" justifyContent="SpaceBetween" wrap="Wrap">
                  <Text size="T200" style={mono}>
                    {a.ip}
                  </Text>
                  <Text size="T200" priority="300">
                    {n(a.count)} attempts · {when(a.first)} → {when(a.last)}
                  </Text>
                </Box>
              ))
            )}
          </Section>

          <Section title="Relay SSH: successful logins (24 h)">
            {r.ssh.accepted.length === 0 ? (
              <Text size="T300" priority="300">
                None.
              </Text>
            ) : (
              r.ssh.accepted
                .slice()
                .reverse()
                .map((a) => (
                  <Text key={`${a.ts}-${a.ip}`} size="T200">
                    {when(a.ts)} · <b>{a.user}</b> from <span style={mono}>{a.ip}</span> ({a.method}
                    )
                  </Text>
                ))
            )}
          </Section>
        </>
      )}
    </>
  );
}

type SecurityProps = {
  requestClose: () => void;
};
export function Security({ requestClose }: SecurityProps) {
  const mx = useClient();
  const [hours, setHours] = useState(24);
  const [report, setReport] = useState<SecurityReport>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);

  const latest = useRef(0);
  const load = useCallback(async () => {
    latest.current += 1;
    const id = latest.current;
    setLoading(true);
    setError(undefined);
    try {
      const result = await getSecurityReport(mx, hours);
      if (id === latest.current) setReport(result);
    } catch (e) {
      if (id === latest.current) {
        setError(e instanceof Error ? e.message : String(e));
      }
    } finally {
      if (id === latest.current) setLoading(false);
    }
  }, [mx, hours]);

  useEffect(() => {
    load();
  }, [load]);

  const kindsText = (k: SecurityReport['ips'][number]['kinds']) =>
    KINDS.filter((x) => k[x.kind])
      .map((x) => `${n(k[x.kind])} ${x.label.toLowerCase()}`)
      .join(' · ');

  return (
    <Page>
      <PageHeader outlined={false}>
        <Box grow="Yes" gap="200">
          <Box grow="Yes" alignItems="Center" gap="200">
            <Text size="H3" truncate>
              Security
            </Text>
          </Box>
          <Box shrink="No">
            <IconButton onClick={requestClose} variant="Surface" aria-label="Close">
              <Icon src={Icons.Cross} />
            </IconButton>
          </Box>
        </Box>
      </PageHeader>
      <Box grow="Yes">
        <Scroll hideTrack visibility="Hover">
          <PageContent>
            <Box direction="Column" gap="700">
              <Box direction="Column" gap="300">
                <Text size="T300" priority="300">
                  Bots and scanners that tried to log in or poke around the server. Only requests
                  without a signed-in Spear session are recorded, so friends using the app
                  don&apos;t show up here.
                </Text>
                <Box gap="200" alignItems="Center" wrap="Wrap">
                  {RANGES.map((r) => (
                    <Chip
                      key={r.hours}
                      radii="Pill"
                      variant={hours === r.hours ? 'Primary' : 'SurfaceVariant'}
                      aria-pressed={hours === r.hours}
                      onClick={() => setHours(r.hours)}
                    >
                      <Text size="T200">Last {r.label}</Text>
                    </Chip>
                  ))}
                  <Button
                    size="300"
                    radii="300"
                    variant="Secondary"
                    fill="Soft"
                    onClick={load}
                    disabled={loading}
                  >
                    <Text size="B300">{loading ? 'Loading…' : 'Refresh'}</Text>
                  </Button>
                </Box>
                {error && (
                  <Text size="T300" style={{ color: color.Critical.Main }}>
                    Couldn&apos;t load the report: {error}
                  </Text>
                )}
              </Box>

              {!report && !error && <Spinner size="400" />}

              {report && (
                <>
                  <Box gap="200" wrap="Wrap">
                    {KINDS.map((k) => (
                      <Stat
                        key={k.kind}
                        label={k.label}
                        value={n(report.totals[k.kind])}
                        help={k.help}
                      />
                    ))}
                    <Stat
                      label="Addresses"
                      value={n(report.distinct_ips)}
                      help="Different internet addresses behind all of the above"
                    />
                  </Box>
                  <Text size="T200" priority="300">
                    {report.log_since
                      ? `Recording since ${when(report.log_since)}.`
                      : 'Nothing recorded yet; the log starts with this version of the server.'}
                  </Text>

                  <Section title="Accounts locked right now">
                    {report.login.locked.length === 0 ? (
                      <Text size="T300" priority="300">
                        None.
                      </Text>
                    ) : (
                      report.login.locked.map((l) => (
                        <Text key={l.username} size="T300">
                          <b>{l.username}</b> · {l.misses} wrong passwords · unlocks in{' '}
                          {mins(l.seconds_left)} min
                        </Text>
                      ))
                    )}
                  </Section>

                  <Section title="Usernames tried with a wrong password (since the server last restarted)">
                    {report.login.usernames_tried.length === 0 ? (
                      <Text size="T300" priority="300">
                        None.
                      </Text>
                    ) : (
                      <Box gap="100" wrap="Wrap">
                        {report.login.usernames_tried.map((u) => (
                          <Chip key={u.username} radii="Pill" variant="Surface">
                            <Text size="T200">
                              {u.username} · {n(u.misses)}
                            </Text>
                          </Chip>
                        ))}
                      </Box>
                    )}
                  </Section>

                  <Section title="Who: busiest addresses">
                    {report.ips.length === 0 ? (
                      <Text size="T300" priority="300">
                        Nothing in this period.
                      </Text>
                    ) : (
                      report.ips.map((ip) => (
                        <Box
                          key={ip.ip}
                          direction="Column"
                          gap="100"
                          style={{
                            paddingBottom: config.space.S200,
                            borderBottom: `${config.borderWidth.B300} solid ${color.SurfaceVariant.ContainerLine}`,
                          }}
                        >
                          <Box gap="200" alignItems="Baseline" wrap="Wrap">
                            <Text size="T300" style={mono}>
                              <b>{ip.ip}</b>
                            </Text>
                            <Text size="T200" priority="300">
                              {n(ip.total)} requests: {kindsText(ip.kinds)}
                            </Text>
                          </Box>
                          <Text size="T200" priority="300">
                            {when(ip.first)} → {when(ip.last)}
                          </Text>
                          {ip.user_agent && (
                            <Text size="T200" priority="300" style={mono}>
                              {ip.user_agent}
                            </Text>
                          )}
                          {ip.paths.map((p) => (
                            <Text key={p} size="T200" style={mono}>
                              {p}
                            </Text>
                          ))}
                        </Box>
                      ))
                    )}
                  </Section>

                  <Text size="H4">Website</Text>
                  <Section title="What: most scanned paths">
                    {report.paths.length === 0 ? (
                      <Text size="T300" priority="300">
                        Nothing in this period.
                      </Text>
                    ) : (
                      report.paths.map((p) => (
                        <Box key={p.path} gap="200" justifyContent="SpaceBetween">
                          <Text size="T200" style={mono}>
                            {p.path}
                          </Text>
                          <Text size="T200" priority="300" style={{ flexShrink: 0 }}>
                            {n(p.count)}
                          </Text>
                        </Box>
                      ))
                    )}
                  </Section>

                  <Text size="H4">Relay server</Text>
                  <RelaySection relay={report.relay} now={report.now} />
                </>
              )}
            </Box>
          </PageContent>
        </Scroll>
      </Box>
    </Page>
  );
}
