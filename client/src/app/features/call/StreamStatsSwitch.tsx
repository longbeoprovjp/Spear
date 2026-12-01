// Spear: "Stats" switch next to the screen-share button. Shows the live stream stats overlay
// (resolution, fps, bitrate, codec...) on screen shares for you only. Off by default, usable
// only while a screen share is showing; the call tells us when that changes
// (element-call/src/livekit/spearStreamStats.ts).
import React, { useCallback, useEffect, useState } from 'react';
import { Box, Switch, Text, Tooltip, TooltipProvider } from 'folds';
import { IWidgetApiRequest } from 'matrix-widget-api';
import { CallEmbed } from '../../plugins/call';
import { useClientWidgetApiEvent } from '../../plugins/call/hooks';

const STREAM_STATS_ACTION = 'io.spear.stream_stats';
const STREAMS_ACTION = 'io.spear.streams';

export function StreamStatsSwitch({ callEmbed }: { callEmbed: CallEmbed }) {
  const [active, setActive] = useState(false);
  const [show, setShow] = useState(false);

  // The call reports screen shares starting and stopping.
  useClientWidgetApiEvent<IWidgetApiRequest>(
    callEmbed.call,
    STREAMS_ACTION,
    useCallback(
      (ev) => {
        ev.preventDefault();
        setActive(!!(ev.detail.data as { active?: boolean }).active);
        callEmbed.call.transport.reply(ev.detail, {});
      },
      [callEmbed]
    )
  );

  // On opening, ask whether a stream is already showing (the reply says).
  useEffect(() => {
    callEmbed.call.transport
      .send(STREAM_STATS_ACTION, {})
      .then((res) => setActive(!!(res as { active?: boolean }).active))
      .catch(() => undefined);
  }, [callEmbed]);

  const toggle = (value: boolean) => {
    setShow(value);
    callEmbed.call.transport
      .send(STREAM_STATS_ACTION, { show: value })
      .catch(() => setShow(!value));
  };

  let tip = 'Stream stats appear here while someone is sharing their screen';
  if (active) tip = show ? 'Hide stream stats' : 'Show stream stats';

  return (
    <TooltipProvider
      position="Top"
      delay={500}
      tooltip={
        <Tooltip>
          <Text size="T200">{tip}</Text>
        </Tooltip>
      }
    >
      {(anchorRef) => (
        <Box ref={anchorRef} alignItems="Center" gap="100" style={{ opacity: active ? 1 : 0.5 }}>
          <Text as="span" size="L400">
            Stats
          </Text>
          <Switch
            variant="Success"
            value={active && show}
            onChange={toggle}
            disabled={!active}
            aria-label="Stream stats"
          />
        </Box>
      )}
    </TooltipProvider>
  );
}
