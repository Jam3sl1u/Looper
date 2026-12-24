export interface Place {
  readonly file: string;
  readonly startLine: number | null;
  readonly endLine: number | null;
}
/** Follows a recorded place to the current version. Null when it no longer exists. */
export type MapPlace = (place: Place) => Place | null;
