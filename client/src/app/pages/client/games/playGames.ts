// Spear: Play together. Online games from other sites, played inside Spear (an iframe on the
// play page, PlayTogether.tsx) while the call keeps running. Each site must allow being framed;
// checked 2026-12-10. A site that starts refusing: set `embed: false` and it opens in a new tab.
// Accounts, ads and purchases stay the sites' own; Spear only opens them and shares invites.

export type PlayGame = {
  id: string;
  name: string;
  /** Where the play page opens when there's no invite. */
  url: string;
  /** Hostnames whose links open this game's play page instead of a new tab. */
  hosts: string[];
  embed: boolean;
  /** Spear makes the room: 'server' asks our server (POST /api/play/rooms), a function builds a link from a made-up room name. Without it, people make the room inside the game. */
  room?: 'server' | ((name: string) => string);
  /** Part of Spear itself (ChessGame.tsx): no other site, no frame. */
  builtIn?: true;
  /** Its sign-in opens a window. All other games can't open windows or tabs: those are ads. */
  signIn?: true;
  /** The game's links start with this path, for sites with several games. */
  path?: string;
  /** Puts the player's name into the link, for sites that take it from there. */
  withName?: (link: URL, name: string, host: boolean) => void;
  /** The (i) popup, like a game server's: what it is (Wikipedia where it has an article, else the
   *  game's own site), store facts (empty ones are hidden) and its official site. */
  about: string;
  link: string;
  developer: string;
  publisher: string;
  released: string;
  genres: string[];
  /** How to start a game and invite people, shown on the play page. */
  how: string;
  /** 'link': paste the site's invite link; 'code': type the room code the host's screen shows. */
  invite: 'link' | 'code';
  /** Tile colours and a mark, so we don't use the sites' logos. */
  hue: number;
  mark: string;
};

const sharedRoom = {
  embed: true,
  invite: 'link' as const,
  publisher: '',
  released: '',
  how: 'Press Play in a call and everyone in it can join your room with one click.',
};

function buddyName(link: URL, name: string) {
  const clean = name.replace(/[^\p{L}\p{M}\p{N} -]/gu, '').trim();
  if (!clean) return;
  const bytes = new TextEncoder().encode(clean);
  link.searchParams.set('name', btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join('')));
}

function rocketName(link: URL, name: string, host: boolean) {
  link.searchParams.set('rocketcrab', 'true');
  link.searchParams.set('name', name);
  link.searchParams.set('ishost', String(host));
}

export const PLAY_GAMES: PlayGame[] = [
  {
    ...sharedRoom,
    id: 'chess',
    name: 'Chess',
    url: '',
    hosts: [],
    builtIn: true,
    room: 'server',
    about:
      'Chess for two, on a board of our own: no ads and no other site. Everyone else in the call can watch.',
    link: '',
    developer: '',
    genres: ['Board game', 'Strategy'],
    hue: 205,
    mark: '♚',
  },
  {
    ...sharedRoom,
    id: 'uno',
    name: 'Uno',
    url: 'https://buddyboardgames.com/uno',
    hosts: ['buddyboardgames.com'],
    path: '/uno',
    room: (n) => `https://buddyboardgames.com/uno?room=${encodeURIComponent(btoa(n))}`,
    withName: buddyName,
    about:
      'Match the colour or number on the pile, hit your friends with draw fours and get rid of your cards first. 2 to 14 players.',
    link: 'https://buddyboardgames.com/uno',
    developer: 'BuddyBoardGames',
    genres: ['Card games'],
    hue: 4,
    mark: 'U',
  },
  {
    ...sharedRoom,
    id: 'poker',
    name: 'Poker',
    url: 'https://buddyboardgames.com/poker',
    hosts: ['buddyboardgames.com'],
    path: '/poker',
    room: (n) => `https://buddyboardgames.com/poker?room=${encodeURIComponent(btoa(n))}`,
    withName: buddyName,
    about: "Texas hold 'em with play chips. 2 to 6 players.",
    link: 'https://buddyboardgames.com/poker',
    developer: 'BuddyBoardGames',
    genres: ['Card games'],
    hue: 148,
    mark: '♥',
  },
  {
    ...sharedRoom,
    id: 'yahtzee',
    name: 'Yahtzee',
    url: 'https://buddyboardgames.com/yahtzee',
    hosts: ['buddyboardgames.com'],
    path: '/yahtzee',
    room: (n) => `https://buddyboardgames.com/yahtzee?room=${encodeURIComponent(btoa(n))}`,
    withName: buddyName,
    about: 'Roll five dice up to three times a turn and fill your score sheet. 1 to 8 players.',
    link: 'https://buddyboardgames.com/yahtzee',
    developer: 'BuddyBoardGames',
    genres: ['Dice'],
    hue: 42,
    mark: '⚄',
  },
  {
    ...sharedRoom,
    id: 'doodleguesser',
    name: 'DoodleGuesser',
    url: 'https://doodleguesser.com/',
    hosts: ['doodleguesser.com'],
    path: '/room/',
    room: 'server',
    about: 'One player draws a word, everyone else races to guess it. 2 to 8 players.',
    link: 'https://doodleguesser.com/',
    developer: '',
    genres: ['Drawing', 'Party'],
    hue: 185,
    mark: '✐',
  },
  {
    ...sharedRoom,
    id: 'bombparty',
    name: 'BombParty',
    url: 'https://jklm.fun/',
    hosts: ['jklm.fun'],
    room: 'server',
    about:
      'Type a word that contains the letters on the bomb before it goes off. The last one standing wins.',
    link: 'https://jklm.fun/',
    developer: 'Elisée Maurer',
    genres: ['Word game', 'Party'],
    hue: 16,
    mark: '✹',
  },
  {
    ...sharedRoom,
    id: 'popsauce',
    name: 'PopSauce',
    url: 'https://jklm.fun/',
    hosts: ['jklm.fun'],
    room: 'server',
    about: 'A fast pop culture quiz: say who or what is in the picture or quote before the others.',
    link: 'https://jklm.fun/',
    developer: 'Elisée Maurer',
    genres: ['Trivia', 'Party'],
    hue: 315,
    mark: '?',
  },
  {
    ...sharedRoom,
    id: 'horsepaste',
    name: 'Horsepaste',
    url: 'https://www.horsepaste.com/',
    hosts: ['horsepaste.com'],
    room: (n) => `https://www.horsepaste.com/spear-${n}`,
    about:
      'Codenames with a board everyone shares: two teams, one-word clues, 25 words. 4 or more players.',
    link: 'https://www.horsepaste.com/',
    developer: '',
    genres: ['Word game', 'Party'],
    hue: 38,
    mark: '♞',
  },
  {
    ...sharedRoom,
    id: 'songless',
    name: 'Songless Party',
    url: 'https://songless.info/party',
    hosts: ['songless.info'],
    path: '/party',
    room: 'server',
    about:
      'Everyone hears the same second of a popular song; the first to name it scores. 2 to 8 players.',
    link: 'https://songless.info/party',
    developer: '',
    genres: ['Music', 'Party'],
    hue: 265,
    mark: '♫',
  },
  {
    ...sharedRoom,
    id: 'letterderby',
    name: 'LetterDerby',
    url: 'https://letterderby.com/',
    hosts: ['letterderby.com'],
    room: 'server',
    about: 'Race each other to the same secret five-letter word. 2 to 12 players.',
    link: 'https://letterderby.com/',
    developer: '',
    genres: ['Word game'],
    hue: 98,
    mark: 'L',
  },
  {
    ...sharedRoom,
    id: 'curvytron',
    name: 'Curvytron',
    url: 'https://curvytron2.com/',
    hosts: ['curvytron2.com'],
    room: (n) => `https://curvytron2.com/us-east/spear-${n.slice(0, 8)}?password=${n.slice(8)}`,
    about:
      "Steer a line that never stops growing and don't hit a wall or anyone's trail. 2 to 10 players.",
    link: 'https://curvytron2.com/',
    developer: 'Tom32i',
    genres: ['Arcade'],
    hue: 225,
    mark: '∿',
  },
  {
    ...sharedRoom,
    id: 'beanbag',
    name: 'Beanbag',
    url: 'https://beanbag.joinity.site/',
    hosts: ['beanbag.joinity.site'],
    room: 'server',
    about: 'A bag of quick party games for one room: lies, drawings and trivia. 2 to 12 players.',
    link: 'https://beanbag.joinity.site/',
    developer: '',
    genres: ['Party'],
    hue: 165,
    mark: 'B',
  },
  {
    ...sharedRoom,
    id: 'werewolf',
    name: 'One Night Werewolf',
    url: 'https://netgames.io/games/',
    hosts: ['netgames.io'],
    path: '/games/onu-werewolf',
    room: 'server',
    withName: rocketName,
    about: 'Everyone has a secret role; find a werewolf before the vote. 3 or more players.',
    link: 'https://netgames.io/games/',
    developer: 'Luke Tsekouras',
    genres: ['Party', 'Deduction'],
    hue: 245,
    mark: '☾',
  },
  {
    ...sharedRoom,
    id: 'loveletter',
    name: 'Love Letter',
    url: 'https://netgames.io/games/',
    hosts: ['netgames.io'],
    path: '/games/love-letter',
    room: 'server',
    withName: rocketName,
    about: 'A short card game of risk, deduction and luck. 2 to 4 players.',
    link: 'https://netgames.io/games/',
    developer: 'Luke Tsekouras',
    genres: ['Card games', 'Deduction'],
    hue: 335,
    mark: '✉',
  },
  {
    ...sharedRoom,
    id: 'qwiqwit',
    name: 'QwiqWit',
    url: 'https://www.qwiqwit.com/',
    hosts: ['qwiqwit.com'],
    room: (n) => `https://www.qwiqwit.com/autojoin/${n}`,
    withName: rocketName,
    about: 'Write the funniest answer and vote for the best one. 3 to 30 players.',
    link: 'https://www.qwiqwit.com/',
    developer: '',
    genres: ['Party'],
    hue: 295,
    mark: 'Q',
  },
  {
    id: 'colonist',
    signIn: true,
    name: 'Colonist',
    url: 'https://colonist.io/',
    hosts: ['colonist.io'],
    embed: true,
    about:
      "A free online game in the style of the board game Catan: settle an island, trade resources and build roads and cities. Play alone or with friends, no download or sign-up needed. It launched in December 2017; Wikipedia notes it is not licensed or endorsed by Catan's makers.",
    link: 'https://colonist.io/',
    developer: 'Colonist, LLC',
    publisher: 'Colonist, LLC',
    released: 'December 2017',
    genres: ['Board game', 'Strategy'],
    how: 'Create a private room on Colonist and copy its link.',
    invite: 'link',
    hue: 28,
    mark: '⬡',
  },
  {
    id: 'skribbl',
    name: 'skribbl.io',
    url: 'https://skribbl.io/',
    hosts: ['skribbl.io'],
    embed: true,
    about:
      'A free multiplayer drawing and guessing game: each round one player draws a word and everyone else races to guess it. The most points wins.',
    link: 'https://skribbl.io/',
    developer: '',
    publisher: '',
    released: '',
    genres: ['Drawing', 'Party'],
    how: 'Pick a name, press Create Private Room and copy its link.',
    invite: 'link',
    hue: 200,
    mark: '✎',
  },
  {
    id: 'codenames',
    name: 'Codenames',
    url: 'https://codenames.game/',
    hosts: ['codenames.game'],
    embed: true,
    about:
      "A party game for two teams: each team's spymaster gives one-word clues that point to their team's words on a 5×5 grid, and teammates guess them while avoiding the other team's words and the assassin. The board game came out in 2015; its makers released this official web version in 2022.",
    how: 'Press Enter game to make a room and copy its link.',
    invite: 'link',
    link: 'https://codenames.game/',
    developer: 'Vlaada Chvátil (designer)',
    publisher: 'Czech Games Edition',
    released: '2015 (web version 2022)',
    genres: ['Party', 'Word game'],
    hue: 350,
    mark: '▦',
  },
  {
    id: 'playingcards',
    signIn: true,
    name: 'PlayingCards.io',
    url: 'https://playingcards.io/',
    hosts: ['playingcards.io'],
    embed: true,
    about:
      'A virtual card table: pick a ready-made game or set up any card or tabletop game yourself, and play it online with friends.',
    how: 'Pick a game or a blank table to make a room and copy its link.',
    invite: 'link',
    link: 'https://playingcards.io/',
    developer: '',
    publisher: '',
    released: '',
    genres: ['Card games', 'Tabletop'],
    hue: 120,
    mark: '♠',
  },
  {
    id: 'jackbox',
    name: 'Jackbox',
    url: 'https://jackbox.tv/',
    hosts: ['jackbox.tv'],
    embed: true,
    about:
      'The Jackbox Party Pack is a series of party video games by Jackbox Games, a new pack about once a year since 2014. One person runs the game and shares their screen in the call; everyone else plays on their own device by entering the room code at jackbox.tv.',
    link: 'https://www.jackboxgames.com/',
    developer: 'Jackbox Games',
    publisher: 'Jackbox Games',
    released: 'November 2014 (first pack)',
    genres: ['Party'],
    how: 'The host starts a Jackbox game on their computer and shares the screen in the call. Share the 4-letter room code it shows; everyone types it in here.',
    invite: 'code',
    hue: 280,
    mark: '◆',
  },
];

export const playGame = (id: string | undefined) => PLAY_GAMES.find((g) => g.id === id);

export function linkFitsGame(game: PlayGame, href: string): boolean {
  try {
    const u = new URL(href);
    return (
      u.protocol === 'https:' &&
      !u.port &&
      !u.username &&
      !u.password &&
      game.hosts.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`)) &&
      (!game.path || u.pathname.startsWith(game.path))
    );
  } catch {
    return false;
  }
}

/** The room of a built-in game in its link, or the room itself. */
export function builtInRoom(game: PlayGame, join: string): string | undefined {
  if (!game.builtIn) return undefined;
  let room: string | null = join;
  if (join.includes('/')) {
    try {
      const u = new URL(join);
      room = u.pathname.endsWith(`/games/play/${game.id}/`) ? u.searchParams.get('join') : null;
    } catch {
      return undefined;
    }
  }
  return room && /^[0-9a-f]{16}$/.test(room) ? room : undefined;
}

/** A game's link in one fixed form, or undefined when it isn't one of its links. A built-in game's
 *  link always gets the address we're on: friends may use another one for the same server. */
export function cleanLink(game: PlayGame, href: string): string | undefined {
  if (game.builtIn) {
    const room = builtInRoom(game, href);
    return room && `${window.location.origin}/games/play/${game.id}/?join=${room}`;
  }
  return linkFitsGame(game, href) ? new URL(href).href : undefined;
}

/** The game a link belongs to (colonist.io/#abc, www.skribbl.io/?xyz), if any. */
export function playGameForLink(href: string): PlayGame | undefined {
  return PLAY_GAMES.find((g) =>
    g.builtIn
      ? href.startsWith(`${window.location.origin}/`) && !!builtInRoom(g, href)
      : linkFitsGame(g, href)
  );
}

/** A pasted invite checked against its game: the https link, or the room code in capitals. */
export function cleanInvite(game: PlayGame, raw: string): string | undefined {
  const text = raw.trim();
  if (game.invite === 'code') {
    const code = text.toUpperCase();
    return /^[A-Z]{4}$/.test(code) ? code : undefined;
  }
  return cleanLink(game, text);
}

export function personalLink(game: PlayGame, invite: string, name: string, host: boolean): string {
  if (!game.withName) return invite;
  const link = new URL(invite);
  game.withName(link, name, host);
  return link.href;
}

export function randomRoomName(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Marks our invite messages, so other Spear clients can tell them from ordinary links. */
export const PLAY_INVITE_KEY = 'org.spear.play';
