type Duplicate = { id: string; title: string; source: string } | null;

/** Called only after draft access and linked-entry liveness have been checked.
 * Each adapter reads the same authorized snapshot; none consumes another's enrichment.
 */
export async function readMeetingDetail<T extends Record<string, unknown>>(reads: {
  recorderNames: () => Promise<string[]>;
  oneOnOne: () => Promise<unknown>;
  origin: () => Promise<T>;
  duplicate: () => Promise<Duplicate>;
  recordingNow: boolean;
}) {
  const [recorder_names, in_base_duplicate, one_on_one, origin] = await Promise.all([
    reads.recorderNames(),
    reads.duplicate(),
    reads.oneOnOne(),
    reads.origin(),
  ]);
  return { ...origin, recorder_names, one_on_one, recording_now: reads.recordingNow, in_base_duplicate };
}
