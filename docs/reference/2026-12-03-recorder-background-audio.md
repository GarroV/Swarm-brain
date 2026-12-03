# Background audio and brief microphone use

Branch: `GarroV/recorder-webinar-autostop-1203`.

A production read-only investigation found a recording linked to a deliberately
selected calendar continuation. The server kept a longer recording of that event
and retained this client's audio as a backup. The misleading notification described
this as transfer into another meeting, rather than a deferred local copy.

The actual interruption was separate: a brief unrelated microphone use set
callSeenDuringRec, and three subsequent released-microphone samples stopped the
recording even though system speech remained audible. `micReleased` no longer ends a recording independently. A pause after unrelated
microphone use must not end a listen-only call either. Existing room, prolonged
silence and duration guards decide the end; calendar identity/claim decisions
are unchanged.

Verification: AutoStopRuleTests, 22 passed; localization placeholder parity passed.
The regression covers an audible background stream, a short microphone activation,
its release and continued audio; the immediate failure case still stops through the independent prolonged-silence
guard. The signed personal build 48 preserves the installed private build
47 UI baseline and the same designated requirement. The build input, artifact and
verification are kept in the internal workbench, not owner-facing reports.

No recording was resent or relabelled, no server data was modified, and no shared
recorder update feed was published. Installation of the personal candidate is
pending the owner's explicit approval. Private baseline Git history is not pushed.
