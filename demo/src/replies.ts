// Spear demo: the made-up friends answer when the visitor writes, so the chat feels alive.
// Simple keyword matching with a few canned lines; one answer per message, never a flood.
import type { DemoServer, MEvent } from './server';
import { ME } from './seed';

const LINES: [RegExp, string[]][] = [
  [/\b(hi|hey|hello|yo|sup)\b/i, ['Hey! 👋', 'Hi Alice!', 'Heyyy', 'Hello hello']],
  [/game|play|valheim|minecraft|terraria/i, ["I'm down for a game", 'Start the server from the Games page, I can join in 10', 'Only if we finish the swamp this time 😅']],
  [/call|voice|hangout|join/i, ["I'm in Hangout already, come say hi", 'Joining in a sec', 'Give me 5 minutes']],
  [/pic|photo|picture|image|look/i, ['Wow, that looks great', 'Where was that?', 'Saving that one 😍']],
  [/\?$/, ['Good question, no idea 😂', 'I think so?', 'Ask Dave, he always knows', 'Yes!']],
  [/lol|haha|😂|🤣/i, ['😂😂', 'lmao', 'haha same']],
  [/thank/i, ['Anytime!', 'No problem 🙌']],
];
const FALLBACK = ['Nice 👍', 'Haha true', 'Agreed', 'Same here', 'Love that', 'For real', '🔥🔥', 'Sounds good!'];

const pick = <T>(a: T[]): T => a[Math.floor(Math.random() * a.length)];

export function startReplies(s: DemoServer, say: (text: string) => void) {
  s.onUserCall = (roomId: string, joined: boolean) => {
    if (!joined) return;
    const room = s.roomMap.get(roomId);
    if (!room) return;
    const inCall = [...room.state.values()].some(
      (e) => e.type === 'org.matrix.msc3401.call.member' && e.sender !== ME && e.content.application
    );
    const friends = s.members(room).filter((u) => u !== ME && !u.startsWith('@spearbot'));
    if (inCall || !friends.length) return;
    window.setTimeout(() => {
      s.addCallMember(roomId, pick(friends), Date.now());
      say('A friend joined your call. (In the demo nobody can hear you: calls need your own server.)');
    }, 4000);
  };
  let lastReply = 0;
  let toldAboutReplies = false;
  s.onUserMessage = (roomId: string, ev: MEvent) => {
    if (ev.sender !== ME) return;
    const room = s.roomMap.get(roomId);
    if (!room) return;
    const others = s.members(room).filter((u) => u !== ME && !u.startsWith('@spearbot'));
    if (!others.length || Date.now() - lastReply < 4000) return;
    lastReply = Date.now();
    const body = String(ev.content.body ?? '');
    const who = pick(others);
    const line = pick(LINES.find(([re]) => re.test(body))?.[1] ?? FALLBACK);
    const isMedia = ev.content.msgtype === 'm.image' || ev.content.msgtype === 'm.video';
    const text = isMedia ? pick(['Wow 😍', 'That is so good', 'Saving that one']) : line;
    window.setTimeout(() => s.setTyping(roomId, who, true), 900);
    window.setTimeout(() => {
      s.setTyping(roomId, who, false);
      s.sendMessage(roomId, who, { msgtype: 'm.text', body: text });
      if (!toldAboutReplies) {
        toldAboutReplies = true;
        say('Your friends here are made up, and their answers are canned. Real people would answer on your own server.');
      }
    }, 2400 + Math.random() * 1500);
    // Sometimes someone reacts too.
    if (Math.random() < 0.4 && others.length > 1) {
      const fan = pick(others.filter((u) => u !== who));
      window.setTimeout(() => {
        s.sendEvent(roomId, fan, 'm.reaction', { 'm.relates_to': { rel_type: 'm.annotation', event_id: ev.event_id, key: pick(['👍', '😂', '🔥', '❤️']) } });
      }, 1600);
    }
  };
}
