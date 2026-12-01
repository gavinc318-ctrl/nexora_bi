// Rounds of queries on one page (LD-05 chapter 4, 2026-12-01): each round is numbered when it starts and its results
// are taken only while it is still the latest. A slow round answering after a newer one has started is dropped --
// otherwise the page would show the old conditions' figures under the new conditions.
export class Rounds {
  private latest = 0

  /** A new round: every earlier one is now stale */
  start(): number {
    this.latest += 1
    return this.latest
  }

  isLatest(round: number): boolean {
    return round === this.latest
  }
}
