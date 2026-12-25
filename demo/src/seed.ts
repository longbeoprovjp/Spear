// Spear demo: the made-up people, spaces, rooms and messages the in-browser demo server starts with.
// Times are relative to when the page loads, so the chat always looks like it happened today.
import type { DemoServer } from './server';

export const SERVER = 'spear.demo';
export const uid = (name: string) => `@${name}:${SERVER}`;
/** The visitor: a new member of Alice's server. */
export const ME = uid('guest');
const A = uid('alice');

export const PEOPLE: Record<string, string> = {
  alice: 'Alice',
  guest: 'Guest',
  bob: 'Bob',
  carol: 'Carol',
  dave: 'Dave',
  erin: 'Erin',
  frank: 'Frank',
  grace: 'Grace',
  spearbot: 'Spear bot',
};

const media = (file: string) => `mxc://${SERVER}/${file}`;

const MIN = 60_000;

/** Fills an empty server. `ago(m)` is a timestamp m minutes before now. */
export function seed(s: DemoServer): void {
  const now = Date.now();
  const ago = (minutes: number) => now - minutes * MIN;
  Object.entries(PEOPLE).forEach(([name, display]) => {
    s.addUser(uid(name), display, media(`avatar-${name}.png`));
  });

  const crewMembers = ['bob', 'carol', 'dave', 'erin'].map(uid);
  const t0 = ago(60 * 26);

  // Weekend Crew: the space everyone is in.
  const crew = s.createRoom(A, { name: 'Weekend Crew', topic: 'Game nights, trips and pictures', space: true, ts: t0, members: crewMembers, alias: 'weekend-crew', public: true });
  const general = s.createRoom(A, { name: 'general', topic: 'Say hi! Everyone starts here.', alias: 'general', ts: t0 + 1000, members: crewMembers, public: true });
  const games = s.createRoom(A, { name: 'games', topic: 'Game nights, and the server bot says when a game server is up.', alias: 'games', ts: t0 + 2000, members: [...crewMembers, uid('spearbot')], public: true });
  const clips = s.createRoom(A, { name: 'clips', topic: 'Best moments from game night', ts: t0 + 3000, members: crewMembers });
  const trips = s.createRoom(A, { name: 'trips', topic: 'Planning the next trip', ts: t0 + 4000, members: crewMembers });
  const music = s.createRoom(A, { name: 'music', topic: "Share what you're listening to", ts: t0 + 5000, members: crewMembers });
  const hangout = s.createRoom(A, { name: 'Hangout', topic: 'Drop in any time', call: true, ts: t0 + 6000, members: crewMembers });
  const movie = s.createRoom(A, { name: 'Movie night', topic: 'Fridays at 9', call: true, ts: t0 + 7000, members: crewMembers });
  [general, games, clips, trips, music, hangout, movie].forEach((r) => s.addChild(crew, r, t0 + 8000));

  const study = s.createRoom(A, { name: 'Study Group', topic: 'Homework help and exam prep', space: true, ts: t0 + 9000, members: [uid('carol'), uid('frank')] });
  const homework = s.createRoom(A, { name: 'homework', topic: 'Ask anything', ts: t0 + 9500, members: [uid('carol'), uid('frank')] });
  const exam = s.createRoom(A, { name: 'exam-prep', topic: 'Practice problems and notes', ts: t0 + 9600, members: [uid('carol'), uid('frank')] });
  s.addChild(study, homework, t0 + 9700);
  s.addChild(study, exam, t0 + 9700);

  const book = s.createRoom(A, { name: 'Book Club', topic: 'One book a month', space: true, ts: t0 + 10000, members: [uid('grace'), uid('erin')] });
  const month = s.createRoom(A, { name: 'this-month', topic: 'Chapter talk, no spoilers past the marker', ts: t0 + 10100, members: [uid('grace'), uid('erin')] });
  s.addChild(book, month, t0 + 10200);

  // Public rooms the visitor isn't in yet, to find on Explore Community and join.
  const photo = s.createRoom(uid('grace'), { name: 'Photography', topic: 'Show your best shots, any camera', public: true, alias: 'photography', ts: t0 + 11000, members: [uid('erin'), uid('dave')], join: false });
  const speed = s.createRoom(uid('frank'), { name: 'Speedrunners', topic: 'Routes, splits and personal bests', public: true, alias: 'speedrunners', ts: t0 + 11500, members: [uid('bob')], join: false });
  const cooking = s.createRoom(uid('carol'), { name: 'Cooking', topic: 'Recipes that work in a dorm kitchen', public: true, alias: 'cooking', ts: t0 + 12000, members: [uid('grace')], join: false });

  // A direct message with Bob.
  const dm = s.createRoom(ME, { name: '', topic: '', ts: t0 + 13000, members: [uid('bob')], direct: uid('bob') });

  // general: a conversation with a picture, reactions and a reply
  let ts = ago(95);
  const say = (room: string, who: string, body: string, extra: Record<string, unknown> = {}) => {
    ts += 40_000 + Math.floor(Math.random() * 50_000);
    return s.sendMessage(room, uid(who), { msgtype: 'm.text', body, ...extra }, ts);
  };
  const pic = (room: string, who: string, file: string, body: string, w: number, h: number) => {
    ts += 60_000;
    return s.sendMessage(room, uid(who), { msgtype: 'm.image', body, url: media(file), info: { mimetype: 'image/jpeg', w, h, size: 40_000 } }, ts);
  };
  const react = (room: string, who: string, event: string, key: string) =>
    s.sendEvent(room, uid(who), 'm.reaction', { 'm.relates_to': { rel_type: 'm.annotation', event_id: event, key } }, ts + 5000);

  say(general, 'bob', 'Anyone up for game night on Friday?');
  say(general, 'carol', 'Yes! Valheim again? We never finished the swamp.');
  say(general, 'dave', "I'm in, I'll start the server from the Games page around 8");
  const sunset = pic(general, 'erin', 'sunset.jpg', 'sunset.jpg', 960, 600);
  say(general, 'erin', 'Sunset from the hike today 🌄');
  [['alice', '🔥'], ['bob', '🔥'], ['carol', '😍'], ['dave', '🔥']].forEach(([w, k]) => react(general, w, sunset, k));
  const q = say(general, 'bob', 'Where was that? It looks unreal');
  say(general, 'erin', 'The ridge trail past the lake, about 2 hours up. Worth it!', {
    'm.relates_to': { 'm.in_reply_to': { event_id: q } },
  });
  say(general, 'alice', 'Adding it to the trips channel, we should all go before it gets cold');
  say(general, 'carol', 'Count me in 🙌');
  say(general, 'dave', 'Valheim server is up, password is on the Games page 🎮');
  say(general, 'bob', 'Joining Hangout in 5');
  say(general, 'carol', 'Same, grabbing snacks first 🍿');
  const lastGeneral = say(general, 'alice', 'See you all in there!');

  ts = ago(300);
  say(games, 'dave', 'What should we play this weekend?');
  say(games, 'bob', 'Terraria, I want to finish the hardmode bosses');
  say(games, 'spearbot', '🟢 Valheim server is online. Join: spear.demo:2456');
  say(games, 'carol', "Let's go!");
  const lastGames = say(games, 'erin', 'Bringing the mead 🍺');

  ts = ago(600);
  pic(clips, 'carol', 'night.jpg', 'Night sky', 960, 600);
  pic(clips, 'bob', 'forest.jpg', 'Forest', 960, 600);
  const lastClipsRead = say(clips, 'carol', 'From the camping trip last month');
  say(clips, 'bob', "Last night's boss fight was chaos 😂");
  say(clips, 'dave', 'I died three times in the first minute');
  say(clips, 'erin', 'Clip it next time!');

  ts = ago(800);
  pic(trips, 'dave', 'lake.jpg', 'Lake view', 960, 600);
  pic(trips, 'alice', 'desert.jpg', 'Road trip', 960, 600);
  const lastTripsRead = pic(trips, 'erin', 'snow.jpg', 'First snow', 960, 600);
  say(trips, 'dave', 'Weekend of the 14th works for me');
  say(trips, 'carol', 'Same, I can drive');

  ts = ago(1000);
  say(music, 'erin', 'New album from my favorite band dropped today');
  const lastMusic = say(music, 'bob', 'On repeat since this morning');

  ts = ago(1300);
  say(homework, 'frank', 'Does anyone get question 4 on the problem set?');
  say(homework, 'carol', 'Draw the free body diagram first, then it falls out');
  const lastHw = say(homework, 'frank', 'Oh that makes sense, thanks!');
  ts = ago(1250);
  const lastExam = say(exam, 'carol', 'Practice exam is pinned in the space, due Thursday');

  ts = ago(2000);
  say(month, 'grace', 'This month: a short mystery novel, chapters 1 to 6 by Sunday');
  const lastMonth = say(month, 'erin', 'Just started, already hooked');

  ts = ago(400);
  say(photo, 'grace', 'Golden hour is the best hour');
  say(photo, 'dave', 'Agreed, my phone even looks good then');
  ts = ago(500);
  say(speed, 'frank', 'New personal best on the first level: 1:42!');
  ts = ago(550);
  say(cooking, 'carol', 'Rice cooker pancakes actually work, trust me');

  ts = ago(12);
  say(dm, 'bob', 'Hey, welcome to the server! 👋');
  say(dm, 'bob', "Hangout is where we talk, and the Games page starts the servers. Say hi in general!");

  // Where the visitor has read up to (the welcome DM stays unread): clips and trips have unread messages, like a real day.
  [
    [general, lastGeneral], [games, lastGames], [clips, lastClipsRead], [trips, lastTripsRead], [music, lastMusic],
    [homework, lastHw], [exam, lastExam], [month, lastMonth],
  ].forEach(([room, event]) => s.setReceipt(room, ME, event, now - 60_000));

  // Four friends are in the Hangout voice room right now.
  crewMembers.forEach((user, i) => s.addCallMember(hangout, user, now - (i + 1) * 3 * MIN));

  s.rooms.general = general;
  s.rooms.hangout = hangout;
  s.rooms.games = games;
}
