// Spear: checks every external link clicked anywhere in Spear (chat, gallery, profiles...)
// before it opens. Clean links open right away in a new tab; flagged ones show a warning with
// the reasons, "Go back" and "Open anyway". See plugins/spear/linkSafety.ts.
// A plain click on a Play together game's link (games/playGames.ts) opens its play page instead.
import React, { useEffect, useState } from 'react';
import FocusTrap from 'focus-trap-react';
import {
  Box,
  Button,
  color,
  config,
  Dialog,
  Header,
  Icon,
  Icons,
  Overlay,
  OverlayBackdrop,
  OverlayCenter,
  Text,
} from 'folds';
import { useNavigate } from 'react-router-dom';
import { useMatrixClient } from '../../hooks/useMatrixClient';
import { getPlayTogetherPath } from '../pathUtils';
import { playGameForLink } from './games/playGames';
import { stopPropagation } from '../../utils/keyboard';
import {
  checkLinkOnServer,
  inspectLink,
  isGuardedLink,
  LinkVerdict,
} from '../../plugins/spear/linkSafety';

const openSafely = (url: string) => {
  window.open(url, '_blank', 'noopener,noreferrer');
};

export function SpearLinkGuard() {
  const mx = useMatrixClient();
  const navigate = useNavigate();
  const [warning, setWarning] = useState<LinkVerdict>();

  useEffect(() => {
    const onClick = (evt: MouseEvent) => {
      // Left click (with or without Ctrl/Cmd) and middle click.
      if (evt.defaultPrevented || (evt.button !== 0 && evt.button !== 1)) return;
      const a = (evt.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!a || !isGuardedLink(a)) return;
      evt.preventDefault();
      evt.stopPropagation();

      const game = playGameForLink(a.href);
      const plain = evt.button === 0 && !evt.ctrlKey && !evt.metaKey && !evt.shiftKey;
      if (game?.embed && plain) {
        navigate(getPlayTogetherPath(game.id, a.href));
        return;
      }

      const verdict = inspectLink(a.href);
      if (verdict.blocked || verdict.reasons.length > 0) {
        setWarning(verdict);
        return;
      }
      // Open the tab now, while the browser still counts this as a click (otherwise pop-up
      // blockers stop it), and send it to the link once the server check passes.
      const tab = window.open('about:blank', '_blank');
      if (tab) tab.opener = null;
      checkLinkOnServer(mx, verdict.url).then((listed) => {
        if (listed) {
          tab?.close();
          setWarning({ ...verdict, reasons: [listed] });
        } else if (tab) {
          tab.location.replace(verdict.url);
        } else {
          openSafely(verdict.url);
        }
      });
    };
    // Capture phase: runs before the link's own handlers and the browser's default action.
    document.addEventListener('click', onClick, true);
    document.addEventListener('auxclick', onClick, true);
    return () => {
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('auxclick', onClick, true);
    };
  }, [mx, navigate]);

  if (!warning) return null;
  const close = () => setWarning(undefined);

  return (
    <Overlay open backdrop={<OverlayBackdrop />}>
      <OverlayCenter>
        <FocusTrap
          focusTrapOptions={{
            initialFocus: false,
            onDeactivate: close,
            clickOutsideDeactivates: true,
            escapeDeactivates: stopPropagation,
          }}
        >
          <Dialog variant="Surface" style={{ maxWidth: '32rem' }}>
            <Header
              style={{
                padding: `0 ${config.space.S200} 0 ${config.space.S400}`,
                borderBottomWidth: config.borderWidth.B300,
              }}
              variant="Surface"
              size="500"
            >
              <Box grow="Yes" alignItems="Center" gap="200">
                <Icon src={Icons.Warning} style={{ color: color.Critical.Main }} />
                <Text size="H4">{warning.blocked ? 'Link blocked' : 'This link looks risky'}</Text>
              </Box>
            </Header>
            <Box style={{ padding: config.space.S400 }} direction="Column" gap="400">
              <Box direction="Column" gap="100">
                {warning.host && (
                  <Text size="H5" style={{ wordBreak: 'break-all' }}>
                    {warning.host}
                  </Text>
                )}
                <Text size="T200" priority="300" style={{ wordBreak: 'break-all' }}>
                  {warning.url}
                </Text>
              </Box>
              <Box as="ul" direction="Column" gap="200" style={{ margin: 0, paddingLeft: config.space.S500 }}>
                {warning.reasons.map((r) => (
                  <li key={r}>
                    <Text size="T300">{r}</Text>
                  </li>
                ))}
              </Box>
              <Text size="T200" priority="300">
                Checked in Spear and against known phishing lists on our server. No check can
                prove a link is safe, so only continue if you trust it.
              </Text>
              <Box direction="Column" gap="200">
                <Button variant="Primary" onClick={close}>
                  <Text size="B400">Go back</Text>
                </Button>
                {!warning.blocked && (
                  <Button
                    variant="Critical"
                    fill="Soft"
                    onClick={() => {
                      openSafely(warning.url);
                      close();
                    }}
                  >
                    <Text size="B400">Open anyway</Text>
                  </Button>
                )}
              </Box>
            </Box>
          </Dialog>
        </FocusTrap>
      </OverlayCenter>
    </Overlay>
  );
}
