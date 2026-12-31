// Spear: rebuild a shared chess position and describe the result.
import { Chess, Square } from 'chess.js';

export type Side = 'white' | 'black';

export type ChessState = {
  seq: number;
  white: string | null;
  black: string | null;
  moves: string[];
  over: boolean;
  winner: Side | null;
  ended: 'board' | 'resigned' | 'agreed' | null;
  offer: Side | null;
  round: number;
};

export function positionFromMoves(moves: string[]) {
  const chess = new Chess();
  const invalid = moves.some((move) => {
    if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(move)) return true;
    const from = move.slice(0, 2) as Square;
    const to = move.slice(2, 4) as Square;
    const promotion = move[4];
    try {
      if (promotion && chess.get(from)?.type !== 'p') return true;
      if (promotion && to[1] !== '1' && to[1] !== '8') return true;
      chess.move({ from, to, promotion });
      return false;
    } catch {
      return true;
    }
  });
  return { chess, invalid };
}

export function resultText(state: ChessState, chess: Chess, name: (side: Side) => string) {
  if (state.ended === 'resigned' && state.winner) {
    const loser = state.winner === 'white' ? 'black' : 'white';
    return `${name(loser)} resigned, ${name(state.winner)} won`;
  }
  if (state.ended === 'agreed') return 'Draw agreed';
  if (chess.isCheckmate()) {
    const winner = chess.turn() === 'w' ? 'black' : 'white';
    return `Checkmate, ${name(winner)} won`;
  }
  if (chess.isStalemate()) return 'Stalemate, a draw';
  if (chess.isThreefoldRepetition()) return 'Draw: the same position three times';
  if (chess.isDrawByFiftyMoves()) return 'Draw: 50 moves without progress';
  if (chess.isInsufficientMaterial()) return 'Draw: not enough pieces';
  return state.over ? 'The game ended' : '';
}
