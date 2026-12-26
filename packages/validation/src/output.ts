/** Keeps the beginning and the end of a stream, and never more than that in memory. */
export class HeadAndTail {
  readonly #head: Buffer[] = [];
  #headSize = 0;
  #tail: Buffer[] = [];
  #tailSize = 0;
  #dropped = 0;

  constructor(private readonly limit: number) {}

  add(chunk: Buffer): void {
    const room = this.limit - this.#headSize;
    if (room > 0) {
      const part = chunk.subarray(0, room);
      this.#head.push(part);
      this.#headSize += part.length;
    }
    const rest = chunk.subarray(Math.max(room, 0));
    if (rest.length === 0) return;
    this.#tail.push(rest);
    this.#tailSize += rest.length;
    // Dropped in large pieces, so that many small chunks do not cost much.
    if (this.#tailSize > 2 * this.limit) this.#trim();
  }

  #trim(): void {
    if (this.#tailSize <= this.limit) return;
    const all = Buffer.concat(this.#tail);
    // A copy, so that the large buffer can go.
    this.#tail = [Buffer.from(all.subarray(all.length - this.limit))];
    this.#dropped += all.length - this.limit;
    this.#tailSize = this.limit;
  }

  /** Beginning, and end if there is a gap before it. Lines that the cut went through are left out. */
  read(): { readonly head: string; readonly tail: string | null } {
    this.#trim();
    const [head, tail] = [Buffer.concat(this.#head), Buffer.concat(this.#tail)];
    if (this.#dropped === 0) {
      return { head: Buffer.concat([head, tail]).toString('utf8'), tail: null };
    }
    // Half a line may be half a secret, which redaction would not recognize.
    return {
      head: head.subarray(0, head.lastIndexOf(10) + 1).toString('utf8'),
      tail: tail.includes(10) ? tail.subarray(tail.indexOf(10) + 1).toString('utf8') : '',
    };
  }
}

/** Keeps everything up to a limit, and nothing if there is more. */
export class WholeOrNothing {
  #chunks: Buffer[] = [];
  #size = 0;

  constructor(private readonly limit: number) {}

  add(chunk: Buffer): void {
    this.#size += chunk.length;
    if (this.#size > this.limit) this.#chunks = [];
    else this.#chunks.push(chunk);
  }

  read(): string | null {
    return this.#size > this.limit ? null : Buffer.concat(this.#chunks).toString('utf8');
  }
}
