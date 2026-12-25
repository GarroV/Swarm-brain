-- demo: transcript for the seeded review draft "Q4 planning", so the review screen shows the Transcript tab.
-- Definition-only migration, same pattern as 20261113161000: patches demo_reset() in place,
-- does not invoke it and does not touch current demo rows (the next scheduled reset applies it).
do $patch$
declare
  v_definition text := pg_catalog.pg_get_functiondef('public.demo_reset()'::regprocedure);
  v_anchor constant text := '  -- ── 4. Доска проектов: вкладка, пространство спринтов, направления, инициативы ──────────';
  v_marker constant text := '  -- demo-reset: draft transcript (Q4 planning)';
  v_block constant text := $block$  -- demo-reset: draft transcript (Q4 planning)
  update public.meetings set transcript = $tr${"language": "en", "model": "demo", "segments": [{"start": 0, "end": 6, "text": "Okay, let's start. Q4 planning: three things we need to agree on today.", "speaker": "Demo Guest"}, {"start": 8, "end": 19, "text": "Store number seven opens before the holiday season, the loyalty wallet goes live in all markets, and peak-hour ticket time drops under four minutes everywhere.", "speaker": "Demo Guest"}, {"start": 21, "end": 30, "text": "On store seven, the lease is signed and fit-out starts next week. The opening date is the part I'm worried about.", "speaker": "Tom Farrow"}, {"start": 32, "end": 36, "text": "What do you need from us to hold the date?", "speaker": "Demo Guest"}, {"start": 38, "end": 48, "text": "Equipment ordered six weeks before opening, and hiring started three weeks before. If we order this week, we make it.", "speaker": "Tom Farrow"}, {"start": 50, "end": 56, "text": "Good. Tom, can you put together the opening weekend plan for store seven?", "speaker": "Demo Guest"}, {"start": 58, "end": 65, "text": "Yes, I'll write it up with the soft opening for neighbours first, then the full weekend.", "speaker": "Tom Farrow"}, {"start": 67, "end": 76, "text": "On the wallet: the app side is nearly there, but refunds on the test card still fail in two cases.", "speaker": "Karl Brenner"}, {"start": 78, "end": 82, "text": "Which markets are we rolling out to first?", "speaker": "Maya Lindqvist"}, {"start": 84, "end": 92, "text": "I'd start with Portugal and Spain, then the Netherlands and Germany, then Poland a week later.", "speaker": "Karl Brenner"}, {"start": 94, "end": 102, "text": "That works for marketing. I'll need the launch date at least two weeks ahead for the in-store posters.", "speaker": "Maya Lindqvist"}, {"start": 104, "end": 110, "text": "Karl, can you send a rollout plan by Friday so Maya can plan around it?", "speaker": "Demo Guest"}, {"start": 112, "end": 118, "text": "Sure, rollout plan by Friday, with the refund fix as the gating item.", "speaker": "Karl Brenner"}, {"start": 120, "end": 125, "text": "Now service speed. Tom, where are we at Harbour Street?", "speaker": "Demo Guest"}, {"start": 127, "end": 136, "text": "Six to seven minutes at peak. Milk steaming is the bottleneck, and moving the fridge next to the bar is the first fix.", "speaker": "Tom Farrow"}, {"start": 138, "end": 144, "text": "Should we write that into the station layout note so every store uses the same setup?", "speaker": "Maya Lindqvist"}, {"start": 146, "end": 154, "text": "Yes, one person on the till, one on espresso, one on milk and hand-off. I'll update the note.", "speaker": "Tom Farrow"}, {"start": 156, "end": 165, "text": "The target is under four minutes in every store by the end of the quarter. Let's review the numbers at the next sync.", "speaker": "Demo Guest"}, {"start": 167, "end": 175, "text": "One more thing: the dairy supplier is moving deliveries to early morning, which should help the opening rush.", "speaker": "Karl Brenner"}, {"start": 177, "end": 186, "text": "Great. To recap: Karl, wallet rollout plan by Friday. Tom, opening weekend plan for store seven. Thanks everyone.", "speaker": "Demo Guest"}]}$tr$::jsonb
  where group_id = c_ws and identity_key = 'granola:demo-q4-planning';

$block$;
begin
  if pg_catalog.strpos(v_definition, v_marker) > 0 then
    if pg_catalog.strpos(v_definition, v_block) = 0
       or pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_marker, '')) <> pg_catalog.length(v_marker) then
      raise exception 'demo_reset_transcript_patch_mismatch';
    end if;
    return;
  end if;
  if pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_anchor, '')) <> pg_catalog.length(v_anchor) then
    raise exception 'demo_reset_transcript_anchor_mismatch';
  end if;
  execute pg_catalog.replace(v_definition, v_anchor, v_block || v_anchor);
end
$patch$;
