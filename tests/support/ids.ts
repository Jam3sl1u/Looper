import { ID_PREFIXES, type Id, type IdKind } from '@reviewloop/contracts';

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** Valid IDs in increasing order, the same in every run. */
export class SequentialIds {
  #count = 0;

  readonly next = <K extends IdKind>(kind: K): Id<K> => {
    let rest = ++this.#count;
    let ulid = '';
    while (ulid.length < 26) {
      ulid = CROCKFORD.charAt(rest % 32) + ulid;
      rest = Math.floor(rest / 32);
    }
    return `${ID_PREFIXES[kind]}_${ulid}`;
  };
}
