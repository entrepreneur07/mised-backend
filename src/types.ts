// Shapes mirroring the MISeD dataset (see mised_dataset_format.md).

export interface RawSegment {
  text: string;
  speakerName: string;
}

export interface RawIndexRange {
  startIndex: number;
  endIndex: number;
}

export interface RawTurn {
  query: string;
  response: string;
  responseAttribution?: { indexRanges?: RawIndexRange[] };
  queryMetadata: {
    queryType: string;
    isContextDependent: boolean;
    isUnanswerable: boolean;
  };
}

export interface RawRecord {
  dialogId: string;
  meeting: { meetingId: string; transcriptSegments: RawSegment[] };
  dialog: { dialogTurns: RawTurn[] };
}

export type QueryType =
  | "QUERY_TYPE_SPECIFIC"
  | "QUERY_TYPE_GENERAL"
  | "QUERY_TYPE_YES_NO";
