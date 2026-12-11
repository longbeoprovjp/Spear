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

export const PLAY_GAMES: PlayGame[] = [
  {
    id: 'colonist',
    name: 'Colonist',
    url: 'https://colonist.io/',
    hosts: ['colonist.io'],
    embed: true,
    about:
      'A free online game in the style of the board game Catan: settle an island, trade resources and build roads and cities. Play alone or with friends, no download or sign-up needed. It launched in December 2017; Wikipedia notes it is not licensed or endorsed by Catan\'s makers.',
    link: 'https://colonist.io/',
    developer: 'Colonist, LLC',
    publisher: 'Colonist, LLC',
    released: 'December 2017',
    genres: ['Board game', 'Strategy'],
    how: 'Create a private room on Colonist, copy its invite link and share it here.',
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
    how: 'Pick a name, press Create Private Room, copy the invite link and share it here.',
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
      'A party game for two teams: each team\'s spymaster gives one-word clues that point to their team\'s words on a 5×5 grid, and teammates guess them while avoiding the other team\'s words and the assassin. The board game came out in 2015; its makers released this official web version in 2022.',
    how: 'Press Create room, copy the room link and share it here.',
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
    name: 'PlayingCards.io',
    url: 'https://playingcards.io/',
    hosts: ['playingcards.io'],
    embed: true,
    about:
      'A virtual card table: pick a ready-made game or set up any card or tabletop game yourself, and play it online with friends.',
    how: 'Pick a game or a blank table to make a room, copy its link and share it here.',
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

const hostOf = (href: string): string | undefined => {
  try {
    const u = new URL(href);
    return u.protocol === 'https:' ? u.hostname.toLowerCase() : undefined;
  } catch {
    return undefined;
  }
};

/** The game a link belongs to (colonist.io/#abc, www.skribbl.io/?xyz), if any. */
export function playGameForLink(href: string): PlayGame | undefined {
  const host = hostOf(href);
  if (!host) return undefined;
  return PLAY_GAMES.find((g) => g.hosts.some((h) => host === h || host.endsWith(`.${h}`)));
}

/** A pasted invite checked against its game: the https link, or the room code in capitals. */
export function cleanInvite(game: PlayGame, raw: string): string | undefined {
  const text = raw.trim();
  if (game.invite === 'code') {
    const code = text.toUpperCase();
    return /^[A-Z]{4}$/.test(code) ? code : undefined;
  }
  return playGameForLink(text)?.id === game.id ? new URL(text).href : undefined;
}

/** Marks our invite messages, so other Spear clients can tell them from ordinary links. */
export const PLAY_INVITE_KEY = 'org.spear.play';
