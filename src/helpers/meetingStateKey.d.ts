export function meetingStateKeyOf(
  notes: readonly {
    id: number;
    note_type?: string | null;
    call_split_dismissed?: number | null;
    enhanced_content?: string | null;
    transcript?: string | null;
  }[]
): string;

export function meetingIdsOfKey(key: string): number[];
