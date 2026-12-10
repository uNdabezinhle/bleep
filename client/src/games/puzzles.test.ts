import { expect, it } from "vitest";
import { gridWinner, matchDeck } from "./puzzles";

it("recognizes aligned marks without wrapping rows", () => {
  const board = Array(16).fill(0);
  board[2] = board[3] = board[4] = 1;
  expect(gridWinner(board)).toBe(0);
  board[1] = 1;
  expect(gridWinner(board)).toBe(1);
  const diagonal = Array(16).fill(0);
  diagonal[3] = diagonal[6] = diagonal[9] = 2;
  expect(gridWinner(diagonal)).toBe(2);
});

it("always shuffles exactly six pairs", () => {
  expect(matchDeck(() => 0.2).sort()).toEqual([1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6]);
});
