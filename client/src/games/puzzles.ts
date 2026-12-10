export function gridWinner(board: readonly number[]): number {
  for (let row = 0; row < 4; row++) for (let col = 0; col < 4; col++) {
    const owner = board[row * 4 + col];
    if (!owner) continue;
    for (const [dy, dx] of [[0, 1], [1, 0], [1, 1], [1, -1]]) {
      const y = row + dy * 2;
      const x = col + dx * 2;
      if (y >= 0 && y < 4 && x >= 0 && x < 4 &&
          board[(row + dy) * 4 + col + dx] === owner && board[y * 4 + x] === owner) return owner;
    }
  }
  return 0;
}

export function matchDeck(random: () => number = Math.random): number[] {
  const cards = [1, 2, 3, 4, 5, 6, 1, 2, 3, 4, 5, 6];
  for (let i = cards.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [cards[i], cards[j]] = [cards[j], cards[i]];
  }
  return cards;
}
