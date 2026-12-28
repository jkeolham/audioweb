# Item 16: speaker assignment fix

Cause: labels alternated by turn index (i%2) with no voice analysis, so
one speaker pausing mid-thought split into two turns and flipped every
later label; stereo channel separation was mixed away.

Fix:
- assignSpeakers(): per-turn acoustic features (autocorrelation pitch,
  spectral centroid, zero-crossing rate, level, stereo channel balance)
  z-scored and split into two deterministic duration-weighted clusters.
  The first turn's cluster is the instructor (flip button unchanged).
  Indistinguishable clusters fall back to alternation.
- mergeSameSpeaker(): adjacent same-speaker turns merge when the gap
  is <= 3s; longer gaps keep separate turns with the same label.
- splitTurns defaults: minSilence 700->400ms, minTurn 300->150ms so
  short replies/backchannels become their own turns for clustering.
- stt-main passes stereo channels through for channel-balance features.

Tests: npm test 27 pass (23 existing + 4 new: same-speaker consecutive
turns, stereo channel balance with identical pitch, merge gap rule,
short-reply splitting). Real-recording accuracy needs verifier check.
