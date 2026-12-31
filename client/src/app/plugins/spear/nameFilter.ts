const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

function fold(value: string): string {
  return value.replace(/đ/gi, 'd').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

export function nameMatches(name: string, query: string): boolean {
  const foldedName = fold(name);
  return fold(query)
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => foldedName.includes(word));
}

export function byName(a: { name: string }, b: { name: string }): number {
  return collator.compare(a.name, b.name);
}

export function uploadersOf(sounds: { uploader: string }[]): string[] {
  return [...new Set(sounds.map(({ uploader }) => uploader))].sort((a, b) =>
    collator.compare(a.split(':')[0], b.split(':')[0])
  );
}
