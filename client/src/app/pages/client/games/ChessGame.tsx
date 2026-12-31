import { displayName } from '../../../plugins/spear/matrix';
// Spear: play or watch a chess game in a call.
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Box, Button, color, config, Text } from 'folds';
import { Square } from 'chess.js';
import { Chessground } from 'chessground';
import type { Api } from 'chessground/api';
import 'chessground/assets/chessground.base.css';
import 'chessground/assets/chessground.brown.css';
import 'chessground/assets/chessground.cburnett.css';
import './ChessGame.css';
import { useClient } from '../../../hooks/useClient';
import { apiFetch } from '../../../plugins/spear/api';
import { ChessState, Side, positionFromMoves, resultText } from './chessRules';

type Action = 'sit' | 'stand' | 'move' | 'resign' | 'offer' | 'decline' | 'again';

type Request = {
  action: Action;
  side?: Side;
  move?: string;
  over?: boolean;
};

type Promotion = {
  from: Square;
  to: Square;
  seq: number;
  round: number;
};

const promotions = [
  ['q', 'Queen'],
  ['r', 'Rook'],
  ['b', 'Bishop'],
  ['n', 'Knight'],
] as const;

const otherSide = (side: Side): Side => (side === 'white' ? 'black' : 'white');

function ChessSession({ id }: { id: string }) {
  const mx = useClient();
  const path = `/play/chess/${encodeURIComponent(id)}`;
  const [state, setState] = useState<ChessState>();
  const [forgotten, setForgotten] = useState(false);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<string>();
  const [promotion, setPromotion] = useState<Promotion>();
  const [flipped, setFlipped] = useState(false);
  const [confirmResign, setConfirmResign] = useState(false);
  const [size, setSize] = useState(0);
  const latest = useRef<ChessState>();
  const controller = useRef<AbortController>();
  const posting = useRef(false);
  const board = useRef<HTMLDivElement>(null);
  const space = useRef<HTMLDivElement>(null);
  const ground = useRef<Api>();
  const onMove = useRef<(from: Square, to: Square) => void>();

  const receive = (next: ChessState) => {
    const { current } = latest;
    if (
      current &&
      (next.round < current.round || (next.round === current.round && next.seq < current.seq))
    ) {
      return;
    }
    if (!current || next.round !== current.round || next.seq !== current.seq) {
      latest.current = next;
      setState(next);
      setPromotion(undefined);
      setConfirmResign(false);
    }
  };

  const expired = (reason: unknown) => {
    if (!(reason instanceof Error) || reason.message !== 'that game is over') return false;
    controller.current?.abort();
    setForgotten(true);
    return true;
  };

  useEffect(() => {
    const abort = new AbortController();
    controller.current = abort;
    const { signal } = abort;
    let timer: number | undefined;

    const poll = async () => {
      if (signal.aborted) return;
      const seen = latest.current?.seq;
      const query = seen === undefined ? '' : `?seen=${seen}`;
      try {
        const response = await apiFetch(mx, `${path}${query}`, { signal });
        const next: ChessState = await response.json();
        if (signal.aborted) return;
        receive(next);
        timer = window.setTimeout(poll, 0);
      } catch (reason) {
        if (signal.aborted || expired(reason)) return;
        timer = window.setTimeout(poll, 3000);
      }
    };

    poll();
    return () => {
      abort.abort();
      window.clearTimeout(timer);
    };
  }, [mx, path]);

  useEffect(() => {
    if (!confirmResign) return undefined;
    const timer = window.setTimeout(() => setConfirmResign(false), 4000);
    return () => window.clearTimeout(timer);
  }, [confirmResign]);

  const post = async (request: Request) => {
    const signal = controller.current?.signal;
    if (!state || !signal || signal.aborted || posting.current || latest.current !== state) {
      return;
    }
    posting.current = true;
    setBusy(true);
    setError(undefined);
    setConfirmResign(false);
    setPromotion(undefined);
    setPending(request.move);
    try {
      const response = await apiFetch(mx, path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ seq: state.seq, ...request }),
        signal,
      });
      const next: ChessState = await response.json();
      if (!signal.aborted) receive(next);
    } catch (reason) {
      if (signal.aborted || expired(reason)) return;
      setPending(undefined);
      setError(reason instanceof Error ? reason.message : 'Could not update the game');
      try {
        const response = await apiFetch(mx, path, { signal });
        const next: ChessState = await response.json();
        if (!signal.aborted) receive(next);
      } catch (refreshError) {
        if (!signal.aborted) expired(refreshError);
      }
    } finally {
      posting.current = false;
      if (!signal.aborted) {
        setPending(undefined);
        setBusy(false);
      }
    }
  };

  const userId = mx.session.userId;
  let seat: Side | undefined;
  if (userId && state?.white === userId) seat = 'white';
  if (userId && state?.black === userId) seat = 'black';
  const home = seat ?? 'white';
  const orientation = flipped ? otherSide(home) : home;
  const position = useMemo(() => positionFromMoves(state?.moves ?? []), [state]);
  const { chess, invalid } = position;
  const turn: Side = chess.turn() === 'w' ? 'white' : 'black';
  const ended = !!state?.over || chess.isGameOver();
  const ready = !!state?.white && !!state.black;
  const canMove = ready && !invalid && !ended && !busy && !promotion && turn === seat;

  const sendMove = (move: string) => {
    if (!state || latest.current !== state || posting.current) return;
    const next = positionFromMoves([...state.moves, move]);
    if (next.invalid) {
      setPromotion(undefined);
      ground.current?.set({ fen: chess.fen() });
      return;
    }
    post({ action: 'move', move, over: next.chess.isGameOver() });
  };

  useLayoutEffect(() => {
    onMove.current = (from, to) => {
      if (!canMove || !state || latest.current !== state || posting.current) {
        ground.current?.set({ fen: chess.fen() });
        return;
      }
      const promotes = chess
        .moves({ square: from, verbose: true })
        .some((move) => move.to === to && !!move.promotion);
      if (promotes) {
        setPromotion({ from, to, seq: state.seq, round: state.round });
      } else {
        sendMove(`${from}${to}`);
      }
    };
  });

  const visible = !!state && !forgotten;
  useLayoutEffect(() => {
    const element = board.current;
    const container = space.current;
    if (!visible || !element || !container) return undefined;

    const api = Chessground(element, {
      premovable: { enabled: false },
      movable: {
        free: false,
        color: undefined,
        showDests: true,
        events: { after: (from, to) => onMove.current?.(from as Square, to as Square) },
      },
    });
    ground.current = api;
    const resize = () => {
      const pixels = Math.floor(Math.min(container.clientWidth, container.clientHeight));
      setSize(pixels);
    };
    const observer = new ResizeObserver(resize);
    observer.observe(container);
    resize();
    return () => {
      observer.disconnect();
      api.destroy();
      ground.current = undefined;
    };
  }, [visible]);

  useLayoutEffect(() => {
    ground.current?.redrawAll();
  }, [size]);

  useLayoutEffect(() => {
    const api = ground.current;
    if (!api || !state) return;
    const optimistic =
      pending && latest.current === state && state.moves[state.moves.length - 1] !== pending
        ? positionFromMoves([...state.moves, pending])
        : undefined;
    const shown = optimistic && !optimistic.invalid ? optimistic.chess : chess;
    const history = shown.history({ verbose: true });
    const last = history[history.length - 1];
    const dests = new Map<Square, Square[]>();
    if (canMove) {
      chess.moves({ verbose: true }).forEach(({ from, to }) => {
        const squares = dests.get(from) ?? [];
        if (!squares.includes(to)) squares.push(to);
        dests.set(from, squares);
      });
    }
    api.set({
      fen: shown.fen(),
      orientation,
      turnColor: shown.turn() === 'w' ? 'white' : 'black',
      lastMove: last ? [last.from, last.to] : undefined,
      check: shown.inCheck(),
      movable: { free: false, color: canMove ? seat : undefined, dests },
      premovable: { enabled: false },
    });
  }, [state, chess, orientation, canMove, seat, pending, promotion]);

  const name = (side: Side) => {
    const player = state?.[side];
    if (!player) return 'Open seat';
    return displayName(mx, player) || player.split(':')[0].replace(/^@/, '');
  };

  const playerLine = (side: Side) => (
    <Text
      size="T300"
      style={{
        maxWidth: '100%',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
        flexShrink: 0,
      }}
    >
      {name(side)} · {side}
      {ready && !ended && !invalid && turn === side ? ' · to move' : ''}
    </Text>
  );

  const button = (label: string, click: () => void, disabled = busy) => (
    <Button
      key={label}
      size="300"
      radii="300"
      variant="Secondary"
      fill="Soft"
      disabled={disabled}
      onClick={click}
    >
      <Text size="B300">{label}</Text>
    </Button>
  );

  const offer = state?.offer;
  const incoming = seat && offer && offer !== seat;
  const result =
    state && !invalid ? resultText(state, chess, (side) => (state[side] ? name(side) : side)) : '';

  return (
    <Box
      direction="Column"
      alignItems="Center"
      gap="200"
      style={{
        position: 'absolute',
        inset: 0,
        overflow: 'auto',
        boxSizing: 'border-box',
        padding: config.space.S200,
        color: color.Surface.OnContainer,
      }}
    >
      {forgotten && (
        <Text size="T300" role="status">
          This game is over. Start a new one from Play together.
        </Text>
      )}
      {!forgotten && !state && <Text size="T300">Loading game…</Text>}
      {state && !forgotten && (
        <>
          {playerLine(otherSide(orientation))}
          <div
            ref={space}
            style={{
              width: '100%',
              flex: '1 1 0',
              minHeight: 160,
              display: 'grid',
              placeItems: 'center',
              gridTemplateColumns: 'minmax(0, 1fr)',
              gridTemplateRows: 'minmax(0, 1fr)',
            }}
          >
            <div style={{ position: 'relative', width: size, height: size }}>
              <div ref={board} style={{ position: 'relative', width: size, height: size }} />
              {promotion && (
                <Box
                  role="dialog"
                  aria-label="Promote pawn"
                  direction="Column"
                  gap="200"
                  style={{
                    position: 'absolute',
                    inset: 0,
                    zIndex: 10,
                    margin: 'auto',
                    width: 'fit-content',
                    height: 'fit-content',
                    maxHeight: '100%',
                    overflow: 'auto',
                    boxSizing: 'border-box',
                    padding: config.space.S200,
                    borderRadius: config.radii.R300,
                    background: color.Surface.Container,
                  }}
                >
                  {promotions.map(([piece, label]) =>
                    button(label, () => {
                      if (promotion.seq === state.seq && promotion.round === state.round) {
                        sendMove(`${promotion.from}${promotion.to}${piece}`);
                      }
                    })
                  )}
                  {button('Cancel', () => setPromotion(undefined))}
                </Box>
              )}
            </div>
          </div>
          {playerLine(orientation)}
          {invalid && (
            <Text size="T300" role="alert">
              Something went wrong with this game. Start a new one from Play together.
            </Text>
          )}
          {result && (
            <Text size="T300" role="status">
              {result}
            </Text>
          )}
          {!invalid && !ended && incoming && (
            <Text size="T300" role="status">
              {name(offer)} offers a draw
            </Text>
          )}
          {error && (
            <Text size="T300" role="alert">
              {error}
            </Text>
          )}
          <Box
            gap="200"
            justifyContent="Center"
            style={{ flexWrap: 'wrap', flexShrink: 0, maxWidth: '100%' }}
          >
            {button('Flip', () => setFlipped((value) => !value), false)}
            {!invalid &&
              (!ended || state.over) &&
              !seat &&
              !state.white &&
              button('Play white', () => post({ action: 'sit', side: 'white' }))}
            {!invalid &&
              (!ended || state.over) &&
              !seat &&
              !state.black &&
              button('Play black', () => post({ action: 'sit', side: 'black' }))}
            {seat && !invalid && ready && !ended && state.moves.length > 0 && (
              <>
                <Button
                  size="300"
                  radii="300"
                  variant="Secondary"
                  fill="Soft"
                  disabled={busy}
                  onClick={() => {
                    if (confirmResign) post({ action: 'resign' });
                    else setConfirmResign(true);
                  }}
                >
                  <Text size="B300">{confirmResign ? 'Really resign?' : 'Resign'}</Text>
                </Button>
                {incoming ? (
                  <>
                    {button('Accept', () => post({ action: 'offer' }))}
                    {button('Decline', () => post({ action: 'decline' }))}
                  </>
                ) : (
                  button('Offer draw', () => post({ action: 'offer' }), busy || offer === seat)
                )}
              </>
            )}
            {seat &&
              state.over &&
              button(invalid ? 'New game' : 'Play again', () => post({ action: 'again' }))}
            {seat &&
              (state.over || state.moves.length === 0) &&
              button('Leave seat', () => post({ action: 'stand' }))}
          </Box>
        </>
      )}
    </Box>
  );
}

export function ChessGame({ id }: { id: string }) {
  return <ChessSession key={id} id={id} />;
}
