export enum CreateRoomType {
  TextRoom = 'text',
  VoiceRoom = 'voice',
  // Spear: a voice room with a shared video/music player (plugins/spear/watch.ts).
  WatchRoom = 'watch',
}

export enum CreateRoomAccess {
  Private = 'private',
  Restricted = 'restricted',
  Public = 'public',
}
