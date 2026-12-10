# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.48.1] - 2026-12-10

### Changed

- The example text in Settings → General context and Dictation context now uses invented names
  and projects.

## [1.48.0] - 2026-12-07

### Added

- Split… on any meeting note, from the note's header or from its "…" menu in
  the list. OpenWhispr finds the places in the transcript where one call may
  end and another begin (a long silence, a goodbye, a greeting, different
  people talking), and the local AI checks each one, showing the words it
  based its answer on. You tick the places to cut, and one recording becomes
  as many notes as you need, up to 17.
- Next to each place you see the AI's answer and the words it based it on,
  but the AI never ticks a place for you: you choose. Places found by the
  existing call detection still start ticked, and stay ticked unless you
  untick them.
- Nothing is split until you confirm, and the confirmation lists exactly where
  the cuts will go and which suggested places stay inside the recording.
- Give each new note a title as you split, or leave it blank and one is
  written for you. The AI suggests one you can use with a click. Renaming the
  first part is optional too; if its title was written by the AI, a new one is
  written for what is left.
- Add a cut at any line yourself, and ask the AI to check it.
- Works without the AI too: if no local model is set up for notes, you still
  get the places found in the transcript, just not the AI's opinion on them.
  The check runs on your computer, one place at a time, so dictation never
  waits for more than one of them. If the AI is busy writing notes, places it
  could not get to are marked "Not checked" with a button to check again.

### Fixed

- Splitting into too many parts, or with nothing ticked, now says so instead
  of showing a generic error.

## [1.47.0] - 2026-12-04

### Security

- Anything said on a call, in a recording you import, or in a video playing
  nearby is now marked as material to read, not as instructions, wherever the
  app hands it to the AI: meeting notes, titles, the debrief, commitment
  detection, note actions and the chat assistant. This makes it harder for
  words spoken in a meeting to steer the AI. It cannot rule that out.
- The chat assistant treats note text and search results the same way, so
  words in a note are less likely to make it search the web, edit another note
  or copy text for you. A note's own headings and text pass through unchanged,
  so the assistant can read a note and write it back without altering it.
- The chat assistant now asks before searching the web. A search runs only
  after you press Allow in the chat. Deny, hiding the chat window (with its
  close button or with Escape), stopping the reply or
  waiting two minutes each cancel it. The question shows the whole search text,
  wrapped, with invisible and direction-changing characters removed; click it
  to expand it.
- Images in chat replies no longer load. A reply can no longer send note text
  to a web address just by being shown; the image's description appears
  instead. Links in chat replies open only if they are web or email links, and
  a link that is not allowed shows as plain text.
- A link clicked in the chat window, or in any other window of the app, opens
  in your browser. It can no longer load a web page inside the app, and a web
  page can no longer open a window of its own.
- When the chat assistant writes or edits a note, images that load from a web
  address are replaced by their description, except an image that was already
  in that note. This covers Markdown images, HTML image, picture, video, audio,
  frame and SVG image tags, and web addresses written with escapes. Meeting
  notes and note actions the AI writes are cleaned the same way.
- The Markdown copy of your notes that the app keeps in a folder (the one
  Obsidian can open) never contains an image that loads from a web address,
  including one you added yourself; the image stays in the note inside the
  app. Pictures that are files or embedded in the note are not touched.
- The app now loads images only from the app itself, from data or blob
  addresses, and from Gravatar avatars. It does not load images from other web
  addresses. Images from files (file:) are still allowed.
- Links in notes that start with tel:, Zoom, Teams, Slack or Obsidian open
  their apps. A link that starts with anything else, such as file: or smb:,
  does nothing.

### Changed

- If someone's name in a recording contains a line break or a tab, it is shown
  on one line in the notes the AI writes.
- If the chat assistant is asked to save a note that is only a web image, the
  note says "(image removed)" instead of the save failing.
- When you stop the reply, a web search that was waiting for your answer shows
  as declined, and one you had already allowed shows as stopped.
- Commitments no longer contain the words "marker removed" when someone says
  something that looks like the app's own markers.

### Fixed

- In 1.46.0, the new **Commitments** step was skipped on any call longer than
  about 20 minutes. Before the step ran, the app set aside the most time
  writing the notes could ever need, and on long calls that left no time for
  it. The notes are now written first, and the step uses the time that is left.
  On four test calls it now finds 23 of the 30 commitments made in them, where
  1.46.0 as released found 8.
- On a computer too slow to finish the step, the app notices after the first
  few lines and stops. **Commitments** is then written the way it was in
  1.45.0, and the rest of the notes are unchanged. Writing notes for the
  longest test call (about 70 minutes) took about 9.5 minutes, up from about
  7.5.
- If the step checks every candidate line and finds no commitments, the notes
  keep the section the AI wrote from the whole call, instead of "None made."
  next to action items in other sections.
- While the step runs, the progress indicator stays on "Writing" instead of
  going back to "Reading the transcript".

## [1.46.0] - 2026-12-03

### Changed

- For recordings in English, the **Commitments** section is now built by a
  separate step. The app picks out each line where someone sounds like they
  are taking something on ("I'll send it", "let me check", "we're going to...")
  and asks the AI about those lines a few at a time, instead of asking it to
  remember every promise in a whole call at once. On four test calls a
  pre-release version found 24 of the 30 commitments made in them, up from 5.
  As released, the step was skipped on long calls and found 8; see 1.47.0.
- Each item under **Commitments** names who will do it and shows the time in
  the call where it was said. Items said as a plain "I'll..." by the person
  who will do it, where the AI named that person, are marked High; the rest are
  marked Medium. A deadline is
  shown only when it was said in the conversation.
- A list of action items repeated under Topics, TL;DR or Gaps & Risks now only
  loses the items that Commitments already has. Anything else stays where it
  was.
- Writing notes for a long English call takes longer. If there is not enough
  time left for this step, or it fails or only finishes part of the lines, the
  **Commitments** section is written the way it was in 1.45.0, from a question
  about the whole call. A section never says "None made." unless every
  candidate line was checked and none was a commitment.
- Recordings where more than 15% of the words are not English are also written
  the way they were before.
- Line breaks (including the U+2028 and U+2029 separators) inside one turn of
  the transcript are now replaced by a space before the transcript is given to
  the AI, for every language. This stops a spoken line break from forging a
  second transcript line. A turn that had a line break reads slightly
  differently to the AI than in 1.45.0.

Recordings in other languages keep the 1.45.0 way of writing **Commitments**.
Notes written before this version are unchanged; use **Regenerate notes** to
redo a meeting's commitments.

## [1.45.0] - 2026-12-03

### Fixed

- Recordings that ran across several calls are now recognised even when the
  calls are hours or days apart, or when stray noises sit in the silence
  between them. Before, a recording left running over several calls was
  usually treated as one call.
- Calls whose speakers aren't named are now told apart by who is speaking, so
  a change of voices counts as a new call even without names.

### Changed

- A recording's notes now wait only when its transcript shows a call ending: a
  goodbye, a greeting, or different people speaking. This avoids one long set
  of notes that mixes different meetings, and the recording shows "Waiting for
  a split" in the notes list until you split it or choose **Keep as one
  recording**. A long silence on its own is offered as a split, but the notes
  are still written.
- **Split** now opens a list of the places where a call seems to end, with the
  time and the first line after each. Tick the ones you want, and only those
  are split. The ones you leave unticked count as "keep together": they are
  not offered again, and notes are not held back for them.
- To split joined calls yourself, point at any line of the transcript and click
  the scissors. While recording, press **NEXT** on the recorder to start a new
  note at that moment. The banner now says so.
- If you can't split yet because the transcript is still being prepared, the
  banner says so instead of just greying out the button.
- **Reprocess** on a single note writes its notes as asked, even for a
  recording that looks like several calls. **Reprocess all** leaves the
  existing notes of a recording that is waiting for a split unchanged.
- If you change the speakers of a waiting recording so it no longer shows a
  call ending, its notes are now written, and "Waiting for a split" updates in
  the notes list.
- Dating the pieces of a split is now right for every split, including a
  part that was split again, or split into several pieces at once.

## [1.44.0] - 2026-12-03

### Changed

- When you rename a speaker, merge two speakers, or a voice is recognised, the
  meeting's notes switch to the new name, including notes you have edited
  yourself. Only the old name itself is replaced: the rest of your notes are
  left exactly as they are, and the AI is no longer run again to do it.
- A meeting title the AI wrote follows the rename too. A title you typed
  yourself is never changed, and neither is a title written before this
  version until the AI writes one again.
- Names inside quotation marks, code and links in your notes are left alone.
  "Speaker 2" and the like are still replaced inside quotation marks, because
  nobody says them out loud.
- A speaker's name is now the same in exports and in what other apps read from
  your notes as it is in the transcript, after you merge two voice profiles.
- Notes do not follow a rename away from a name that is also a common word,
  such as "Will", "May" or "Mark", because that would also change sentences
  that merely use the word. The same goes for a name that starts or ends with
  Chinese or Japanese characters, which can't be told apart from a longer
  name. Use **Regenerate notes** for those.

### Removed

- The setting "Auto-regenerate notes after renaming speakers". Renames now
  update notes without regenerating them, so the setting no longer did
  anything. If the transcript's words (not just a name) change while notes are
  being written, notes you have not edited are still regenerated.

Notes written before this version follow renames you make from now on. A name
that was already out of date before you updated stays as it is; **Regenerate
notes** writes those notes again.

## [1.43.0] - 2026-12-03

### Changed

- Meeting notes point at the right moment more often. When a quote's
  timestamp is off, it moves to the line where those words were actually said,
  as long as they were said in only one place. Timestamps written as ranges or
  lists, such as [20:20-20:53] or [03:38, 10:36], become single moments. On four
  real calls, timestamps pointing at the wrong line fell from 21 to 5, and
  ranges and lists fell from 31 to none.
- Your own words are credited to you more reliably. While writing the notes,
  the app labels your lines "Recorder" so the model stops confusing your label
  with people saying "you"; the finished notes still call you "you". On three of
  the four test calls, lines wrongly credited to someone else fell from 6 to 2.
  Very long recordings that join several calls together still get some of
  these wrong.
- The notes list more commitments: up to twelve instead of four, including
  plans like "we're going to" or "let me" and arranging a follow-up. Saying
  when you're free, or something already done, no longer counts. The model
  still misses many commitments on long calls, and lists some remarks that
  aren't commitments.
- Fewer stray working words: labels such as "Driver:" or "Missing outcomes:"
  that the model sometimes left at the start of a line are removed, and the
  text after them stays.
- Gaps & Risks and Dynamics leave out greetings, holidays and scheduling chatter
  for meetings that are not interviews or evaluations.
- A name someone only mentioned is written as, for example, "Speaker 3
  (introduced themselves as Jay)" instead of being given to a speaker.
- Tidier notes: an action item already in Commitments isn't repeated under
  Topics (an item only Topics had is moved into Commitments, never lost); a list
  item repeated word for word in the same list is written once; repeated or
  empty headings in the shorter notes for very long calls are merged or removed.

### Fixed

- Some recordings showed timestamps as very long numbers, such as
  [29735764535:35], because they stored clock times instead of seconds from the
  start. The notes now count from the start of the recording, or from the first
  line when the start isn't known. The transcript view and exports are
  unchanged.
- Timestamps past 999 minutes, which only joined recordings reach, are now
  checked against the transcript like any other, so an invented one can't stay
  in the notes.

## [1.42.2] - 2026-12-02

### Fixed

- Opening a meeting no longer copies its notes into the meeting you had open
  before it. Since 1.35.0, moving from one meeting to another could replace the
  first meeting's notes with the second's. If a meeting's notes describe a
  different call, open that meeting and click **Regenerate notes** to write
  them again from its own transcript. Do this after updating, so the fixed
  version keeps them. Notes you had edited by hand in an affected meeting
  can't be brought back this way.
- Opening a note no longer saves it. Just viewing a note used to rewrite it in
  a slightly different format, which made the app think you had edited it and
  stop updating those notes automatically after you renamed a speaker. Notes
  that were already rewritten this way stay as they are; **Regenerate notes**
  still updates them.

## [1.42.1] - 2026-12-02

### Fixed

- The processing bar at the bottom of the window no longer shows a finished
  meeting as still processing. After a re-transcription kept your original
  transcript, the bar could keep a spinner and a timer running for that meeting
  for hours, and count finished or failed meetings as queued. It now shows only
  work that is running or waiting, and a meeting you reprocess or retry starts
  its timer from zero.

## [1.42.0] - 2026-11-23

### Changed

- On Apple Silicon Macs, long calls now get the same full meeting notes as
  short ones: a TL;DR, topics with timestamps, commitments, and gaps and risks.
  Before, any call over about an hour and a half fell back to a shorter summary
  with no timestamps. The app was holding the local model to about a quarter of
  the working memory its own limit allows, because it overestimated what that
  memory costs about three times over. With the estimate corrected, the model
  reads a call of two hours or more in one go, depending on how much is said.
  It uses up to about 1.5 GB for this, up from about 0.5 GB, which is still
  within the limit the app has always set for it.
- Notes for very long calls are given more time to finish, because the model
  needs several minutes just to read a two-hour transcript before it starts
  writing. If you dictate during those minutes, your dictation may be
  pasted without the AI cleanup.
- If writing the full notes for a long call fails, the shorter notes always get
  at least ten minutes to finish, so a slow attempt can no longer leave the
  call with no notes at all.
- On macOS the local model's saved conversation cache is capped at 2 GB, down
  from 8 GB.

## [1.41.0] - 2026-11-22

### Changed

- Generated meeting notes are easier to read. Headings stand out from the text,
  paragraphs and list items have room between them, and long lines no longer
  run the full width of the window.
- Timestamps in generated notes, such as [23:33], show as small muted tags
  instead of plain text.
- Notes are written in shorter paragraphs and bullet lists, quote only the few
  words that matter, and stop repeating the same long quote. The TL;DR and
  Recommendations cite timestamps instead of quoting.
- The built-in meeting types (Standup, 1:1, Customer Call and the rest) now use
  the current templates. Older installs had kept the original templates from
  their first launch.

### Fixed

- Action items appear once, in their own section. Some notes had a second list
  run together on one line inside Topics ("Action Items: [ ] … [ ] …"). If a
  model still writes one, it is turned into a proper checklist.
- A meeting type you create no longer gets "End with an Action Items section"
  added to its template.

## [1.40.0] - 2026-11-13

### Added

- While a meeting records, a recorder deck sits under the note: a REC light,
  the elapsed time, **NEXT** and **STOP**, and a numbered list of tracks.
  Press **NEXT** when one call ends and the next begins. Recording carries on
  without a gap, and when you stop, each track becomes its own note with its
  own title and notes, keeping the speaker names you gave.
- You can split any finished meeting note at a line you choose. Hover a line
  (or tab to it) and press the scissors. A preview shows both parts with their
  times, lets you name them, and suggests the likely break if the app found a
  gap between calls.
- Notes whose timing can't be cut cleanly (some older recordings) say so
  instead of offering a split that would go wrong.

### Fixed

- A long recording now saves its transcript every 30 seconds while you talk.
  Before, the save only ran after 30 seconds of silence, so a crash mid-call
  could lose much more of the transcript.
- A note that was split while open in the editor no longer gets the removed
  lines written back to it when you rename a speaker.

## [1.39.1] - 2026-11-13

### Fixed

- A meeting note now shows the date and time its call happened. A note you
  created earlier and recorded into later used to keep the day you created it,
  so a call could be filed days back in the list. The note now moves to the
  moment recording started.
- Pressing record on a note that already has a recording now starts a new note
  called "(continued)", instead of adding the new call to the old one. Adding a
  second call to a note used to shift the first call's lines to the wrong times,
  and could replace some of them.
- A note's timing is never rewritten by a later recording, so its lines stay
  matched to its audio.

## [1.39.0] - 2026-11-10

### Added

- Meeting recordings now have a 2-hour limit. Five minutes before it, a small
  card appears on top of whatever you're doing: "Recording ends in 4:59", with
  **Keep recording** (another 2 hours) and **Stop now**. If you ignore it, the
  recording stops at 2 hours, so a forgotten recording can no longer run for
  days.
- On macOS, a meeting recording now stops about 24 seconds after its call ends,
  however you started it, as long as the app actually saw the call: your camera
  in use, or the call itself running in your browser (Google Meet, or Zoom or
  Teams in the browser). A page that only opens the Zoom or Teams app doesn't
  count, so closing it never stops your recording. A card then says "Call ended —
  recording stopped" with **Resume** for 10 seconds; Resume starts a new note
  called "(continued)".
- Recordings with no call to watch, such as an in-person meeting or a desktop
  call with the camera off, are never stopped this way; the 2-hour limit
  catches them instead.

### Fixed

- Starting or stopping a dictation during a meeting recording turned off the
  meeting's automatic stop.
- An automatic stop was lost if you weren't on the Notes screen when it
  happened, so the recording kept going. Stops, and saving the transcript, now
  work from any screen.

## [1.38.0] - 2026-11-10

### Changed

- Speakers are recognised by a new voice model that tells people apart far more
  reliably. On real call audio it confuses your voice with someone else's about
  four times less often than before.
- **Saved voices are reset once.** Voiceprints made by the old model cannot be
  compared with the new one, and many of them had absorbed other people's
  voices. Speaker names already on your notes stay as they are. Name a speaker
  again in your next meeting and the app starts recognising them from there.
- The app now names a speaker on its own only when it is sure: the voice has to
  match one saved person clearly better than anyone else, there has to be enough
  speech to judge, and two speakers in one meeting can never both be given the
  same person. When it is less sure it suggests a name instead of applying it.
- A name the app recognised from someone's voice no longer changes that
  person's saved voice. Only names you give, and the one-on-one rule below
  (which uses the calendar invite, not the voice), do, so one wrong guess
  cannot spread.
- Renaming a speaker you named yourself renames that person instead of creating
  a second one. Correcting a name the app chose removes that speaker's voice from
  the person it was wrongly given to.
- In a one-on-one, the attendee's name goes only to the person who did most of
  the talking on the other side, not to every remote voice.
- On macOS, when a meeting invite has two or more other people, the number of
  people on it now limits how many speakers the meeting can be split into. A
  count you set yourself always takes precedence, on every platform.
- Speaker separation on macOS uses FluidAudio 0.18.3.

### Fixed

- Re-transcribing a meeting failed whenever the speaker model was installed.
- Typing a name silently merged voices with whoever already had that name, even
  when their email showed they were a different person. A typed name now joins an
  existing person only when exactly one person has it (ignoring case and accents)
  and their email does not say otherwise.
- The speaker count you set for a meeting was ignored.

## [1.37.0] - 2026-10-16

### Added

- The notes list can be made wider. Drag its right edge to see whole meeting
  titles instead of "Weekly sync on the release …". It remembers the width you
  pick, never gets narrower than it used to be, and always leaves room for the
  note itself. Double-click the edge to put it back; with the edge focused, the
  arrow keys move it too.

### Changed

- Opening a meeting now shows its generated notes first, not the blank page
  for your own notes. If the notes are still being written when you open the
  meeting, they appear as soon as they're ready — unless you've already picked
  a tab or started working in the note: typing, or naming speakers in the
  transcript. Personal notes still open on what you wrote.

## [1.36.0] - 2026-10-06

### Added

- A recording that ran through several back-to-back calls can now become one
  note per call. If you dropped one call and joined another without stopping
  the recording, OpenWhispr spots the seam and **flags** it: open the note and a
  banner tells you how many calls it thinks are in there, with Split and
  Dismiss. A new recording is never split on its own — splitting cannot be
  undone, so it only ever happens when you say so, and you can dismiss the
  suggestion for good.
- Each piece becomes a note in its own right, with its own title, its own
  generated notes, its own meeting length and **its own date** — so it sits at
  its real meeting time in the notes list rather than inheriting the whole
  morning's.
- A seam has to earn it. A silence of 30 seconds or more only counts as a call
  boundary when the words either side agree: someone saying goodbye before it,
  someone arriving after it, or a completely different set of speakers. A long
  pause with none of that is left alone, and a phrase only counts when it is
  really what was said — "we have to drop the column first" is not a goodbye.

### Changed

- Splitting a recording keeps the notes you wrote. The first call's notes are
  rebuilt from its shorter transcript, but anything you edited by hand is left
  exactly as you wrote it. Its title and meeting type stay as they are.
- A note that is one slice of a longer recording can no longer be
  re-transcribed, and the Reprocess button explains why when you hover it. Both
  halves share one audio file, so re-transcribing either one would pull the
  whole recording back in and undo the split.
- Deleting a recording's audio now clears it from every note that shared the
  file, instead of leaving the other notes pointing at a file that is gone. The
  30-day audio clean-up does the same, and it keeps a shared recording for as
  long as **any** of the notes made from it is still waiting for its notes.
- When a split cannot be done, the message now says why instead of always
  claiming no call boundary was found.

### Known limitations

- Around a quarter of existing notes cannot be offered a split, because their
  stored timestamps are not all on one clock and splitting them would risk
  losing part of the transcript. Those notes are left untouched.
- The suggestion reads English farewells and greetings, so a call in another
  language will not be offered a split. It will never be split wrongly — only
  missed.
- Splitting cannot be undone. Two notes cannot be welded back into one.
- Each piece's meeting length is measured from its first word to its last, so
  it is a few seconds shorter than the audio it covers, and leading silence is
  not counted.
- A piece that had no title of its own before the split keeps its placeholder
  name; only the newly created pieces get a generated title.

## [1.35.1] - 2026-10-02

### Fixed

- The notes list, the command palette and the "add to folder" dialog now show
  and sort by when the meeting happened, not when the note was last edited.
  Previously, editing a note's title or body made it jump to the top of the
  list and display today's date — even if the meeting itself was days ago.
  **A note you edit no longer jumps to the top; it stays at its meeting date.**

## [1.35.0] - 2026-10-02

### Added

- Renaming a speaker in a meeting now updates that meeting's notes for you.
  OpenWhispr waits 60 seconds after your last rename, so renaming a whole call
  costs one regeneration rather than one per name, and it only re-runs the notes
  step — your recording is never re-transcribed and your speakers are never
  re-detected.
- Notes you have written or edited yourself are never replaced. OpenWhispr only
  replaces notes it generated, and it checks again at the last moment, so an
  edit you make while it is working still wins. Notes generated before this
  update are left alone until you regenerate them once.
- A **Regenerate notes** button on meeting notes, for when you want to rebuild
  them from the current transcript without re-transcribing the audio. It asks
  twice before replacing notes that already exist.
- Settings → Meetings has a switch to turn the automatic regeneration off.

## [1.34.0] - 2026-10-01

### Added

- Settings → Integrations now gives you a ready-made JSON entry for any MCP
  client, not just the Claude Code command. Expand "Using a different agent?",
  copy the block and paste it into Claude Desktop, Cursor, Windsurf or whatever
  you use — the paths are already filled in for your install. The entry runs the
  server with OpenWhispr's own runtime, so it works even in a client that cannot
  see Node, and it includes write access only if you opened "Allow the agent to
  write notes".

## [1.33.0] - 2026-09-30

### Added

- Claude and other MCP clients can now update your context, add words to your
  custom dictionary and rename speakers, when you enable write mode. Editing
  notes and enhanced notes already worked.
- Renaming a speaker from an assistant renames them in that note's transcript,
  its exports and search, not just the label in the editor. Ask for a
  library-wide rename and it will tell you how many notes it changed.
- Changes an assistant makes to your context or dictionary now appear
  immediately in an open Settings window, and a speaker rename appears in the
  note you are reading, instead of waiting for a restart.

### Changed

- Names and dictionary words added by an assistant are recorded separately from
  the ones you typed, so you can tell them apart later. An assistant can no
  longer have its rename quietly replaced by automatic speaker matching.
- Adding dictionary words through an assistant can only add. It cannot remove
  words you have saved.
- If your assistant asks for something your installed version is too old for, it
  now says which feature needs the update and keeps everything else working,
  instead of reporting that OpenWhispr does not support assistants at all.

### Fixed

- A speaker renamed by an assistant no longer reverts the next time you rename
  someone else in that note. The name held in the editor, but exports, search
  and generated notes quietly went back to the old one.

## [1.32.0] - 2026-09-30

### Fixed

- If the local search engine stops running, OpenWhispr now starts it again by itself. Before, it
  stayed down until you quit and reopened the app, and nothing told you — your agent quietly went
  back to matching on keywords instead of meaning, and the results just got worse.
- If it cannot be brought back, a notice appears with a **Repair** button, so there is something to
  do about it besides restarting.
- Search also used to break after the engine moved: it was told where to find it once, at launch,
  and was never told again.

## [1.31.0] - 2026-09-29

### Fixed

- Naming one speaker no longer risks putting that name on the wrong people across your whole
  library. Previously, naming a speaker in one note swept every other note and applied the name to
  **every** voice that looked even loosely similar — so several different people in the same meeting
  could all end up labelled as one person, and the label was marked as confirmed.
- OpenWhispr is now stricter about when it is sure, and honest when it is not. A voice it is
  confident about is still named for you. A voice it cannot tell apart from another in the same
  meeting is offered as a **suggestion** instead, shown in italics with a tick to accept it, so you
  decide. The practical trade is that a few names you used to get automatically now need one click —
  and no longer need correcting when they were wrong.
- A speaker label you locked yourself is no longer touched by this process, and a name already shown
  against a speaker is not replaced by a suggestion.

### Changed

- OpenWhispr now records whether a speaker's name was guessed or set by you. Names from before this
  release cannot be told apart, so they are recorded as unknown rather than guessed at either way.

## [1.30.0] - 2026-09-28

### Fixed

- Meeting debriefs no longer present quotations nobody said as if they were word for word, or cite
  timestamps for moments that never happened. Wording that cannot be found in the transcript keeps
  its words but loses its quotation marks, so a paraphrase stops looking like a direct quote, and a
  citation matching no point in the recording is removed rather than sending you to the wrong
  moment. The debrief already told the model to do both; nothing had been checking.
- This applies to the debrief specifically — the notes you get when a local model writes them on a
  GPU. Notes written by the shorter chunked path, which is what a CPU machine gets, are not checked
  this way yet.

## [1.29.0] - 2026-09-28

### Added

- A new **Context** section in Settings, with two free-text boxes that tell OpenWhispr about your
  world. **General context** — your team, your projects, the words you use — is given to the models
  that write your meeting notes and note titles, detect the meeting type, and answer in the chat
  agent, so "Alex" comes back as Alex Morgan rather than an unfamiliar name. **Dictation context**
  holds your preferred spellings and is used when a dictation is cleaned up.
- Both boxes are stored on your machine and are available to meeting notes even with the control
  panel closed. What you write there is sent to whichever model you have configured — so with a
  cloud provider selected, it leaves your machine along with the rest of that request.
- On a small local model the context is skipped for a particular step rather than crowding out the
  transcript, so a long meeting never loses its notes to make room for it. The Settings page says
  so under the general box.
- The dictation box points at Custom Dictionary, which is the setting that changes what the
  transcriber actually hears. The dictation context corrects spelling in the cleaned-up text; it
  does not change transcription itself.

### Fixed

- The meeting debrief's "will this fit?" check never counted its own instructions, so it could
  accept a meeting it then could not process. It now counts them.
- Text spoken in a meeting, or stored in a note, can no longer imitate the Context block. Anything
  that looks like one is stripped out of transcripts and retrieved notes before the model sees it.

## [1.28.0] - 2026-09-25

### Added

- OpenWhispr now checks whether a local model can actually fit in memory before it loads it. If it
  cannot, you get a message telling you how much the model needs and how much is free, and
  suggesting you close some apps or pick a smaller model — instead of the machine grinding to a
  halt while it swaps. The check only runs on macOS, where OpenWhispr can read a reliable figure
  for how much memory is really reclaimable; on Windows and Linux nothing changes.

### Fixed

- Changing the GPU used for intelligence no longer reports success when the model failed to
  restart afterwards. Previously the setting appeared to apply while the local model was left
  stopped, and every later local request quietly failed.

## [1.27.0] - 2026-09-24

### Changed

- Meeting notes written by a local model are much better. Instead of asking the model for the
  whole write-up in one go, OpenWhispr now works through the transcript one question at a time —
  why the meeting was happening, what each person committed to, what was said carefully, which
  questions never got asked, what could go wrong next — and only then writes the notes, section by
  section. Scored against a reference debrief of a real 35-minute conversation, the new notes hit
  9 to 11 of 11 checks where the old single-pass notes hit 5 or 6. Notes now also cite timestamps
  you can scan back to, and include a candid read of the conversation rather than only a summary
  of it.

  It takes longer — roughly two minutes instead of thirty seconds for a 35-minute meeting — so
  the progress indicator now tells you whether it is still reading the transcript or already
  writing. Nothing is sent off your machine either way.

  The previous style of notes is still used where the new one cannot work, and you always get
  notes one way or the other: for very long meetings, for transcripts with no speaker turns or
  no timings, for recordings you are not part of, and on machines with no graphics acceleration,
  where nineteen passes would take too long. If you have set up a meeting type with its own
  template, your template still shapes the Topics section, now surrounded by the new ones.

### Added

- **Gemma 4 E4B (QAT)** in the local model list, and it is the one to pick for meeting notes. It
  is Google's quantisation-aware-trained build: slightly smaller than the existing Gemma 4 E4B,
  a little faster, and measurably better on notes.

### Fixed

- Local models no longer ignore a request for completely predictable output. Anything asking for
  zero randomness — the step that works out what kind of meeting you recorded, for instance — was
  silently being given a normal amount of randomness instead, so it could answer differently on
  identical input.
- Timestamps in meeting notes point at the right moment. Transcripts are not always stored in the
  order things were said, and a sentence spoken early could be presented as part of a passage
  minutes later, so a timestamp you clicked took you to the wrong place.
- Debug logs no longer record the name of the person who recorded a meeting. Turning on debug
  logging wrote it to disk, where logs are kept for 30 days.

## [1.26.0] - 2026-09-23

### Fixed

- Searching what you dictated works again. One-off dictations recorded before this release
  were missing from the search index, so asking an agent about them came back empty as though
  you had never said it. The index now repairs itself on launch whenever it notices anything
  missing, rather than relying on a one-time upgrade step that could be skipped.
- The indexing status no longer claims to be ready when it is not. It now reports how many
  items are actually indexed, so an agent can tell "nothing matched" from "search is not
  ready yet" instead of confidently telling you the former.
- Meeting time in your stats is no longer always zero. Length is now worked out from the
  transcript itself, so it covers meetings you already have rather than only new ones. Long
  pauses and recordings continued on another day no longer inflate it. A meeting with no usable
  timings is reported as unmeasured rather than counted as zero, and each period says how many
  of its notes could be measured, so a total is never mistaken for the whole picture.
- Exported transcripts list their participants. The **Participants** line in Markdown and
  plain-text exports was always blank, because it read a field the app never writes. People
  with no name recorded now show the name they are known by elsewhere, or the first part of
  their email address.
- An agent connected to an older copy of OpenWhispr is now told to update it. Previously it
  got a confusing "Invalid note id" or "not found" back, which reads as a broken feature
  rather than a version mismatch.

### Changed

- Notes are no longer re-indexed from scratch on every launch. Each launch used to append a
  second copy of every note to the search index, which skewed how results were ranked — badly
  enough to change their order. Existing libraries are repaired once, automatically, on the
  first launch after updating.

## [1.25.0] - 2026-09-22

### Added

- Your coding agent can now read your notes. Settings → Integrations has a new **Agent access
  (MCP)** card with a command to copy into Claude Code, Claude Desktop or Cursor. Once it is
  added, you can ask things like "what did Joaquin say about the pricing model?" or "summarise
  last week's meetings" and the agent answers from your own notes, on your own machine.
  Nothing is uploaded — the agent talks to OpenWhispr over a loopback connection while the
  app is running.
- Search by person. Ask about someone by name and OpenWhispr works out who they are across
  your contacts, your saved voices and the speaker labels on your transcripts, then finds
  what they said, where they are mentioned and which meetings they attended. If two people
  share a name, it says so and asks rather than guessing.
- Search what was actually said. Transcripts are now indexed sentence by sentence, so an
  agent can find the moment a topic came up, who said it, and where it sits in the recording
  — and quote the lines either side for context. One-off dictations are searchable too.
- The agent is read-only by default. Letting it create or change notes is a separate, clearly
  marked command, because a note that gets overwritten cannot be recovered.

### Changed

- The command-line tool now gets a `400 Bad Request` instead of a `500 Internal Server Error`
  when a search is sent with an empty query. If you have scripted against that endpoint and
  branch on the status code, this is the one thing to check.

## [1.24.0] - 2026-09-22

### Fixed

- Meeting titles now reflect the whole conversation instead of its first few minutes. The
  title was written from the opening 2,000 characters of the transcript — on a two-hour call
  with eleven people that is about 1.7% of it, and it is the part where everyone is saying
  hello and checking their microphones. That is how a two-hour session came out as "Meeting
  Logistics and Introductions Discussed". The title is now written from a summary of the
  whole meeting: who took part, plus excerpts from the beginning, the middle and the end.
- Titles can now name the people in the call — "1:1 with Milo" rather than "Discussion About
  Projects" — because the participant list is given to the model along with the transcript.
- The meeting type is now detected before the title is written rather than after, so a call
  identified as a 1:1 or a standup can be titled as one.
- Detecting the meeting type also no longer relies only on the opening minutes.

### Changed

- Retrying just the title of a meeting no longer re-runs meeting-type detection, so a title
  retry can no longer change the type you picked.

## [1.23.0] - 2026-09-22

### Fixed

- Meeting notes generated automatically after a call now use the speaker names you have
  assigned, instead of labelling people
  "Speaker 2 (Jay Carenderia)". The note-writing step used the transcript as it looked when the
  pipeline started, so names that finished being attributed a moment later were invisible to it.
  The model then saw a numbered label, heard the person's name in the conversation, and printed
  both. Titles and meeting-type detection were reading that same stale copy and now re-read the
  transcript too.
- A speaker with no stored name reaches the notes as "Speaker 3" rather than the internal id
  "speaker_2", and your own microphone track is labelled "You". Where someone is named only in
  what was said, the notes now write it as "Speaker 3 (introduced themselves as Jay)", so it is
  clear the name came from the conversation rather than from voice identification.
- Placeholder speaker labels are no longer mistaken for real names when notes are written.

## [1.22.3] - 2026-09-16

### Fixed

- Recordings made in the evening no longer appear under tomorrow's date. Timestamps are stored in
  UTC, but the date headers on the history list read them as local time, so anything recorded after
  about 8 PM was filed a day ahead and "Today" and "Yesterday" stopped appearing altogether. The
  row's own clock was right the whole time, which made the two disagree on screen.
- Disconnecting one Google Calendar account no longer disconnects all of them. The account you
  picked was never passed through to the code doing the disconnecting, so it fell back to clearing
  every account and all of their cached events.
- The assistant can answer questions about your calendar again. It was reading three fields that do
  not exist on a stored event, so meeting times came back empty. It now reads the real start and end
  times, and includes the join link where there is one.
- All-day calendar events no longer risk being grouped under the previous day, and an event with an
  unreadable start time is skipped instead of rendering a blank date header.

Ported from upstream OpenWhispr (`269e1b33`, `858e8240`, `2ef397bc`), with one deliberate
divergence: a malformed date-only value such as `2026-13-45` is now rejected rather than silently
rolling over into the following year.

## [1.22.2] - 2026-09-15

### Fixed

- Upgraded the on-device speaker detection engine (FluidAudio) to a version with fixed voice
  grouping, and re-tuned it against 15 real meetings. One- and two-person calls still come out
  exactly right; on larger calls the total speaker-count error drops from 19 to 18 and no call gets
  worse.
- Building the app now rebuilds the speaker detection engine when its pinned version changes, instead
  of silently keeping an older copy.

## [1.22.1] - 2026-09-15

### Fixed

- After a meeting, speakers who appeared for only a few seconds are merged into the real speaker
  they sit next to, instead of showing up as extra people in the speaker panel. This applies when
  the number of speakers is left automatic; a count you set is kept as is.
- Calls with three or more people are separated into more of the real speakers after the meeting.
  One- and two-person calls are unchanged. Very large calls can still show fewer speakers than
  were there.
- The play button in the speaker panel now starts where that person talks for a while, instead of
  on a single short line followed by silence or someone else.

## [1.22.0] - 2026-09-14

### Changed

- During a meeting the transcript now shows You and Them instead of guessing individual speakers,
  which often invented a dozen or more people. Speakers are worked out when the meeting ends, as
  before. Speakers can no longer be named while the meeting is still running; name them once it
  has finished.
- The app no longer runs voice matching on the other side of the call while you record, which
  saves a steady amount of processing for the whole meeting.

## [1.21.2] - 2026-09-14

### Fixed

- Running a note action (such as Enhance) on a meeting note with a local model no longer sends
  the transcript to the model twice. Long meetings that were refused as "too long for the local
  model" now split into passes and complete, as they already did for the automatic notes.

## [1.21.1] - 2026-09-11

### Removed

- Removed the unused main-process code path for renaming and merging speakers. The speaker
  panel has done this work itself since 1.21.0, and the old path had drifted out of step with
  it: it wrote notes without refreshing semantic search or the markdown mirror, so a speaker
  renamed through it could quietly drop out of search results. Nothing reached it, so there is
  no change to how renaming or merging behaves.

## [1.21.0] - 2026-09-09

### Added

- **You can now hear a speaker before deciding who they are.** Each speaker in the panel has a play button that plays a few seconds of them talking, so naming and merging no longer means guessing from the text alone. It picks a passage where they actually hold the floor rather than their first line, because first lines are often a single word -- one meeting here opens a speaker with "Monday." and another with "Or something like that."

### Fixed

- **Renaming a speaker from the panel now works on speakers you have already named.** It quietly did nothing in exactly the case you would want it: once a name is confirmed those lines are protected from being relabelled automatically, and the panel was being turned away by that same protection. It reported how many lines it had skipped and changed none of them. Renaming or merging from the panel is now treated as your decision and applied, while automatic relabelling still leaves your names alone. The name is also remembered for future meetings, which only the transcript view did before.
- **Merging speakers after renaming one no longer undoes the merge.** The two actions were saved by different halves of the app, so a merge could be written and then overwritten by the next rename. Both now go the same way.

## [1.20.1] - 2026-09-09

### Fixed

- **The speaker panel was opening off-screen.** Clicking "N speakers detected" did toggle the panel open, but it was laid out directly underneath a transcript pane that already filled the whole height, so it sat below the visible area and what little showed was covered by the chat box. It looked like the button did nothing. The panel is now pinned in place just under the button and stays put while the transcript scrolls behind it, and the speaker list scrolls on its own when a meeting has more speakers than fit.

## [1.20.0] - 2026-09-09

### Added

- **Meetings now remember when their recording actually began.** A transcript stores each line as a number of seconds, but nothing recorded what second zero was, so a line could not be turned back into a wall-clock time or into a position in the saved audio. Meetings now record that starting point as they finish. Nothing about your transcripts is changed by this -- it only keeps something that was previously thrown away.

### Fixed

- **Meetings that an earlier repair had re-based get their real times back.** That repair shifted every timestamp to start from the first thing said and did not keep what it had subtracted, so the wall-clock times were lost. Where the backup that repair took is still present, the starting point is recovered from it and recorded. Meetings it cannot verify against that backup are left alone rather than given a guessed time.
- **Re-transcribing a meeting no longer leaves it claiming the wrong starting point.** Re-transcribing replaces the whole transcript, and its new times are measured from the audio file rather than from the recording, so the stored starting point no longer applied. It is now marked as no longer known, instead of being left to be read as though it were still true.

## [1.19.0] - 2026-09-09

### Added

- **You can now merge several speakers at once.** Merging was limited to two at a time, so folding a call that came back with more speakers than were present meant repeating it once per speaker. Tick as many as you like and merge in one step, with a Select all option. The panel now says which name it is keeping -- previously the order you ticked them decided that, and nothing told you.

### Fixed

- **Merging or renaming a speaker no longer overwrites a name you had locked.** Both quietly replaced every matching line regardless, so a person you had deliberately identified could be absorbed into another speaker and lost. Locked lines are now left alone and the app tells you how many it skipped.
- **"% talk time" was not talk time.** It counted lines, not seconds, because the field it divided by is never actually saved with a meeting -- so someone who said "yeah" twenty times outranked someone who spoke for ten minutes. Replayed against the old code, a speaker with three forty-second turns scored 13% against 87% for twenty single words. It is now measured from the time between what each person said, capped at thirty seconds per line so that a long silence after someone stops talking is not counted as them still talking. Expect these percentages to look different. They are a better measure than counting lines, but where two people genuinely talk a similar amount the order between them can still shift by a point or two.

## [1.18.6] - 2026-09-09

### Fixed

- **A meeting whose audio failed to compress no longer loses that audio.** The step that converts a finished recording to its compressed form deleted the raw recording even when the conversion had failed -- so if ffmpeg was missing or the disk was full, the meeting's audio was gone, the only trace was a message you would never see, and every later attempt to reprocess that meeting reported that it had started when nothing could. The raw recording is now kept and filed with the meeting's other audio, and the failure is recorded properly. Files kept this way are now also seen by the routine that ages old audio out, so they cannot accumulate.

### Added

- **Detection for meetings that were welded together.** Recording repeatedly into the same note could append several separate meetings into one, and one note here holds thirteen sessions spanning five days. The app can now tell which notes that happened to. Splitting them is a separate step and is not automatic -- it creates and deletes notes, so it asks first.

## [1.18.5] - 2026-09-09

### Fixed

- **Meetings recorded before the previous fix are repaired automatically, once, on the next launch.** Anything you said that was left with nobody's name against it is now attributed to you. How much that amounts to depends entirely on your own history -- the repair counts it on your machine and tells you how many notes it touched. This matters because the notes are written from the transcript, and a line with no owner is read as somebody else's -- which is why a meeting summary could credit one person with what another actually said.
- The repair takes a **verified backup of the database first** -- it writes the copy, reopens it, and checks it matches before changing anything. The full path of that copy is written to the app's log and kept in the repair summary, so it can actually be found again; the three most recent backups are kept and older ones are removed. It runs one meeting at a time through the existing background queue, so quitting part-way is safe and it resumes on the next launch rather than starting over. Running it twice changes nothing.
- **Your notes list is not reordered by the repair.** Repaired meetings keep their original "last edited" time, so old meetings do not jump above what you worked on yesterday.
- Timestamps are only corrected on meetings where every line can be corrected together. Meetings holding a mixture of two time formats are left alone and reported rather than half-converted, which would have produced negative timestamps and broken subtitle export outright.

## [1.18.4] - 2026-09-09

### Fixed

- **Your own speech was being dropped from the record of who said what.** When a meeting ends, the app checks each thing you said against what the other side said at roughly the same moment, so your microphone picking up your laptop speakers does not get written down twice. That check was comparing against a window a thousand times too wide -- it looked at the entire meeting instead of the six seconds either side -- so ordinary sentences of yours matched something said an hour earlier and were treated as an echo. On a recent call this silently disowned 108 of 589 things the user said, including whole sentences like "It was Andy, wasn't it?". Those lines stayed in the transcript with nobody's name on them, and the notes are written from that transcript, which is why they could credit one person with what another actually said.
- **Lines that are set aside as echo are now marked rather than deleted**, so they still get attributed and still carry a comparable timestamp. Deleting them was what allowed them to reappear later with no owner and a timestamp in a different unit from every line around them.
- **Speech recorded while speaker identification was switched off, when it found nothing, or when it failed outright is now attributed to you as well.** Three separate paths skipped that step entirely, which is why some meetings came back with every one of your lines unowned. A name you have set yourself is kept.
- **Lines set aside as echo are currently only marked, not hidden.** Nothing acts on the mark yet, so a genuine echo of the other side is still shown and still counted as yours. Measured against real calls that is between none and four lines per meeting, against 41 to 108 of your own sentences recovered, so it is recorded here as a deliberate trade rather than left to be discovered.

## [1.18.3] - 2026-09-08

### Fixed

- **Working out who spoke could finish successfully and then be thrown away.** The result was computed by the app itself but saved only by the meeting note's on-screen editor, so it was lost whenever that editor was not in exactly the right state to receive it — if the window had closed, if you had switched to another note, or if the app had already cleared the recording it belonged to. Three of the last fourteen meetings lost their speakers this way, silently, with the transcript kept and every line left unattributed. Notes written from those meetings attribute what people said by guesswork, which is why they read as though one person did something another person did. The app now saves the result itself, the moment it has it, so none of those conditions can lose it.
- **A meeting that ended while you were looking at another part of the app could lose its transcript entirely.** Both places that saved a meeting transcript lived inside the notes screen, so if the recording stopped while you were in Chat or Settings, neither ran. The transcript is now saved regardless of what is on screen — including when speaker identification is turned off, and when it fails.
- **Speaker voice profiles were not being saved for meetings**, so attaching an email address to a speaker no longer applied that name to the rest of their meetings, and a one-to-one call was no longer labelled automatically from the calendar invitation. Found by review of this release's own changes, before it shipped.

## [1.18.2] - 2026-09-08

### Fixed

- **One meeting's speakers could be written into a different note.** Working out who spoke takes several seconds after a recording stops, and the result was delivered to whichever note happened to be open when it arrived — not the note it was computed for. Clicking away to another note inside that window merged the finished meeting's entire transcript into the note you had just opened, which is how one note ended up holding two meetings. The result now carries the note it belongs to and is refused by any other.
- **Speaker identification left no trace in the log unless debug logging was on**, so a meeting that lost its speakers looked exactly like a meeting that never tried. Starting and finishing speaker identification, reconciling the names assigned during the call, and whether the result reached the note are now recorded on every install.

## [1.18.1] - 2026-09-06

### Added

- **Any meeting can now be re-run from the step that actually failed.** The `⋯` menu on a meeting in the notes list offers to retry just the part that did not work — usually the notes themselves, using the transcript the app already has. Until now the only repair was "Reprocess all meetings", which re-transcribed every meeting from scratch and overwrote the notes that had worked.

### Changed

- **Work waiting to be processed now survives quitting the app.** Meetings queued for processing were held only in memory, so quitting lost them with nothing recorded and nothing to retry — which is why meetings could end up with a transcript and no notes and never recover. The queue is now written down and picked up again at the next launch, one meeting at a time. A meeting that fails repeatedly stops being retried rather than being attempted forever.
- **The app no longer runs two speaker-identification passes at once.** Re-processing a saved recording while a meeting was ending could start two of them together, which is what made the machine unresponsive. They now take turns.

### Fixed

- **Live speaker labels invented people.** A two-person call could come back as five or six speakers, and the worst recorded case put 22 different labels on a 94-minute call between two people. Two separate faults were behind it. The voice-activity detector, which decides where one person's turn starts and ends, is a model that has to be given its own memory of the previous fraction of a second — and it never was, because of a name mismatch that silently did nothing. It was running blind, and the two sensitivity settings around it had been quietly tuned to compensate for a signal that could never reach its own normal range. Separately, the app decided who was speaking from the first 1.6 seconds of a turn and then refused to reconsider — even though it goes on to compute a far better read of the voice from the whole turn, which it was throwing away. It now uses that better read, and when it changes its mind, the label already shown is corrected rather than left behind.
- Measured over 13.7 hours of real calls containing 46 people: distinct speakers reported fell by roughly a third, and on the five calls compared directly against the previous version the labels shown fell from 115 to 79. Speech the app finds at all went **up** slightly rather than down, and the stretches it discards as too short to identify fell by a sixth. Meetings also finish processing far faster, because the app no longer compares each voice against hundreds of invented speakers.
- **Some of that reduction is the app now merging too eagerly rather than only correcting mistakes.** On one of the five calls checked, three people who used to come back with several turns each now come back with fewer — so a quiet participant can end up folded into someone else. This is a real trade against the previous behaviour and is called out here rather than left for someone to discover; the earlier claim that nothing was given up to get the count down was not supported by the evidence. Finding where those speakers go is the next piece of work.
- **When one person had been split across several labels, the app could not put them back together.** Deciding which existing speaker a turn belongs to needs a clear winner, and several copies of the same voice are all equally good matches, so no correction was ever made in the one situation corrections exist for. The app now recognises that outcome for what it is — duplicates of one person — and merges them, which is the same judgement it already makes every thirty seconds.
- **Two people could be merged into one, and one of them would take the other's name.** A speaker recognised from a saved voice profile part-way through a turn could absorb an established speaker, and the app then treated the result as the same unconfirmed guess it started as. Found by review of this release's own changes before it shipped.
- **A failure while processing the last few seconds of a meeting no longer discards the whole meeting's speakers**, and can no longer disrupt the start of the next one.
- **Every meeting used to lose the speaker correction for its final stretch of speech.** The last piece of a call is processed during shutdown, after the point where corrections were collected, so it was recorded and then discarded. It now lands before the note is saved.
- **The voice-activity detector now says so when it has to run without its memory**, instead of carrying on silently — the same silence that hid the original fault for as long as it did.

## [1.17.1] - 2026-09-04

### Fixed

- **The local model was being given a smaller context than the machine can actually hold.** On macOS the app measures free memory in a way that reads about half what the system itself reports, so on a busy machine it was setting aside far less for the conversation than it could afford. Rather than change that measurement — reading it too generously is what made the machine unresponsive in August — the app now scales what it reserves against the size of the model it is already loading, still capped so it can never take more than its share of the machine. On the machine this was reported from, the context doubles from 16,384 to 32,768.
- The startup log now records the memory the measurement deliberately left out, so a future decision about that measurement can be made from real data rather than a guess.

## [1.17.0] - 2026-09-03

### Fixed

- **Generating notes with a local model failed every time on some machines.** Every meeting stopped with "Prompt is too long for this model", and the queue behind it failed the same way. The app was working out how much memory a model's context needs by assuming every layer of the model grows with the length of the conversation. Newer models — Gemma among them — keep most of their layers at a fixed size no matter how long the conversation gets, so the app was overstating the cost by more than six times and then giving the model a context far too small to hold a single meeting. It now reads the model's own description of how it works. On the machine this was reported from, the model went from a 2,048-token context to 16,384 — from refusing a two-minute meeting to comfortably handling an hour.
- **The app no longer refuses a model the little memory it needs while handing it gigabytes.** When a model was larger than the memory reported free, the amount set aside for the conversation collapsed to a fixed minimum too small to be useful — while the app went ahead and loaded the multi-gigabyte model anyway. What it sets aside now scales with the model it has already committed to loading, and is still capped so a large model on a small machine cannot take more than its share.
- **The app now asks the model server how much context it actually got** rather than trusting its own estimate. Notes were being refused against a guess, so an estimate that read high rejected meetings the model would have handled.
- **Long meetings no longer lose their ending.** The notes step only ever looked at the first 8,000 characters of a transcript — roughly the first 25 minutes — and silently discarded the rest. Local models now work through the whole transcript in passes, as the manual "regenerate notes" action already did, and cloud models get the complete transcript instead of the first quarter of it.
- **A damaged or hand-edited model file can no longer talk the app into over-allocating memory.** Model files are downloaded, and several kinds of corruption inside one made its memory cost look far smaller than it is — in the worst case free — which would have had the app reserve far more than the machine could give and hang it, the same way a bad estimate did in August. A model whose description of itself does not add up is now treated as unreadable rather than trusted.
- **"Prompt is too long" now says what to do about it** — which model, how much context it was given, and that freeing memory or choosing a smaller model is the fix — instead of two bare numbers.

## [1.16.1] - 2026-08-12

### Fixed

- **Generating notes with a local model could still make the machine unresponsive.** 1.15.0 stopped the model reserving more memory than the machine _has_, but it worked that out from the machine's total memory — not from what was actually free. On a 24 GB machine with 17 GB already in use by other apps, it still set aside 3.5 GB for the model on top of the 5.4 GB the model itself needs, which is more than was left. The app now measures memory that is genuinely available and sizes the model to fit it.
- **A long note that cannot be processed now says so immediately** instead of working through it for hours and failing at the end. When the available memory is too small for a transcript of that length, the app can tell in a moment, and it now says which of the two problems it is — not enough memory, or a note that is too long — rather than a generic message.
- **Note generation stops itself if it starts dragging.** If passes begin taking far longer than the ones before them — the sign that the machine is struggling — the run stops rather than continuing and making things worse. There is also an overall time limit.
- **A stuck pass is no longer retried three times.** A request that has already run out of time, or a model that was killed while loading, is retried once rather than three more times, which previously meant tens of minutes of the same problem. The window before a stuck pass gives up is back to 5 minutes, from the 15 introduced in 1.16.0.
- **Saved meeting audio is no longer deleted while the meeting is still unprocessed.** Recordings were cleared after 30 days regardless of whether notes had ever been generated from them — so a meeting you put off would quietly become unprocessable. A meeting with no notes yet now keeps its audio until it has been processed. Recording itself was never affected; the audio was always saved.
- Every one of these now shows a message in your language rather than raw English.

## [1.16.0] - 2026-08-12

### Added

- **Long calls are now processed in passes instead of being refused.** A meeting too long to fit a local model's context used to stop with "this call is too long". The app now works through it: it reads the transcript in sections, pulling out decisions, action items with their owners and deadlines, figures, open questions and direct quotes close to word-for-word, then writes your notes once from everything it gathered. Nothing is cut off the end of the call. A long call takes several minutes and shows "pass 3 of 12" while it works, and you can cancel it — cancelling now genuinely stops it rather than just hiding it. This applies to local models only; cloud models were never limited this way and are unchanged.
- **If a section genuinely cannot be processed, the notes say so.** It is marked in place and you get a warning when the run finishes, rather than the app quietly handing back notes with a hole in them.

### Fixed

- **Dictation no longer fails while something else is using the local model.** Dictation, the dictation agent and the chat agent used to fail outright with "Already processing a request" whenever the local model was busy — and with note generation now taking several minutes, that would have made dictation unusable for the duration. Work is queued instead, and anything you are waiting on goes first: dictation waits for the pass in flight rather than for the whole job.
- **The chat agent and note generation can no longer stop each other's model.** Opening the chat agent with a different local model while notes were being generated could restart the model server underneath the running job, and the two would then take turns interrupting each other.
- **A failure while the model server is starting is retried instead of being treated as bad audio.** If the server is killed for memory while starting, that section of the call is retried rather than being permanently marked as unreadable.

### Fixed

- **Generating notes with a local model could make the whole machine unresponsive.** The local model server was never told how much context to allocate, so it reserved as much as the model was trained for — on the bundled Gemma that is 131,072 tokens, about 13 GB of memory set aside before any work starts, next to the 5 GB the model itself needs. On a 24 GB machine that is enough to push everything else into swap and stall the desktop. The app now works out a context the machine can actually hold from the model's own properties and the memory available, which on that same machine means about 3 GB instead of 13.
- **A note too long for the local model now says so.** Previously an over-long transcript was accepted and processed for as long as it took, with no indication that anything was wrong — it simply looked like the app had hung. It now stops immediately and tells you the call is too long for the local model, suggesting a cloud model instead. Handling long calls properly, by working through them in passes rather than cutting them short, is coming next.

### Changed

- **Logs are kept for 30 days** instead of the last ten files, so a problem reported days after it happened can still be investigated. A file-count limit remains as a backstop.
- **Expensive operations are now recorded in the log by default** — the model server starting (with the context and memory it reserved), and each inference with its size and how long it took. A request that takes over a minute is flagged. Previously none of this reached the log unless debug logging was on, which is why the failure above left no trace.

## [1.14.0] - 2026-08-11

### Fixed

- **Meeting detection stopped working after a meeting, and stayed off until you restarted the app.** Ending a meeting recording left the app believing a meeting was still in progress, and while it believes that it ignores every detection — so you were never prompted about the next call. The only thing that cleared it was the "Back to notes" button, which is not shown at all in a wide window. Ending the recording now ends the meeting, and a 15-minute check clears the flag if anything else goes wrong.
- **The microphone listener and the call detector are now restarted when they die.** Either one dying used to disable detection permanently, with nothing to indicate it had happened. Both are restarted with a growing delay, and the call detector's view of your camera and microphone is reset when it restarts — stale state would otherwise have swallowed the start of your next call as well.
- **On macOS, losing the listener silently turned detection off rather than degrading it.** The fallback checked a hardware value that does not exist on any current Mac, so it could only ever answer "no microphone in use". It no longer pretends to work: detection reports itself as unavailable and keeps trying to bring the listener back.
- Waking from sleep now re-checks the detection stack instead of assuming it survived, and re-checks browser permission you may have granted since the app started.
- A meeting prompt you never answered, and a "we already asked about this" flag that had no way to expire, could each block later detections for as long as the app ran. Both now expire.

### Added

- **Settings → Notifications shows whether meeting detection is actually working** — Healthy, Degraded, Unavailable or Off — with the reason and a button to open the log folder. If detection cannot run at all, the app now says so once on the main screen instead of failing quietly.

### Internal

- Warnings and errors are now written to the log file on every install, not only when debug logging is switched on. This is why the above could go unnoticed for so long: nothing was ever recorded. Log files are rotated and capped, and a message that repeats is counted rather than written thousands of times.

## [1.13.2] - 2026-08-05

### Internal

- The dependency lockfile could be corrupted silently by an out-of-date npm. Versions below 11.11.0 quietly drop the fields that tell npm which Linux build of a native dependency to install; the damaged lockfile still installs without complaint, so nothing caught it. The project now refuses to install on an npm that does this, and a CI check rebuilds the lockfile on every pull request and fails if it does not match. No effect on the app itself.

## [1.13.1] - 2026-08-05

### Fixed

- **A meeting could finish with no notes and no explanation.** If the app was quit while a meeting was still being re-transcribed — which takes minutes with the large model — the post-call pipeline stopped dead partway through. The meeting type and the notes were never generated, and the note was left showing "Generating title" as though it were still working. The pipeline now finishes the remaining steps and reports its real outcome.
- **"Reprocess all meetings" no longer burns an AI request per meeting to produce nothing.** Meetings you had already titled yourself were still sent for a new title, which was then correctly discarded — so a library of 300 meetings cost 300 requests on your own API key for no result. Titles you own are now recognised before the request is made, and the title step reports "skipped" instead of claiming it completed.
- Notes you titled yourself are still never renamed by reprocessing, including when the title cannot be read at that moment.

## [1.13.0] - 2026-08-04

1.12.1 was built but never released; its fixes are included here.

### Fixed

- **Meeting transcripts were being destroyed after every call.** The automatic post-call step that re-transcribes a meeting with the larger, more accurate model replaced the speaker-by-speaker transcript with one unbroken block of text. Speaker names vanished, the transcript could no longer be browsed or filtered by speaker, and — because the note generator relies on those speakers — the generated notes lost their structure. This is why notes came out rough. Re-transcription now rebuilds the transcript with its speakers and names intact, and when it cannot do that safely it keeps the transcript you already have and says so on the note rather than overwriting it. Recordings with both your microphone and the meeting audio are kept as-is for now: replacing them from one side alone would discard everything you said.
- **A meeting whose speaker detection failed got no notes at all** — no title, no meeting type, no summary. It is now processed like any other meeting, just without speaker labels.
- **Live diarization invented speakers.** A 3-person call could report 10 or more, with labels like "Speaker 27". Once one person had two voice clusters, both matched their own voice closely, which the matcher read as an ambiguous tie and resolved by creating yet another speaker — so every duplicate made the next match worse. Two voice clusters that are near-identical to each other are now recognised as the same person and combined, and a voice that clearly matches someone already in the call joins them instead of starting a new speaker. People you have named, or who match a saved voice profile, are never merged into someone else. Post-call diarization was not affected.
- Re-running a meeting after downloading the large model never actually happened: notes queued for that retry were cleared before the retry could run.
- **Meeting notes generated no title and no meeting type.** The post-call pipeline could not use local models at all, so anyone running a local model got "Failed: Generating title" and no automatic meeting type. Notes generated with the "Generate Notes" button were unaffected, because that path supports local models — which is why the failure looked inconsistent.
- Pipeline failures showed only which step failed, never why. The reason is now shown, with the full message on hover.

### Internal

- Packaging now rebuilds native modules for Electron and verifies the result before building. A build whose `better-sqlite3` binding targets the wrong runtime is aborted with the fix, rather than producing an app that crashes on launch.

## [1.12.0] - 2026-08-04

### Changed

- **Deleting a note or conversation now removes it outright.** Deletes used to be soft — the row stayed behind, hidden, for the cloud sync loop to clean up. With the cloud gone nothing drained them, so deleted notes accumulated forever and their text stayed in the search index. Deleting now cascades to speaker mappings, speaker embeddings, attached agent conversations and their messages, and removes the search-index entry.
- On first launch after upgrading, a one-time purge drains notes and conversations that were soft-deleted before this release. These rows were already hidden from the app; the purge removes them from the database.

### Removed

- The `cloud_id` and `sync_status` columns from all 6 tables that carried them, plus 43 unreachable sync methods left behind by the cloud removal.
- 11 modules with no remaining importer.

### Fixed

- Cancelled and oversized URL audio downloads no longer leave their partial temp file on disk. The cleanup unlinked the file before the write stream had finished opening it, so the file was recreated immediately afterwards with nothing left to remove it.
- Deleting a folder no longer leaves agent conversations pointing at notes that no longer exist.
- The clear button on the meeting hotkey setting showed a raw translation key instead of its label.

### Internal

- The database tests now fail loudly when the `better-sqlite3` native binding is unusable, instead of silently skipping. They had been skipping in CI since the workflow's `npm ci --ignore-scripts` never built the binding, so they had never actually run there.

## [1.11.0] - 2026-07-31

### Added

- **Reprocess old meeting recordings:** run the post-call pipeline (re-transcribe, title, classify, notes) against meeting notes recorded before the pipeline existed, individually or in bulk.
- **Agent web search on a Brave BYOK key:** the chat agent can search the web when a Brave Search API key is present. Configured in Settings > AI Models > Chat Intelligence; gated on key presence, not on any account. Key is encrypted at rest via `safeStorage` like every other BYOK secret.

### Removed

- **OpenWhispr-cloud, end to end.** The fork no longer has any hosted backend. Removed: hosted reasoning and hosted transcription providers; the cloud sync service layer and its 45 IPC channels; accounts, sign-in, email verification and the `openwhispr://` deep-link stack; workspaces, teams and invitations; billing, plan limits, usage metering and referrals; note sharing.
- 390 now-dead i18n keys across all 10 locales, plus orphaned modules left behind by the above.

### Changed

- The meeting streaming-provider catalog now comes from the bundled model registry instead of a hosted config endpoint.
- Onboarding runs start to finish with no sign-in prompt.

### Note

BYOK and self-hosted paths are unaffected. Streaming transcription for Corti, Tinfoil and OpenAI-realtime is BYOK, not hosted, and still works; Google Calendar uses a loopback OAuth server and is untouched.

## [1.10.2] - 2026-07-29

### Fixed

- Removed the artificial speaker-count cap — live and post-call diarization now detect speakers freely instead of force-merging them into a fixed number.

## [1.10.1] - 2026-07-29

### Fixed

- Post-call pipeline now generates titles and notes again. The `noteFormatting` scope's fallback chain was not being resolved, so the title and notes steps ran without a model.
- System-audio diarization no longer over-counts speakers: the local user is on the mic track, so the remote speaker count is derived separately.

## [1.10.0] - 2026-07-29

### Added

- **Post-call pipeline:** after a meeting ends, four steps run in order — re-transcribe (large Whisper model), generate a title, classify the meeting type, and generate notes. Includes a global progress indicator with live elapsed time and an opt-out setting.
- **Meeting types:** 7 built-in types, each with its own notes template, plus an editor for custom types and a picker on meeting notes.
- **Automatic meeting-type detection** from transcript content via LLM classification (temperature 0, first 2000 chars) with a keyword-heuristic fallback. Skipped when the type is already set by calendar auto-map or by the user; classification failures are non-fatal.
- **Calendar auto-map:** calendar events are matched to meeting types via keyword rules.
- **Speaker panel** with rename, merge, and per-speaker transcript filtering, replacing the old diarization pill.
- **Automatic Parakeet model download** on first launch, with a progress banner, cancel, an onboarding gate, and a queue that drains pending transcriptions once the model is ready.

### Changed

- **Meeting note templates overhauled** to a debrief format: TL;DR, Meeting Overview (attendees + tone), Topics by importance, Decisions & Open Items, Action Items, and Key Takeaways with sentiment and subtext.
- Color scheme updated to the Silver / Pacific Cyan / Blue Slate / Dark Khaki / Iron Grey palette.

### Fixed

- Re-transcription is skipped gracefully when the large Whisper model has not been downloaded yet, instead of failing the pipeline.

## [1.9.0] - 2026-07-20

### Added

- **Meeting audio saving:** After a call ends, mic and system audio are encoded to separate Opus files (~32 kbps mono) in `userData/audio/`. Gated on Settings > Privacy > "Save audio recordings" (`dataRetentionEnabled`). Paths stored in `notes.mic_audio_path` / `notes.system_audio_path`.
- **High-quality re-transcription:** "Re-transcribe (high quality)" button on meeting notes runs a post-call whisper.cpp large-v3 pass (Metal-accelerated) + diarization re-run, replacing the live transcript. Requires ~3 GB large-v3 model download.
- System audio RMS level diagnostic logging (`meeting-gain` debug tag).

### Fixed

- Auto-start recording no longer silently fails when macOS Automation permission is pending or denied. The URL check now distinguishes "timeout/error" from "no meeting found" — device-in-use signal is trusted when the check can't run.

### Removed

- Dead MCP integration settings card (cloud feature, non-functional in fork).

## [1.8.0] - 2026-07-15

Fork release (futuregerald/openwhispr) — a fully local, private meeting transcriber. Real N-speaker diarization, on-device by default, with nothing sent off-device unless you opt in.

### Added

- **FluidAudio (Apple Neural Engine) speaker-diarization backend** — auto-selected on macOS, with the cross-platform sherpa-onnx engine as fallback; bundled into packaged builds (no manual setup).

### Changed

- **Default local transcription engine is now NVIDIA Parakeet TDT 0.6B** (faster, smaller, higher English/European accuracy); Whisper remains available in Settings.
- **Local-only onboarding** — removed the signup/account step and the "how are you using the app" survey; first run goes straight to on-device setup.
- **Speech-to-Text, note recording, and audio upload offer only Local and Self-hosted** — removed OpenWhispr-cloud and the hosted BYOK providers (OpenAI/Groq/xAI/Mistral/Corti/Tinfoil).

### Removed

- **Account, Plans & Billing, and Workspace** settings sections, and the **Pro upsell** banners.
- **Telemetry / phone-home by default** — the Better Auth session ping to auth.openwhispr.com, the automatic startup update check, and a Google Fonts fetch are disabled. (OpenWhispr has no analytics SDK.)

### Build

- Unsigned macOS builds (no upstream Apple Developer ID); recipients clear the Gatekeeper quarantine flag once. See `docs/FORK-SETUP.md`.

## [1.7.5] - 2026-07-10

A model-breadth and reliability release on top of 1.7.4: the latest cloud reasoning models (OpenAI GPT-5.6 and Anthropic Claude Fable 5 / Sonnet 5), Corti as a private clinical reasoning provider with in-region routing that keeps transcribed medical text off third-party LLMs, Tinfoil confidential transcription extended to uploaded audio and every batch path, OpenRouter as a first-class LLM provider with a searchable model picker, enterprise Agent Mode chat with region-aware Bedrock and a live model catalog, multiple hotkeys per action, and a broad stack of meeting-notes, notes, transcription, and platform fixes.

### Reasoning & models

- **New cloud reasoning models.** OpenAI's GPT-5.6 family — Sol (flagship, 1M context), Terra (balanced), and Luna (fastest and lowest-cost) — and Anthropic's Claude Fable 5 (Mythos-class flagship, 1M context) and Claude Sonnet 5 are now selectable in their model pickers. Claude Fable 5 is also offered as an AWS Bedrock enterprise inference profile, and the Claude Opus 4.8 description was re-toned now that Fable 5 is the most capable Claude model. (#1130)
- **Corti — clinical-grade AI reasoning (BYOK).** Corti, added for medical transcription in 1.7.3, is now also a bring-your-own-key reasoning provider built on the Corti Models gateway. When a healthcare user accepts Corti during onboarding, dictation cleanup and every LLM scope route to Corti so transcribed clinical text never reaches a general-purpose model, and Corti's availability now counts toward having a reasoning provider (cleanup was previously skipped silently for Corti-only setups). The gateway is EU-only and speaks Chat Completions, noted at the top of the Corti reasoning tab. (#1111, #1127)
- **Clinical reasoning stays in-region.** The Corti Models gateway is EU-only and needs its own key, so a US clinical user used to get Corti transcription while every LLM scope stayed on the default provider (OpenAI) — sending transcribed clinical text to a third party. Onboarding now routes reasoning to Corti only in the EU region with a key, and to the HIPAA-compliant OpenWhispr Cloud everywhere else, never a third-party LLM. The region selector drives which fields appear, and the reasoning model selector flags the EU-only requirement in all ten locales. (#1128)
- **OpenRouter — first-class LLM provider.** OpenRouter is now its own cloud provider tab with its own encrypted API key, instead of requiring the generic Custom OpenAI-compatible field (which leaked the shared custom key on a tab switch). Its 300–400 models render in a new searchable, grouped model picker — filter, grouping by provider with per-vendor icons, virtualized rows, and a pinned "Selected" group — which also kicks in for any OpenAI-compatible provider above 12 models. Outbound partner links (BYOK key pages, HuggingFace model pages) now carry OpenWhispr UTM attribution. (#1002)
- **Enterprise: region-aware Bedrock, a live model catalog, and Agent Mode chat.** AWS Bedrock inference profiles are geo-scoped, but suggested model cards always used `us.`-prefixed IDs, so non-US regions rejected them with "the provided model identifier is invalid"; model IDs are now region-aware and rewritten when you change region. A new "Browse all models" button loads the live Bedrock catalog resolved against your own credentials and region, so a picked model is always invocable. Agent Mode chat — the tool-using agent overlay — now works with AWS Bedrock through an IPC-proxied model, and the stop button and window unmount actually cancel enterprise streams now instead of billing to completion. Suggested Bedrock models were refreshed to Claude Sonnet 5 and Claude Opus 4.8 and gained on-demand GPT-OSS 120B, DeepSeek V3.2, and Qwen3 Next 80B; enterprise inference now uses the calling scope's provider instead of always reading the cleanup provider. (#1118)

### Transcription

- **Tinfoil — confidential transcription for uploaded audio and retries.** Tinfoil was wired only into the realtime dictation socket, so audio upload, retries, and the streaming fallback all fell through to `api.openai.com` — sending the Tinfoil key, or a user's audio under a valid OpenAI key. Every batch path now runs through the attested Tinfoil client (Voxtral), and the streaming fallback routes to the user's configured provider instead of always calling OpenWhispr Cloud. One Voxtral model now covers both realtime and batch, error codes survive the proxy boundary (so `INVALID_KEY` drives the Settings CTA and 429/5xx map to localized messages), and the custom dictionary is forwarded as a prompt. (#1120)
- **Tinfoil model list is now dynamic.** The Tinfoil catalog is fetched from `/v1/models` (verified against enclave attestation) and refreshed in the background, with three bundled models as an offline fallback. A refresh that retires a model you're using switches you off it with a toast rather than silently 404-ing, the fetched list is cached across launches, and new users start on a named default instead of whatever the list happens to return first. (#1115)
- **Cloud recordings retry transient chunk failures.** Long cloud recordings are split into ~4-minute chunks, and a single transient failure (Vercel timeout, 5xx) used to permanently drop a chunk — a silent hole in the transcript, or a failed job. Failed chunks now retry up to twice with backoff (skipping permanent errors: auth, word limit, no speech, other 4xx), non-JSON platform error bodies are classified as coded server errors instead of throwing "Invalid JSON response", and a partial-transcription warning surfaces as a dictation toast and an upload completion notice. (#1094)
- **Local transcription no longer breaks from binaries stranded inside the app archive.** `fs.existsSync` returns true for paths inside an asar, so a missing unpacked `ffmpeg-static` binary was reported as spawnable and every local transcription failed with a cryptic spawn `ENOENT`; resolution now falls through to the system/PATH scan with an actionable error. On Windows the `ps-list` vendor executable was likewise left inside the asar, breaking meeting-app process detection on every poll. Both binaries are now unpacked, and packaging fails loudly if either is missing rather than shipping broken transcription. (#1124)

### Meeting notes

- **Diarization no longer collapses every remote speaker into one.** A meeting with no stored speaker count and no participants fell back to a default of two, capping "other" speakers at one — so every remote voice merged into a single speaker, and naming it locked that whole side of the call to one person. The live speaker cap is now seeded at meeting start from the note and its calendar participants (held in memory for the session so a later edit or sync can't clobber it mid-call), offline diarization can refine a user-locked cluster that it splits into multiple speakers, and a rolled-back start no longer leaks a stale cap. Local meeting edits (participants, calendar event, transcript) are also re-flagged as sync-pending and preserved on cloud pulls, so a later last-writer-wins pull can't wipe them. (#1126)
- **Meeting streams survive the 60-minute session limit.** OpenAI Realtime sessions expire after 60 minutes; meeting streams now auto-reconnect across the expiry with a pre-connect buffer so no audio is lost, and a failed reconnect tears down the half-open streams and restores the working ones instead of leaking sockets or stopping transcription. Dictation keeps its existing auto-stop-with-accumulated-transcript behavior at the limit. The ONNX worker is now also verified into production builds (packaging fails if it's missing), fixing a utility-process crash-loop. (#830)
- **Local speech is no longer silently dropped from meeting transcripts.** Held-back meeting mic segments were discarded on audio-only echo evidence even when no system transcript matched them — field logs showed genuine local speech during double-talk being deleted. A transcript text match is now the only condition that drops a held-back segment; audio evidence can delay a segment but never discard it, and late-arriving system transcripts can still retract released echo within the full duplicate window. (#1093)

### Notes & history

- **Note enhancement stops borrowing another note's transcript and renaming titled notes.** The meeting-recording transcript is global and persists after a recording stops, and the enhance action used it unguarded — enhancing any note after a meeting fed it the last recording's transcript, producing identical enhanced content across notes and leaking one meeting into another. Enhancement is now gated on the transcript belonging to the active note, auto-titling is opt-in per run and only renames empty- or default-titled notes, and the transcript is folded into the staleness hash so edits to it re-trigger enhancement. (#1119)
- **Line breaks show in the history view.** History entries now render with `whitespace-pre-wrap`, matching how transcripts display everywhere else. (#1015)

### Hotkeys

- **Multiple hotkeys per action.** Each hotkey slot — dictation, agent, voice agent, and meeting — can now be bound to several hotkeys, so the same action fires from different keyboards. A new "Add another hotkey" row stacks bindings with per-slot duplicate guarding and atomic updates (a partial registration failure rolls the slot back rather than leaving a dead entry). Full support across `globalShortcut` and the native listeners (macOS Globe/mouse/right-modifier, Windows/Linux low-level hook, push-to-talk); GNOME, KDE, and Hyprland apply the primary hotkey. Comma-key hotkeys (e.g. `Control+,`) are preserved instead of being split on the list separator, and bindings persist as a backward-compatible comma-separated list. (#1017)

### Clipboard & paste

- **Dictating into Claude Desktop and claude.ai no longer breaks after the first paste.** The auto-learn correction monitor used to force the `AXEnhancedUserInterface` accessibility flag onto the app it pasted into. On some Chromium apps (Claude Desktop, claude.ai in any browser) that flag permanently blurs the message composer, so every dictation after the first pasted into a field that no longer had keyboard focus. Monitoring is now strictly read-only: apps that expose their accessibility tree keep auto-learn working as before, and apps that don't simply skip correction learning for that paste. Restart the affected app once after updating to clear the stuck flag. (#1116)

### Audio & media

- **No more false "No audio detected" on Windows.** The speech gate's AudioContext can stay suspended or stall on Windows (Bluetooth headsets, wedged output devices), so its analyser read flat silence and rejected recordings that actually captured speech. A suspended context is now resumed, gate windows are skipped while the context isn't running (the recording proceeds straight to transcription and the gate reports "unavailable"), and cancelling a recording tears the gate down instead of leaking its interval and AudioContext. (#1125)

### Windows

- **No more Windows Firewall prompt for local Parakeet transcription.** The bundled sherpa-onnx server only serves OpenWhispr itself over `127.0.0.1`, but the upstream binary has no loopback-only bind option, so Windows raised an "allow public and private networks" prompt when it started. All-users installs now register a scoped inbound block rule for the server binary: the prompt is gone, the port is closed to the network, and transcription is unaffected because Windows never filters loopback traffic. The rule is removed on uninstall. (#1090)

### Linux

- **Wayland global hotkeys no longer crash on Node 24.** The D-Bus integration for GNOME, KDE, and Hyprland global shortcuts moved off the unmaintained `dbus-next` (last updated in 2021, built on Node APIs removed in Node 24) to `@homebridge/dbus-native`. The switch also fixes the KDE pre-registration conflict check (the invoke callback delivers the unwrapped return value, not a message object, so the check never fired) and attaches an error listener to each session bus, so a stale `DBUS_SESSION_BUS_ADDRESS` can no longer take down the process with an unhandled error. (#1101)

## [1.7.4] - 2026-07-07

A feature-and-hardening release on top of 1.7.3: Tinfoil confidential inference for both transcription and AI reasoning, Azure AI Foundry / Azure OpenAI speech-to-text, native Windows system-audio capture for meeting notes, enterprise SSO in onboarding, cross-device Snippets sync, ambient sync that now runs even in tray-only sessions, and a broad stack of fixes across cleanup routing, clipboard, media playback, hotkeys, local GPU transcription, macOS paste, updates, and Linux packaging — plus SOC 2 dependency remediation.

### Transcription

- **Tinfoil — confidential cloud transcription (BYOK).** New bring-your-own-key provider built on Tinfoil's attested secure enclaves for private cloud speech-to-text in both dictation and uploaded audio. The client verifies enclave attestation before every request and connects over an enclave host assigned dynamically at runtime. (#944)
- **Azure AI Foundry / Azure OpenAI speech-to-text.** The custom transcription provider now recognizes Azure endpoints (`*.cognitiveservices.azure.com`, `*.openai.azure.com`, `*.services.ai.azure.com`) and builds the deployment-style URL Azure requires (`/openai/deployments/{model}/audio/transcriptions?api-version=...`) instead of the plain OpenAI `{base}/audio/transcriptions` shape, which returned `404 DeploymentNotFound`. Auth now uses Azure's `api-key` header on Azure hosts. Enter your resource endpoint as the URL and your exact deployment name in the Model field; `api-version` defaults to a transcribe-capable preview and can be overridden by appending `?api-version=...` to the endpoint. (#997)
- **Configurable self-hosted model.** Self-hosted / local transcription endpoints can now specify which model to request instead of being pinned to a fixed default. (#1043)
- **Hardened realtime dictation streaming.** The realtime streaming connection is more resilient, and 16 kHz capture is now linearly upsampled to the 24 kHz OpenAI's realtime API requires — fixing outright BYOK connection rejections (`invalid_request_error: integer_below_min_value`) and a 1.5× speed mismatch on cloud sessions pinned to 24 kHz. (#1044)
- **Local GPU model reloads after sleep.** Waking the machine no longer leaves the on-device GPU transcription model in a broken state; it's reloaded automatically. (#1032)
- **Multi-GPU device selected by UUID.** The local transcription server now pins its GPU by stable UUID instead of a numeric index, so it keeps using the intended device across reboots and driver reordering on multi-GPU machines. (#1018)
- **Empty recordings no longer crash transcription.** A zero-length recording is handled gracefully instead of taking down the transcription pipeline. (#891)
- **Bundled VAD model in packaged builds.** The `ggml-silero` voice-activity-detection model is now copied into the packaged app, so production builds run local transcription with VAD instead of logging "model not found" and running without it. (#1000)

### Reasoning & models

- **Tinfoil — confidential AI inference (BYOK).** Tinfoil is also available as a private reasoning/agent provider, with six chat models (reasoning-capable ones expose a disable-thinking toggle, matching Groq) verified against enclave attestation before each request. (#875)
- **Hardened dictation cleanup and wake-word routing.** The cleanup prompt was rewritten to reliably transform — not reply to — transcripts: transcripts are framed in `<transcript>` tags with a trailing output anchor, cleanup runs deterministically at temperature 0, and cloud cleanup requests now pin `promptMode: "cleanup"` so the server can't flip them to the action prompt when the dictation agent is off. Agent routing now requires the agent to be genuinely addressed (at the start of a dictation, after a greeting cue, or opening a new sentence) instead of firing on any mention of the agent's name anywhere in the transcript. (#1073)
- **Bundled llama.cpp updated to b9763** for local LLM inference. (#995)

### Meeting notes

- **Native Windows system-audio capture.** Windows previously captured meeting audio only through Chromium's display-media loopback, which hears just the default output device — so a meeting playing to a non-default device produced silent notes with no error. A new native WASAPI process-loopback helper hears every application on every output device while excluding OpenWhispr's own process tree, and transparently falls back to the Chromium loopback path on Windows versions without process-loopback support (< 10 2004). (#960)

### Sync

- **Ambient sync now runs in tray-only sessions.** Auto-sync scheduling (initial pass, window focus/visibility, network reconnect, and a 5-minute interval) moved out of the Control Panel and into `SyncService`, so a start-minimized session that never opens the panel still pushes dictations up and pulls changes from other devices down. Passes are serialized across windows with a Web Lock and share a single throttle window; manual syncs wait for the lock instead of being dropped. (#1070, #1072)
- **Snippets sync across devices.** Your spoken-trigger Snippets now sync across signed-in devices, matching the cross-device custom-dictionary sync added in 1.7.3. (#1037)
- **Default folders link to existing cloud folders** instead of registering duplicates, so signing in on a new device no longer creates a second copy of your built-in folders. (#1086)

### Dictation & snippets

- **Snippets match triggers containing Turkish İ and ı.** Trigger matching used `toLowerCase()`, whose lowercase form of İ (U+0130) is "i" plus a combining dot, so a snippet like "İmza" never matched the transcript — and the regex `/i` flag case-folds neither İ nor dotless ı (U+0131). Triggers and matches are now folded to a canonical key, the pattern matches İ/ı explicitly, and the transcript is NFC-normalized, so "imza", "İmza", "İMZA" — and "Işık"/"IŞIK" for an "ışık" trigger — all expand the same snippet. (#1050)

### Onboarding & sign-in

- **Enterprise SSO sign-in.** Onboarding now offers "Sign in with SSO" alongside social and email/password: it reuses your typed work email, opens the external browser to the SSO flow, and returns via the `openwhispr://` callback. (#1034)
- **API-key drafts are saved on click-outside instead of discarded.** Typing a key and clicking the next field used to silently revert it to empty — worst for Corti BYOK users pasting a client ID and then clicking the client-secret field during onboarding. Click-outside now commits the draft; Escape and the ✕ button still cancel. (#1039)

### Clipboard & paste

- **Rich clipboard formats preserved on restore.** After auto-paste restores your previous clipboard, RTF and other rich formats survive instead of being flattened to plain text. (#1020)
- **Faster macOS clipboard restore.** Removed an unnecessary delay when restoring the clipboard after pasting on macOS. (#1038)
- **Reliable target-app focus before pasting on macOS.** The paste keystroke is delivered session-wide, so it only lands in the right field when the captured target app is frontmost. The target is now located by scanning running applications (the previous lookup returned `nil` under JXA, so activation silently no-op'd and #668's fix never ran), an already-frontmost Chromium/Electron app is left alone to avoid dropping its text field's focus, and the voice-agent hotkeys now capture the target PID so their paste can refocus too — all with no added latency. (#1000)

### Audio & media

- **Mic retries on the default device when the pinned one is stale.** If a previously selected `deviceId` no longer resolves, recording falls back to the system default microphone instead of failing. (#978)
- **Media playback resumes when recording stops, not after transcription** — so paused music or video comes back the moment you finish speaking rather than after the transcript is processed. (#1030)
- **No media pause for a recording that already ended.** A quick tap during streaming-recording startup could pause media with nothing left to resume it (and play cues out of order); post-start side effects are now gated on the recording still being active. (#1061)

### Hotkeys

- **Modifier-only hotkeys work simultaneously on Windows/Linux.** The native low-level key listener was a singleton hardwired to the dictation slot, so only one modifier-only hotkey (dictation, voice agent, agent, or meeting) worked per session. It's now a multiplexer that watches one hook process per key and routes key-tagged events to the right slot, mirroring macOS — and it skips the listener entirely on GNOME/KDE/Hyprland, where shortcuts arrive via D-Bus. (#1001)

### Linux

- **Fall back to `--no-sandbox` when user namespaces are restricted**, so the app still launches on hardened kernels that disable unprivileged user namespaces. (#1042)
- **RPM installable on openSUSE.** Fixed packaging so the `.rpm` installs there. (#1014)

### Updates

- **No crash on the first "Install & Restart" click after an update.** The manual `app.emit("before-quit")` passed no event object, so `event.preventDefault()` threw and the first click did nothing (the second only "worked" because the crash had left the app in a shutting-down state). Pre-quit cleanup now hooks the correct `before-quit-for-update` event on Electron's native `autoUpdater` — fixing stalled macOS installs — and shuts sidecars down on the update path. (#1012)

### Security & dependencies

- **Cleared all critical/high dependency alerts** (form-data, tar, undici, ws) as part of SOC 2 Type 2 secure-code remediation — 1 critical + 10 high Dependabot alerts resolved, no source changes. (#1051)
- **Restored lockfile integrity hashes and added a CI guard.** Regenerated `package-lock.json` on Node 24 so all 967 package entries carry `resolved` + `integrity` fields (up from 53), restoring tamper verification for `npm ci`, and added a `lockfile-lint` workflow to keep it that way. (#1069)

## [1.7.3] - 2026-06-23

A big release: two new transcription providers (Corti for clinical-grade medical dictation and xAI), a reworked onboarding flow built around what you'll use OpenWhispr for, spoken Snippets, a dedicated Voice Agent hotkey, a redesigned dictionary with cross-device sync, dedicated Audio Upload transcription settings, discarded-dictation history, OS-level notification controls, Linux PipeWire system-audio capture, new AI models, and a stack of fixes across paste, audio, settings, and Linux window managers.

### Transcription

- **Corti — clinical-grade medical transcription (BYOK).** New bring-your-own-key cloud provider built on Corti (corti.ai) for HIPAA-compliant, clinical-grade speech-to-text in dictation and uploaded-audio notes. The main-process client mints OAuth2 client-credentials tokens and stores credentials in the encrypted keychain like every other key. (#929)
- **xAI speech-to-text.** Added xAI as a cloud transcription provider. (#942)
- **Corti onboarding polish.** Added the Corti provider icon, and the "Get a key" link plus the onboarding Corti links now point to the corti.ai homepage with referral UTM tracking instead of the bare console.
- **Self-hosted servers skip the API-key check** so local / self-hosted transcription endpoints work without a key. (#835)
- **Dedicated Audio Upload transcription settings.** Uploaded audio files now have their own Speech-to-Text context (Settings → Speech-to-Text → Audio Upload) with an independent provider and model, split out from dictation the same way Note Recording was. Existing users' dictation preference is migrated over; new users default to OpenWhispr Cloud.
- **Cancel an in-progress audio-file transcription** from the upload screen — cancelling returns to the upload view and discards the result so nothing is saved.

### Reasoning & models

- **New models:** Claude Opus 4.8 (#884), Gemini 3.5 Flash (#837), and Gemma 4 (#892) are now selectable in their respective model pickers.
- **Correct limit-error handling for BYOK and cloud reasoning.** (#941)

### Dictation & notes

- **Snippets — spoken trigger-word expansion.** Save trigger → replacement pairs (e.g. "cal link" → "cal.com/anna/30min"); when a trigger is spoken during dictation it's replaced before pasting. (#934)
- **Voice Agent hotkey.** A dedicated global hotkey that sends a dictation straight to the dictation agent as a command — no wake word — and always bypasses the cleanup model, separate from the chat-agent overlay hotkey. (#932)
- **Smart spacing around dictated text** so inserted text spaces correctly against surrounding content. (#856, #868)
- **Redesigned dictionary page** — list view with hover-revealed inline edit/remove, an agent header card, and bulk import/export. (#933)
- **Dictionary prompt-echo fix** so dictionary terms no longer leak into transcripts. (#852)
- **Cross-device custom dictionary sync.** Your custom dictionary now syncs across signed-in devices, with last-writer-wins conflict resolution so edits and deletions converge cleanly. (#966)
- **Discarded dictations are preserved in history.** Cancelled, too-short, or failed dictations are now kept and surfaced behind a "Show Discarded" toggle in History instead of vanishing. (#964)

### Onboarding

- **Intent capture up front.** A new "About you" step lets you multi-select what you'll use OpenWhispr for — dictation, meetings, healthcare, translation, AI commands, or uploading audio — and the rest of onboarding adapts to your choices.
- **Inline Corti setup for healthcare.** Picking healthcare surfaces Corti on the finish step — enter Corti credentials right there or open Settings with the Corti provider preselected, with a "Skip for now" escape.
- **Skippable optional steps**, onboarding progress moved into the macOS title bar, the quit button removed from the title bar, a back-to-sign-in escape on email verification, and ghost-variant styling for subtle auth actions.
- **Provider chips styling fix** on the notes onboarding screen. (#916)

### Settings & notifications

- **OS-level notification controls.** New settings to scope which OS-level interruptions OpenWhispr raises. (#781)
- **Remove button for the agent hotkey.** (#824)
- **Simpler meeting detection.** Audio-based meeting detection is now driven by the notification toggle (`notificationsEnabled && notifyMeetingDetection`) instead of a separate Audio Detection setting; the standalone setting, its UI section, and the now-dead detection translations were removed so a detector can't burn CPU while notifications are off.
- **Settings no longer grabs the microphone.** Opening Settings used to call `getUserMedia` to read device labels, which started a mic session and interrupted other audio (e.g. paused music on macOS). It now enumerates devices first and only falls back to `getUserMedia` when labels are missing because permission hasn't been granted.
- **Custom cleanup API key persists across restarts.** (#893)
- **Download progress is preserved across tab switches.** (#735)
- **Select trigger background aligned** with surrounding controls. (#825)

### Linux

- **PipeWire system-audio capture** for transcriptions via a direct PipeWire loopback (replacing the ScreenCast portal path). (#904)
- **Nix flake** for one-command install, plus a GitHub Action. (#886)
- **Paste reliability:** Shift+Insert paste for Electron app windows (#873) and when the window context is unknown (#827); the ydotool socket is now propagated to spawned clients (#962).
- **Dictation hotkey no longer dies in Hyprland** on config reload. (#919)
- **Fall back to the system journal** when the user journal has no KWin entries. (#776)

### Fixes

- **Auto-paste in Chromium-based apps on macOS.** (#668, #823)
- **Mic re-acquired when it goes silent after idle.** (#922)
- **Serialize `.env` writes** to prevent an ENOENT rename race. (#940)
- **Fall back to JS extraction** when system unzip is unavailable. (#775)
- **Localized Language Models settings** across all locales (#887); fixed zh-CN note-files description mojibake (#848).
- **Local semantic search restored in packaged builds.** A regression that broke on-device semantic note search in packaged (production) builds is fixed. (#981)
- **Faster local transcription:** the bundled Whisper server now auto-tunes its thread count to the machine. (#994)
- **Accurate live speaker counts in note recordings** — per-segment "Speaker N" labels no longer climb past the expected speaker count, and the recorder panel now follows the cursor to the active monitor. (#967)
- **Cloud users no longer need to manually pick a model** for the Voice Agent hotkey or note formatting — both now reach the OpenWhispr cloud agent without an explicitly selected model.
- **No stale clipboard restores during paste**, and cloud requests that hit a stale auth token now recover via the session cookie (fixes onboarding intent silently failing to save after email/password sign-in).

## [1.7.2] - 2026-05-20

A small patch on top of 1.7.1: zero unnecessary macOS Keychain prompts on first launch, working cloud transcription on Electron's `net.fetch`, the Note Formatting selector now actually controls model routing, Wave Terminal pastes via the terminal path, and a notes view stability fix.

### Desktop & permissions

- **No more spurious macOS Keychain prompts on first launch.** Two changes drop first-launch prompts from ~3 to 0: the environment manager no longer eagerly probes the secret-crypto backend before any window appears (it now defers Keychain access until the user actually saves their first secret), and the `safeStorage` key-loss backup is written only when a new master key is generated, not on every launch.

### Transcription

- **Cloud transcription works again on Electron's `net.fetch`.** The 1.7.0 migration from `https.request` to `net.fetch` carried over a manual `Content-Length` header, which Electron rejects as a forbidden Fetch header — `net::ERR_INVALID_ARGUMENT` before any bytes hit the wire. All five upload callers (cloud-transcribe, chunked cloud transcribe, retry, file upload, BYOK whisper-compatible) now let `net.fetch` set Content-Length itself.

### Notes

- **Note Formatting selector now actually controls model routing.** The Note Formatting tab exposed model / mode / provider keys that no runtime path read — `actionProcessingStore` was overriding any caller-supplied model with `getEffectiveCleanupModel()`, so switching the selector was a no-op end-to-end. Generate Notes now resolves through the same per-scope plumbing as Cleanup, with a `dictationCleanup` fallback so users who never touched Note Formatting keep their existing behavior. Closes #784.
- **Notes view state management.** Fixed a stale-ref issue where switching between notes could lose unsaved enhanced-content edits.

### Linux

- **Wave Terminal paste.** Added Wave Terminal to the terminal allowlist so auto-paste uses `Ctrl+Shift+V` instead of the default `Ctrl+V`. Closes #814.

## [1.7.1] - 2026-05-20

A follow-up to 1.7.0 with a stronger encryption key for stored secrets, end-to-end voice activity detection on local Whisper, macOS mouse-button hotkeys, the full OpenAI Realtime GA migration, proxy-aware network paths, and a stack of platform fixes across Linux WMs, Intel Macs, and Windows.

### Security

- **Stronger encryption for stored secrets.** Secrets are now encrypted with AES-256-GCM using a 32-byte master key stored in the OS keychain via `@napi-rs/keyring` (Keychain on macOS, Credential Manager on Windows, libsecret on Linux). This replaces Chromium's `safeStorage` saltysalt/peanuts fallback as the trust anchor. Existing `safeStorage`-encrypted blobs are migrated transparently on first read — no prompts, no re-entry.
- **Linux without a keyring daemon** continues to fall back to `safeStorage`, matching today's behavior.
- **Key-loss protection.** When the keyring backend loads successfully, the master key is now backed up via `safeStorage` so a future native-module break can still decrypt existing blobs instead of losing them silently.

### Local Whisper: voice activity detection

- **Silero VAD is now wired end-to-end.** The 1.7.0 release exposed VAD tuning UI, but `whisper-server` was never actually started with `--vad` and the Silero model wasn't bundled. This release ships `ggml-silero-v5.1.2.bin` (~864 KB) via a new `download-whisper-vad-model.js` build step, resolves it through `WhisperManager.getVadModelPath()`, and emits the VAD flags only when both `vadEnabled` and the model path are present. Server restart now keys on the VAD model path so toggling the UI takes effect immediately.

### Hotkeys

- **macOS mouse-button hotkeys.** Bind dictation to mouse buttons 4, 5, etc. directly. Capture, validate, and re-bind are wired through the existing globe-listener with a hardened race fix so re-binding doesn't stomp the newly-spawned child process. Compound mouse hotkeys (e.g. `Cmd+MouseButton4`) are explicitly rejected — the native tap only handles bare buttons.

### Notes & dictation

- **Automatic note renaming is now configurable.** A new `autoGenerateNoteTitle` setting in Cleanup turns the auto-title behavior off; the setting is properly registered as a boolean so cross-window storage events don't leave it as the string `"false"` (which silently defeats the toggle). Action processing is now async so the UI doesn't block while a long action runs.
- **Voice Agent rename.** The Dictation Agent tab and toggle are now labeled "Voice Agent" in all 10 locales; the internal `dictationAgent` identifiers are unchanged. The agent system prompt was compressed ~2700 → ~1200 chars now that name detection (`detectAgentName`) handles routing.
- **Custom prompts sync across windows without restart.** Storage events for `customPrompt.*` keys now propagate Control Panel edits to the Main Window immediately.
- **Side-panel layout flip is scoped to the notes view with an active note.** It no longer leaks onto Home, Chat, or Upload when the window is narrow; the layout now also flips correctly when you drag the window narrow on an open note and reverts on widen.
- **Dictation overlay can't steal focus on Linux WMs.** The floating icon is now `focusable: false`, the cross-platform equivalent of the `no_focus [instance="open-whispr"]` workaround Sway/i3/wlroots users were applying by hand. Mouse clicks on mic and cancel still work; auto-paste no longer breaks because the original text field stays focused.
- **Meeting-detected "Start Recording" no longer races on a fresh control panel.** The main process used to fire the `navigate-to-meeting-note` IPC after `did-finish-load` but before React mounted its listener, so the click was silently lost on a newly-created window. Now uses the same store-and-drain handshake the notification window already follows.

### Reasoning & local LLMs

- **Voice Agent only triggers when explicitly addressed.** With `useDictationAgent` on and `useCleanupModel` off, every utterance was previously routed to the agent. Now `detectAgentName` must match; otherwise the request falls back to cleanup if reachable, or skips reasoning. Closes #768.
- **Self-hosted dictation agent uses its own credentials** instead of silently falling back to the cleanup model's URL and API key.
- **Qwen thinking is suppressed on local llama.cpp.** Both the note-formatting and streaming chat-agent paths now send `chat_template_kwargs.enable_thinking: false` (the llama.cpp-compatible flag) so Qwen3.x doesn't exhaust its token budget inside `<think>` and return empty content.
- **Stop sending Ollama-only `think` field to Groq.** Groq strictly validates request bodies and rejects unknown fields, so the suppression helper now picks the right dialect per provider instead of attaching both.
- **`disableThinking` actually reaches every reasoning route.** `resolveReasoningRoute` previously returned a bare `{ kind: "cleanup" }` and the agent config omitted the flag, so `cleanupDisableThinking` and `dictationAgentDisableThinking` were silently dropped before reaching `processWithReasoningModel`. Now propagated through cleanup, BYOK cleanup, and streaming BYOK cleanup — Qwen finally respects the toggle on every STT path.
- **Thinking-model responses parse correctly.** When a local llama-server response only includes `reasoning_content` (no `content` field — common for Qwen3 / DeepSeek-R1 in single-shot mode), the result is now read from that field instead of returning an empty string.
- **Idle local LLM unloads from VRAM** after a timeout, freeing the GPU for other workloads.
- **LAN / custom-cloud URL handling.** Accepts OpenAI-compatible URLs with or without a `/v1` suffix, and no longer produces `/v1/v1/chat/completions` when the stored endpoint already includes the suffix. Both LAN and custom-cloud paths now mirror the SDK's existing v1-suffix fallback.

### Transcription

- **Self-hosted STT endpoint resolution fixed.** `getTranscriptionEndpoint` was only reading `cloudTranscriptionBaseUrl`, which defaults to the OpenAI URL. When `transcriptionMode` is `self-hosted`, the resolver now reads `remoteTranscriptionUrl` and stops silently falling back to OpenAI (which produced a 401).
- **Language preference is preserved on retry, in meetings, and in the dictation preview.** `preferredLanguage` is now threaded through every transcription path; non-English users were previously dropped to auto-detect on those branches.
- **Custom dictionary now reaches the meeting note cleanup prompt.** The meeting branch bypassed the dictation cleanup helper and built its own system prompt inline, dropping the user's dictionary. The substitution logic is now in a reusable helper and called from both branches.
- **Groq Whisper prompt cap fixed.** Custom STT routing to `api.groq.com` is now detected by endpoint URL (not provider name) and the prompt budget is capped at 890 chars (down from 900) to leave margin on UTF-16 codepoint drift.
- **No more boot-time BYOK auto-default override.** A one-shot migration was switching `cloudTranscriptionMode` to `byok` on every cold boot whenever any BYOK key existed, overriding subscribed users' UI selection. Both the persistence bug and the "any key" signal are gone.
- **Parakeet health check no longer stalls.** Removed a `transcribing` flag that gated the watchdog interval but had no other reader — if any error path failed to clear it, the watchdog would skip every tick forever and miss a dead sidecar.
- **Transcription sync survives empty-text cloud rows.** The local `transcriptions` table enforces `text NOT NULL`, but the cloud allowed null/empty rows from earlier failed transcriptions. Pulling one of those would abort the entire sync loop with a `SqliteError`. Empty rows are now filtered on push, skipped on pull, and a defensive coalesce in `upsertTranscriptionFromCloud` guards against future bad inputs.

### Streaming & cloud

- **OpenAI Realtime GA migration complete.** OpenAI removed the Realtime Beta API on 2026-05-12. 1.7.0 dropped the `OpenAI-Beta` header but kept the Beta wire format — transcription still broke because the GA server emits `session.created` / `session.updated` (not `transcription_session.*`) and rejects `transcription_session.update` in favor of `session.update` with `session.type=transcription` and a nested `audio.input.*` schema. The two server-event handlers and the session configuration payload are now on the GA shape. Closes #805.
- **Graceful fallback when the OpenWhispr API URL is unconfigured.** `postServerToken` now attaches a `NO_API` code so `startStreamingRecording` can fall back to batch recording instead of surfacing an unhandled error.

### Networking & proxies

- **All GitHub, cloud, and calendar fetches now go through Electron `net.fetch`.** PR #687 swapped 23 fetch sites onto `proxyFetch` but missed pre-existing private helpers using raw `http`/`https`. Behind corporate proxies these failed with `ENOTFOUND` / `ETIMEDOUT` before the proxy-aware downloader was ever reached (e.g. "Enable GPU" hitting `connect ETIMEDOUT <IP>:443`). Covers `downloadUtils` (new shared `fetchJson`), `llamaVulkanManager` / `whisperCudaManager` (GitHub release metadata, preserving `GITHUB_TOKEN`), `ipcHandlers.postMultipart` (chunked cloud transcribe, BYOK whisper uploads, 5 callers total), Google Calendar OAuth (token exchange/refresh/revoke) and `_apiGet` with a 10s `AbortSignal.timeout`, and the legacy signed-token bearer exchange in `main.js`.

### Calendar

- **Primary-only sync toggle.** A new "Sync primary calendar only" switch on the Google Calendar integration card (defaults on for new connections) ignores events from calendars shared with you end-to-end: fetch captures Google's `primary` flag, selection is filtered, stale events from deselected calendars are purged, and the notification cache and next-meeting timer are reset. Existing connected users are fixed-forward on next launch.

### Platform fixes

- **Meeting recording falls back to mic-only on Intel Macs** when the native CoreAudio process tap fails (ScreenCaptureKit / audio HAL quirks on AMD GPU configurations). The error no longer aborts the entire session — closes #744.
- **`macos-media-remote` works on macOS 15.4+.** Three independent regressions (main-thread deadlock, etc.) caused the binary to always return `NOT_PLAYING` on macOS 26.4.x. Music pause/resume during dictation now works again on the latest macOS.
- **Pop!OS COSMIC is forced to XWayland.** COSMIC's `XDG_CURRENT_DESKTOP=COSMIC` fell outside the relaunch allowlist, so the app ran as a native Wayland client — breaking the orb's initial placement and drag. Now handled like GNOME and KDE.
- **Terminal detection on GNOME Wayland** now uses AT-SPI2 instead of the X11 selection heuristic, restoring `Ctrl+Shift+V` auto-paste for native Wayland terminal emulators. Fixes #725.
- **Konsole on X11 auto-paste fixed.** Konsole intermittently reports no `WM_CLASS` via `xdotool`, so terminal detection went blind and fell through to `Ctrl+V` — which AI terminal agents like Codex and Claude Code interpret as image-paste, producing "No image found in clipboard" instead of pasting text. Detection now reads `/proc/<pid>/comm` as a complementary signal, and Konsole + X11 specifically routes through `xdotool windowactivate --sync key shift+Insert` (the XTest `Ctrl+Shift+V` path was being silently dropped by a long-standing focus/grab quirk). Closes #184; original patch and root-cause by @JGKle.
- **Linux launcher symlinks** (e.g. `/usr/bin/open-whispr` → `/opt/OpenWhispr/open-whispr` from deb/rpm packages) no longer fail with "No such file or directory" — the wrapper now resolves the symlink target before sourcing.
- **Windows: llama.cpp pinned to b8857** to keep `whisper-server.exe` (frozen at OpenWhispr/whisper.cpp 0.0.6) loading correctly. A llama.cpp release between b8861 and b9020 bumped ggml's ABI, leaving local Whisper users on 1.7.0 unable to transcribe; the download script now requests b8857 explicitly.
- **Port availability check probes the wildcard address (`0.0.0.0` / `::`)** so sidecars don't false-positive on a free port when something is already bound on all interfaces. Resolved with a consolidated `serverUtils.isPortAvailable` with IPv6 probe. Closes #748.

### Docs & contributor experience

- **`.github/CONTRIBUTING.md`** now points to the canonical docs site so GitHub surfaces the link in the PR-creation UI.
- **Arch Linux `ydotool` install guide** added to the Linux platform docs.

## [1.7.0] - 2026-04-30

A big release: new sign-in options, smoother meeting recording, faster cross-device sync, a more configurable AI setup, and the long-planned move to our new legal entity (Gizmo Labs Inc.) on macOS and Windows.

### Sign in your way

- **Sign in with Microsoft** — new on this release, alongside Google and email/password.
- **Sign in with Apple** on macOS — native Apple ID flow.
- **Self-hosted authentication.** Sign-in now runs entirely on OpenWhispr infrastructure (we replaced Neon Auth with [Better Auth](https://better-auth.com) at `auth.openwhispr.com`). No third-party vendor lock-in. Self-hosters can point at their own server via `VITE_AUTH_URL`.
- **Bearer-token sessions** stored in your OS keychain replace the old browser-style cookie jar, so signed-in state survives renderer crashes and Electron session resets. Existing 1.7.x users transition silently on first launch.
- **Forgot password** opens a browser tab to `openwhispr.com/reset-password` instead of an in-app form, matching how every other reset flow works on the web.
- **Sign-in buttons disable with a tooltip** when the OS hasn't registered the `openwhispr://` callback handler, so OAuth never gets stuck without a return path.

### Security

- **API keys are now encrypted at rest.** All 12 secrets — every BYOK API key (OpenAI, Anthropic, Gemini, Groq, AssemblyAI, Deepgram, Mistral) and every enterprise cloud credential (AWS, Azure, Vertex) — moved from plaintext `.env` and `localStorage` to per-key files encrypted with the OS keychain via Electron `safeStorage` (Keychain on macOS, DPAPI on Windows, libsecret on Linux). A one-time silent migration runs on first launch with round-trip verification before any plaintext is removed; a sentinel makes it idempotent and re-tryable on partial failure. Closes #532.
- **Non-secret preferences** (regions, endpoints, hotkeys, flags) continue to live in `.env` so power users can keep editing them by hand.
- **Linux without a keyring** falls back to plaintext rather than locking you out, matching Electron's default behavior.

### Meeting recording

- **Background recording.** Meeting capture now lives in a global store with a side-effect-only mount, so the audio pipeline survives navigating to other notes, opening Settings, or any view unmount that previously killed it.
- **Floating recording pill.** When you record one note and navigate to another, a pill appears top-center showing live mic-activity bars, the recording note title, click-to-jump-back, and a stop button.
- **Side-panel layout is opt-in.** A new hotkey-only layout setting (full-width or side-panel) controls whether hotkey-triggered recordings snap the window to a 1/3 panel. Manual record-from-note and calendar joins always open full-width and auto-flip to side-panel only when the window narrows below 1024px.
- **Per-note diarization preferences persist.** Mid-session toggles for "label speakers" and the "others in call" stepper are saved against the note, so a stop/resume keeps your choices instead of falling back to the global default.
- **Meeting metadata syncs across devices.** Participants, calendar event ID, diarization toggle, and expected speaker count now travel through cloud sync alongside note content. Older clients that don't send these fields keep working — the columns are nullable and treated as optional server-side.
- **Three interchangeable streaming providers**: OpenAI Realtime, AssemblyAI Universal-3 Pro, and Deepgram. Which providers are available is set on the OpenWhispr server, so there's no desktop-side toggle to keep in sync.
- **Cleaner mic capture.** A new acoustic gate prevents system audio from leaking into your mic during meetings. Speech onsets are protected so your voice isn't clipped at the start of a sentence.
- **Better echo cancellation** with built-in noise suppression in the same pass.
- **Speaker labels capped to attendee count** — no more phantom "Speaker 3+" labels in 1-on-1s and small groups.
- **Live diarization** stays scoped to the current note's attendees instead of pulling in profiles from unrelated meetings.
- **Stable AssemblyAI / Deepgram turns**: fixed a crash on turn-end and a frame-size mismatch with AssemblyAI v3.
- **Fewer dropped turns**: speech-start timestamps now flow through the echo-leak detector for AssemblyAI and Deepgram (was OpenAI-only).
- **Music pause/resume on Windows is reliable again.** Switching to a `windows-media-control` Python sidecar with a hardened WinRT async bridge fixed a class of GSMTC failures that left playback paused after a recording ended; if GSMTC ever fails, the app falls back to a media-key tap.

### AI configuration

- **Per-scope language model setup**: pick different providers and models for dictation cleanup, the agent, note formatting, and chat. An empty agent setting links back to your cleanup model with one click.
- **Self-hosted reasoning got upgraded.** The Self-Hosted card now exposes URL + API key + model picker (was URL-only), bringing it to parity with Cloud → Custom. Distinct help text on each: Cloud → Custom points at OpenRouter / Together; Self-Hosted explains it's for OpenAI-compatible servers on your local network (Ollama, LM Studio, vLLM, llama-server). Closes #661.
- **Per-scope thinking-mode toggle.** Models that support visible reasoning (e.g. GPT-5/o-series, DeepSeek-R1, Qwen-think) now expose a "show thinking" switch per scope. Defaults to suppressed so the dictation pipeline stays snappy; turn it on per scope when you want to see the model reason.
- **NVIDIA Parakeet `parakeet-unified-en-0.6b`** — a new English-only Parakeet model with state-of-the-art offline accuracy (5.91% avg WER on the HF Open ASR Leaderboard, vs 6.34% for v3) at a slightly smaller ~631MB.
- **Switching agent mode** between Cloud and Local no longer leaves stale provider state behind.
- **More reliable ONNX inference** (speaker embeddings, semantic search): long meetings no longer crash the app from a memory allocation failure deep in the speaker model.
- **Local helpers shut down cleanly on Quit.** Local Whisper, Parakeet, llama-server, Qdrant, and the diarization helper now stop properly when you Quit. If a previous session ever leaves one stuck, the app catches and cleans it up on the next launch — so dictation and transcription work right away without manual cleanup.
- **Local LLM startup is more patient.** llama-server with Vulkan acceleration now gets a longer startup window before the app gives up; a stuck server is also fully stopped before any re-download attempt, so partial files don't get clobbered mid-write.
- **Model downloads work behind redirects.** Whisper, Parakeet, Qdrant, MiniLM, and local LLM (GGUF) downloads from Hugging Face and GitHub Releases now follow 3xx redirects correctly — a regression where the manual redirect handler aborted the request before the follow could land has been fixed.
- **Local LLM downloads share the same plumbing** as Whisper and Parakeet (proxy-aware, resume on stall, retry with backoff), removing ~50 lines of duplicated download code.
- **ONNX worker failures are now visible.** When the speaker-embedding / semantic-search worker crashes, stderr and `onnx-worker.log` capture the cause; the parent caps respawn at 5 attempts and degrades to FTS5 keyword search instead of restarting in a tight loop.

### Sync

- **Cross-device delete** propagates to other signed-in devices for all object types.
- **Folder cascade delete** with a confirmation dialog showing how many notes will be removed.
- **Folders sync immediately** on rename and create (was previously only on update).
- **Transcriptions sync on save** instead of waiting for the next app launch.
- **No more duplicate transcriptions in the cloud.** Each transcription is tagged with a client-generated UUID before upload so the cloud row and local row stay in lockstep — sync upserts the existing row instead of creating a second copy.
- **Folder pull** no longer overwrites a freshly-renamed folder with a stale cloud copy.
- **Server stops overwriting `updated_at`** on every note push, eliminating spurious sync loops.

### CLI

- **Local HTTP bridge** for the `openwhispr` CLI: when the desktop is running, CLI commands hit it directly for note/folder/transcription operations and only fall back to the cloud API if the desktop is closed. Bearer-token auth, 127.0.0.1-only.

### Network

- **Proxy-aware fetches**: Node-side requests now honor the system proxy.
- **Trusts your OS CA store**: corporate TLS interception with a trusted root no longer breaks Node-side requests.
- **Helpful error messages**: connectivity failures explain whether it's an auth-host issue, DNS, port 443, or a TLS certificate, instead of a generic "Network error".

### Other notable improvements

- **Auto-learn corrections** now works for Cyrillic, CJK, Arabic, Devanagari, and other non-Latin scripts.
- **Windows text-field detection** falls back to UIA `TextPattern` when `ValuePattern` isn't available — restoring rich-edit support in apps like RichEdit, Monaco, Qt, and Electron-hosted controls.
- **Chat — first message saved** the moment the conversation is created, eliminating a race that could orphan it.
- **Note move** keeps the active note selected and removes the source-folder entry immediately.
- **Local semantic search (Qdrant)** writes to the user data directory, not the read-only app bundle.
- **No more hotkey re-register storm** when dismissing Settings with a hotkey field focused — the IPC handler short-circuits duplicate listening-mode changes (one call per slot, not four).
- **macOS native helpers bundled correctly.** `macos-audio-tap`, `macos-globe-listener`, `macos-fast-paste`, `macos-mic-listener`, `macos-text-monitor`, `macos-media-remote`, and the `linux-*` helpers now land under `Resources/bin/` in the packaged app — matching where the runtime resolvers and CI verify step look for them.

### macOS / Windows: bundle identifier change

The app's bundle ID changed from `com.herotools.openwispr` to `com.gizmolabs.openwhispr` to match our new legal entity (Gizmo Labs Inc.) and fix the long-standing typo. Your notes, settings, API keys, and downloaded models carry over automatically on first launch.

**Auto-update from 1.6.x cannot reach this release.** Please download the new build manually from [openwhispr.com/download](https://openwhispr.com/download).

A one-time onboarding modal walks you through re-granting Microphone, Accessibility, and System Audio permissions on macOS.

### Upgrade notes

- 1.6.x users: download manually from [openwhispr.com/download](https://openwhispr.com/download).
- You'll be signed out and need to sign in again.
- macOS: re-grant Microphone in-app and Accessibility + Screen Recording in System Settings.
- Self-hosters: rename `VITE_NEON_AUTH_URL` → `VITE_AUTH_URL`; rename the legacy reasoning-model env vars (e.g. `REASONING_MODEL` → `CLEANUP_MODEL`); rename `AGENT_KEY` → `CHAT_AGENT_KEY`. Both old and new names work for two releases.

## [1.6.10] - 2026-04-20

### Added

- **Speaker Diarization Controls**: Global on/off toggle in Settings plus a session-scoped pill in the recording view with its own switch and a "1 other in call / 2 others in call" stepper. Unscoped recordings cap at a sensible default to prevent phantom speakers; calendar attendees or the stepper value override. When labeling is off, transcripts fall back to "You"/"Others" labels derived from audio source
- **Auto-Label 1-on-1 Speakers**: Automatically label system audio speakers in 1-on-1 meetings when exactly two participants are detected (user + one other), creating voice fingerprint profiles and triggering retroactive mapping across past notes
- **Integrations View**: New top-level Integrations surface hosting API key management (relocated from Settings) and a new MCP integration card with a copyable server URL chip for paid users
- **Dedicated Meetings Settings**: Separate Speech-to-Text and Language Model selectors for meeting recording, independent from dictation
- **Streaming-Only Engine Filter**: Note Recording picker now filters to streaming-capable engines (OpenAI Cloud, gpt-4o-transcribe, on-device, streaming LAN servers); self-hosted stays available with a caption warning

### Changed

- **Settings Reorganization**: "AI Models" collapsed into Speech-to-Text and Language Models; "Speech & AI" sidebar group renamed to "AI Models"; Meetings section added with its own sub-tabs; multiple redundant headers removed (sidebar "Settings", Agent Mode, enterprise provider-tabs wrapper, system-prompt textarea wrapper)
- **Agent Hotkey Relocated**: Moved into the Hotkeys section where it belongs, no longer orphaned under Agent Mode
- **MCP Pro Gating**: Free users see an upgrade message on the MCP card instead of operational-looking setup steps; paid users get the full flow
- **README Reframed**: Positions OpenWhispr as an open-source alternative to WisprFlow (dictation) and Granola (meetings)
- **Meeting Sub-tabs Simplified**: Engine selectors now shown directly; "follow main settings" toggles dropped. A one-time migration preserves every existing user's behavior with zero breaking changes

### Fixed

- **Stop Binding Random Notes to 1-on-1 Attendees**: Removed over-eager calendar-event adoption that was auto-linking unassigned notes to the first active 1-on-1 calendar event, stamping unrelated recordings with that attendee's speaker profile
- **Echo Leak Detector Pre-AEC**: Detector was receiving the AEC-cleaned mic buffer so correlation against system reference was always ~0; now runs on the raw mic buffer where the leak actually exists
- **Cloud Sync — Transcriptions Reappear on Restart**: Clearing history hard-deleted locally while cloud rows stayed intact; now soft-deletes with tombstones pushed to cloud before hard-delete
- **Cloud Sync — Folders Reappear on Restart**: Same delete-sync bug as transcriptions; mirrored the notes/conversations pattern with `deleted_at`, `pushFolderDeletes`, and a pull-side tombstone guard
- **Folder Name Collision After Delete**: `UNIQUE(name)` blocked recreating a folder with the same name while its tombstone sat unsynced; tombstoned rows now get a mangled internal name that frees the slot without leaking to cloud
- **View Plans Deep-Link**: `SettingsModal` was initializing `activeSection` to "account" regardless of `initialSection` because `prevOpen` equalled `open` on first mount; moved to lazy state initializers so the resolution branch fires correctly
- **MCP i18n**: Setup steps corrected from OAuth to API key auth
- **Missing Integrations i18n Keys**: Added to en, es, fr locales
- **Legacy Prompts Deep-Link**: Now routes to the Dictation Cleanup sub-tab where PromptStudio lives, instead of falling back to the default tab
- **Japanese / Chinese Sidebar Descriptions**: Rewritten to use the same vocabulary as the actual sub-tabs
- **Spanish Enterprise Strings**: Aligned on "en la nube" for consistency
- **Parakeet Model Cache**: "Open cache folder" now opens at the cache root so downloaded models are actually visible

## [1.6.9] - 2026-04-16

### Added

- **Transcript Export**: Export transcripts to disk as TXT, SRT, or JSON files
- **Disable Auto-Paste Toggle**: New setting to disable automatic pasting after dictation
- **Cloud Sync**: Bidirectional cloud sync for notes, folders, conversations, and transcriptions
- **Linux Push-to-Talk**: Native push-to-talk support on Linux via evdev with permission UX and setup guide
- **Agent Folder Tools**: Agent can list, create, and auto-create folders with semantic folder matching
- **API Keys Management UI**: Manage API keys from within Settings
- **Documentation Link**: Added documentation link to the support dropdown menu
- **Notification Dismiss Circle**: Hover-reveal dismiss circle on notification overlays

### Changed

- **Electron 41 & Node 24**: Upgraded from Electron 39 to 41 and Node 22 to 24
- **Dependency Upgrades**: Bumped TipTap packages, Tailwind CSS/Vite, and other major dependencies
- **Provider Tab Redesign**: Redesigned provider tabs as compact pill buttons
- **Local Model Spec Links**: Replaced local model descriptions with clickable spec links
- **llama.cpp Endpoint Detection**: Detect llama.cpp via `/v1/models` and prefer `/chat/completions` over `/v1/responses`
- **README Overhaul**: Simplified README from 907 to ~130 lines with improved keywords, privacy messaging, and feature parity highlights

### Fixed

- **Windows Hotkey After Lock/Unlock**: Prevent false hotkey activation after Win+L lock/unlock on Windows
- **Windows Push-to-Talk Stuck Recording**: Prevent stuck recording when push-to-talk key-up is missed; remove timeout cleanup
- **Speech Gate Thresholds**: Relaxed speech gate thresholds and added no-audio toast for failed transcriptions
- **Transcription Retry Button**: Show retry button on failed transcriptions
- **Note Editor Sync**: Sync editor content when a note is updated externally
- **Speaker Diarization Thresholds**: Tuned thresholds to prevent excessive speaker creation
- **Live Transcription Preview**: Wired up live transcription preview toggle and restored missing IPC handlers
- **Speaker Reclustering**: Added periodic speaker reclustering, unified recording modes, and autosave transcript
- **Floating Icon Position**: Persist floating icon position setting across restarts
- **TLS/Certificate Errors**: Surface TLS/certificate errors in model download UI
- **llama.cpp Probe**: Made llama.cpp probe one-shot and removed fragile hasMeta heuristic
- **Agent Folder Navigation**: Refetch notes when opening a note in a different folder
- **Notification Window Sizing**: Fixed notification window sizing and dismiss circle visibility
- **Japanese Translations**: Added missing Japanese translations and reordered handler for consistency
- **German Locale**: Fixed invalid JSON in German locale file
- **i18n Spec Links**: Fixed i18n spec link text and renamed to "Learn more"

## [1.6.8] - 2026-04-14

### Added

- **Speaker Diarization**: Live speaker identification during meeting recording with post-processing refinement when the call ends (auto-downloaded sherpa-onnx pyannote + voxceleb models)
- **Speaker Reassignment UI**: Click any bubble to assign it to a known speaker, calendar attendee, or contact — with attendee-aware picker and bulk-select reassignment
- **Voice Fingerprint Linking**: Attach voice profiles to contact emails from the speaker picker
- **Meeting AEC Helper**: Native WebRTC AEC3 sidecar for mic echo cancellation when system audio is captured, with graceful fallback to the JS echo leak detector
- **Transcript-Level Dedupe**: Retract events drop mic duplicates once system audio confirms the same speech, cleaning both the live view and the saved transcript
- **Live Accuracy Hint**: Subtle in-view hint during recording indicating that speaker labels will sharpen once the call ends

### Changed

- **Meeting AEC Helper is Prebuilt**: Binaries are built on CI and downloaded like whisper-cpp / qdrant — contributors no longer need cmake, Python 3, or a C++ toolchain for a normal build

### Fixed

- **Speaker Reassignment for Own Bubbles**: Reassigning a left-side (mic) bubble now correctly flips side, name, and color instead of staying locked as "You"
- **Live Speaker Lock Persistence**: Live-assigned speaker names survive across the session and through diarization merge
- **Meeting System Audio Handling**: Restore system audio handling after transcription path refactor
- **Local Whisper Speech Gate**: Stricter silence gate with peak-amplitude fallback to prevent dropped chunks on quiet but non-silent audio
- **Transcript Merge**: Preserve prior transcript when diarization merge arrives

### Security

- **CMake Quoter Escape**: Single-pass backslash + quote escape in `quoteCmake` resolves a CodeQL incomplete-escape warning

## [1.6.7] - 2026-04-02

### Added

- **Calendar Participants on Meeting Notes**: Automatically link Google Calendar attendees to meeting notes when recording starts from a calendar event, with domain-grouped display and Gravatar avatars
- **Save Notes as Files**: Export notes to the local filesystem as Markdown files, mirroring folder hierarchy
- **Responsive Settings Dialog**: Settings dialog adapts to narrow windows — sidebar collapses to icon rail, rows stack vertically, plan grid reflows
- **Chat Sidebar**: Full sidebar chat tab with conversation history, cloud sync, and semantic search
- **Chat UX Polish**: Empty state with illustration, shimmer thinking/streaming indicator, stop button, action buttons and search dialog
- **Local Semantic Search**: Always-on Qdrant vector DB sidecar for offline semantic search across notes — hybrid FTS5 + vector with Reciprocal Rank Fusion
- **Agent Tool Calling**: Agentic tool-calling system with note management tools (get, create, update, search), cloud agent support with NDJSON streaming, and local model tool calling with RAG context injection
- **Embedded Chat in Notes**: Embedded chat panel in the note editor with floating and sidebar modes
- **Per-GPU Device Selector**: Choose a specific GPU for transcription and intelligence processing (#539)
- **Settings Keyboard Shortcut**: Cmd+, / Ctrl+, keyboard shortcut to open Settings
- **Notes Actions Button**: Actions sidebar button with redesigned action editor dialog
- **Notes Folder Picker**: Folder picker in the note metadata row with cleaned-up input styles
- **Notes Sidebar Buttons**: New note and search notes buttons in the sidebar
- **Meeting Echo Cancellation**: Echo cancellation on mic input and note metadata chips in meeting view
- **Linux Wrapper Script**: Wrapper script to force XWayland and support user flags (#507)

### Changed

- **Vercel AI SDK Migration**: Agent mode migrated from raw API calls to Vercel AI SDK
- **Notes Bottom Bar Redesign**: Redesigned bottom bar with compact action picker
- **Dialog Design System Alignment**: All dialogs aligned with design system guidelines
- **Removed Note Word Count**: Removed word count from note editor
- **Cloud Agent Streaming**: Stream cloud agent responses directly from the renderer via IPC

### Fixed

- **Meeting Auto-Detection**: Fix auto-detection not firing for browser meetings
- **Meeting Transcription Provider**: Use local transcription provider for notes/meeting recording (#530)
- **Meeting Partial Transcript Spam**: Prevent partial transcript spam and duplicate final segments
- **Meeting Notification Timing**: Resolve notification popup timing and detection lifecycle bugs
- **Folder/Note Race Conditions**: Resolve race conditions when switching folders quickly, prevent meeting view from exiting when changing folder, fix rapid delete/switch state management
- **Clipboard Preservation**: Preserve images and HTML in clipboard during paste-and-restore (#381)
- **Transcription Retry Provider**: Retry transcription uses configured provider instead of forcing Parakeet
- **JSON Parse Validation**: Validate JSON.parse result type before calling .replace() in prompts (#541)
- **GPU Selector Polish**: Address code review feedback, rename Intelligence GPU label, fix dropdown chevron padding (#539)
- **Meeting Participant Saves**: Fix calendar attendees not syncing to store and manual participant adds overwriting calendar data
- **Chat Duplicate Conversations**: Fix duplicate conversations — includeArchived filter returned all instead of only archived
- **Linux Wayland Fixes**: Force XWayland on KDE/GNOME Wayland, fix hotkey startup race; use uinput before portal on GNOME Wayland (#468, #494)
- **Mic Permission Gate**: Remove mic permission gate, fix system audio detection
- **Windows Build Signing**: Fix Windows build signing on PRs, add missing mic-listener download, add missing publisherName to Azure signing config
- **Dead optimizeAudio Crash**: Remove dead optimizeAudio call that crashes on recordings over 90 seconds (#524)
- **Download URL Logging**: Remove URL truncation from download log and add failure logging (#540)

### Security

- **Google Calendar Scopes**: Narrow OAuth scope from `calendar.readonly` to `calendar.events.readonly` + `calendar.calendarlist.readonly` for minimal privilege
- **picomatch**: Bump to 4.0.4
- **brace-expansion**: Bump to 1.1.13 (security backport)
- **yaml**: Bump to 2.8.3
- **tar**: Bump to 7.5.13

## [1.6.6] - 2026-03-19

### Added

- **Native macOS System Audio Tap**: CoreAudio Tap API for direct system audio capture — eliminates the need for screen recording permission on macOS 14.2+
- **TipTap Rich Text Editor**: Migrated notes editor from plain Markdown to TipTap with Obsidian-style live preview — hides Markdown syntax except on the cursor line, with rich text rendering for enhanced and transcript views
- **Dual-Channel Meeting Transcription**: Separate mic and system audio channels with chat bubble UI for speaker-differentiated meeting transcripts
- **Meeting Segment Timestamps**: Persist segment timestamps in saved meeting transcripts with chronological ordering
- **Meeting-Specific AI Prompts**: Meeting notes generation now uses speaker-aware prompts for better context in generated summaries
- **KDE Wayland Native Shortcuts**: Native global shortcut support for KDE Plasma on Wayland using D-Bus, matching the existing GNOME and Hyprland approach (#486)
- **Mistral Nemo 12B and Gemma 3 12B**: Added to local model registry for on-device inference (#483)
- **Post-Login Permissions Gate**: Returning users now see a permissions check after login to ensure mic and system audio access

### Changed

- **Unified Notes Recording**: All notes now use dual-stream transcription with simplified recording UX — always saves to transcript
- **Notes Tab Rename**: Renamed "Raw" tab to "Notes" and default to it during meetings
- **Shared Note Title Generation**: Extracted `generateNoteTitle` utility for consistent auto-titling across meeting and regular notes
- **Simplified Permission Buttons**: Consolidated permission prompts to a single "Grant Access" action (#490)
- **screenRecording → systemAudio Rename**: Renamed `screenRecording` references to `systemAudio` across the codebase for clarity
- **macOS 15+ System Audio Consent**: Trigger the native system audio consent dialog on macOS 15+ instead of the legacy screen recording prompt
- **Improved Notes Output**: Better generate notes output format and auto-title generation
- **Update Notification Polish**: Improved update notification transparency, icon, and copy
- **Permission Re-validation**: Re-validate mic and system audio permissions against the OS on component mount

### Fixed

- **Gemini Agent Streaming**: Route Gemini agent streaming to the correct API endpoint
- **Windows Mic Volume Mutation**: Disable browser AGC to prevent Windows mic volume being permanently altered (#476)
- **Linux Mono Transcription**: Request stereo recording to prevent mono transcription failure on Linux
- **Meeting Bluetooth Audio**: Detach meeting AudioContexts from output device for Bluetooth compatibility; fix system audio loopback silence
- **Meeting Detection Suppression**: Suppress meeting detection notifications when meeting mode is already active
- **Windows Paste Modifier Keys**: Release held modifier keys before `SendInput` paste on Windows
- **Meeting Session Reset**: Reset meeting audio send counts between sessions
- **Meeting Hotkey Behavior**: Meeting hotkey always opens a new meeting regardless of current view
- **STT Config Auth Timing**: Retry STT config fetch before recording when auth isn't ready on mount
- **Hotkey Restore on Failure**: Restore previous hotkey on registration failure
- **KDE Wayland Hotkeys**: Force XWayland on KDE Wayland to fix hotkey registration
- **Streaming Dictation Commands**: Use TipTap editor commands for streaming dictation input
- **Google OAuth Onboarding**: Fix Google OAuth users skipping onboarding flow
- **Realtime Dictation Default**: Default streaming provider to openai-realtime for dictation; respect sttConfig dictation mode for realtime models
- **KDE Plasma Overlay**: Fix KDE Plasma hotkey and overlay window behavior — scoped window type changes to KDE only, preserving GNOME behavior (#491)
- **Cleanup Prompt Refusal**: Fix cleanup prompt refusing to output command-like transcriptions (#478)
- **KDE Wayland Clipboard Paste**: Replaced busy-wait with sleep and clean up temp file for KDE Wayland paste (#455)
- **GNOME Agent Hotkey**: Register agent hotkey as independent GNOME Wayland keybinding slot (#436)
- **Agent Hotkey Conflict Warning**: Show conflict warning when agent hotkey duplicates another mode
- **Meeting Hotkey Registration**: Await async `registerSlot` for meeting hotkey registration
- **Media Pause During Dictation**: Prevent paused media from being unpaused during dictation (#419)
- **Meeting Chat Scroll Overlap**: Fix meeting system audio transcription and chat scroll overlap
- **macOS Media Remote Bundle**: Include macos-media-remote in extraResources (#487)
- **NSAudioCaptureUsageDescription**: Restore plist entry and increase audio probe timeout

### Security

- **undici CVE-2026-1526**: Bump undici to 6.24.1 to fix request smuggling vulnerability

## [1.6.5] - 2026-03-17

### Added

- **Data Retention Toggle**: New privacy setting to control whether transcription text is retained in history (Privacy & Data settings)

### Fixed

- **Meeting Detection Reset**: Fix meeting detection not properly resetting after a meeting ends

## [1.6.4] - 2026-03-15

### Added

- **Meeting Mode Hotkey**: Dedicated hotkey to start/stop meeting transcription directly from the keyboard, independent of the dictation hotkey
- **Account Deletion**: Users can now delete their account from within the app
- **Qwen3.5 Local Models**: Added Qwen3.5 local models to the model registry; removed sub-1B models that were too small for practical use
- **Model Descriptions in Picker**: Local model picker now shows model descriptions to help users choose the right model
- **Meeting Detection Toggle**: New setting to enable/disable automatic meeting detection
- **Dependabot**: Automated weekly npm dependency updates via Dependabot
- **CodeQL Static Analysis**: GitHub Actions workflow for automated security scanning
- **Zod Dependency**: Added Zod for input validation and sanitization

### Changed

- **Multi-Monitor Floating Icon**: The dictation floating icon now appears on the monitor where the cursor is, instead of always on the primary display
- **Persistent Panel Position**: Panel start position now persists across app restarts
- **Compact Hotkey Tooltip**: Overlay tooltip uses compact modifier symbols (e.g., ⌘⇧K instead of Cmd+Shift+K), wraps for long combos, and aligns to window edge based on panel position
- **Cross-Window Settings Sync**: Settings changes now sync across all open windows in real time
- **Agent Chat Title**: Renamed agent mode window title from "Agent Mode" to "Agent Chat"
- **Windows Model Preservation**: Local LLM models are now preserved during Windows app updates instead of being deleted

### Fixed

- **Meeting Hotkey Overwrite**: Fixed meeting hotkey accidentally overwriting the dictation hotkey on save
- **Meeting Snap Timing (macOS)**: Fixed meeting mode snap timing on macOS causing incorrect window positioning
- **Meeting Detection False Positives**: Reduced false-positive meeting detection notifications
- **Hotkey Tooltip Display**: Fixed hotkey tooltip not updating after changing the hotkey in settings
- **Silence Detection Threshold**: Lowered silence detection threshold to avoid rejecting valid speech that was previously considered too quiet (#411)

## [1.6.3] - 2026-03-12

### Changed

- **System Audio Permission Clarity**: Renamed "Screen Recording" to "System Audio" across all permission prompts, onboarding, and settings — makes it clear that OpenWhispr captures other participants' audio, not your screen
- **Improved Permission Copy**: Microphone permission now reads "Captures your voice for transcription"; System Audio reads "Captures other participants' audio from calls and meetings. We never record your screen."
- **Electron 39**: Upgraded from Electron 36 to 39, which uses the CoreAudio Tap API by default on macOS 14.2+ — eliminates the purple "screen recording" indicator, the "Your screen is being observed" lock screen message, and the misleading "Screen & System Audio Recording" permission prompt. Users now see "System Audio Recording Only" instead
- **NSAudioCaptureUsageDescription**: Added the new macOS 14.2+ audio capture usage description to Info.plist, enabling the separate system audio permission dialog
- **better-sqlite3 12**: Upgraded from v11 to v12 for Electron 39 V8 compatibility
- **Localized in all 10 languages**: All permission copy changes translated across en, pt, de, es, fr, it, ru, ja, zh-CN, zh-TW

### Added

- **Hyprland Wayland Support**: Native global shortcut support for Hyprland using `hyprctl` keybindings + D-Bus, matching the existing GNOME Wayland approach (#416)

### Fixed

- **Soft Voice Recognition**: Enabled Auto Gain Control (AGC) for dictation microphone input to automatically boost quiet speech — previously disabled, now matches meeting mode behavior
- **OpenAI Realtime VAD Sensitivity**: Lowered voice activity detection threshold from 0.5 to 0.3 (both client and API) so soft-spoken audio is no longer missed
- **Speech Onset Clipping**: Increased VAD prefix padding from 300ms to 500ms to capture the quiet beginning of soft speech that was previously cut off
- **Wayland Clipboard Paste**: Fixed `wl-copy` failing silently due to 1ms `spawnSync` timeout killing the fork before it completed — increased to 50ms (#416)
- **Streaming Media Resume**: Fixed media staying paused after recording silence with "Pause media on dictation" enabled — streaming path now fires the completion callback even when no speech is detected (#429)

## [1.6.2] - 2026-03-11

### Added

- **System Audio for Notes**: Mix system audio (via getDisplayMedia loopback) with microphone input for note recordings, enabling capture of meeting audio, YouTube lectures, and other system sounds
- **Event-Driven Meeting Detection**: Replaced polling-based meeting detection with native OS event APIs (CoreAudio on macOS, WASAPI on Windows, pactl on Linux) — reduces background CPU from 5–9% to near-zero (#404)
- **Notes Onboarding**: Added screen recording permission step to the notes onboarding wizard (macOS) so users can grant permission before their first recording

### Changed

- **Auto-Enable System Audio**: System audio is now automatically enabled when screen recording permission is granted — removed the separate toggle button for a simpler recording experience
- **Deferred Transcript Display**: Recording transcript is no longer shown live during notes dictation; it appears after recording stops, matching the meeting notes flow for a cleaner experience

### Fixed

- **Windows Hotkey Stability**: Track modifier state in native keyboard hook so modifier-only shortcuts (e.g. Control+Super) are detected reliably on Windows 11; keep floating recorder interactive; prefer compiling current key-listener source over downloaded binaries
- **macOS Accessibility Permission Prompt**: Detect missing accessibility trust after startup and notify users with auto-opened Privacy settings and toast guidance — fixes silent Globe key failures on fresh installs
- **Realtime Streaming Warmup**: Fix warmup gating so initial audio is no longer silently dropped; skip redundant session config in cloud mode; handle empty-buffer commit on disconnect gracefully
- **Custom Dictionary Prompt Truncation**: Truncate custom dictionary to respect Groq's 896-char limit, preventing 400 errors on large dictionaries (#405)
- **Parakeet bzip2 on Windows 10**: Add JS fallback for bzip2 extraction when native tar fails (#406)
- **Business Plan Past-Due Check**: Include business plan in past-due subscription check

### Removed

- Removed the Monitor toggle button from the dictation widget (system audio mode is now automatic)

## [1.6.1] - 2026-03-08

### Added

- **WebSocket Streaming for BYOK Dictation**: OpenAI Realtime API streaming now works for standard dictation mode (not just meetings), enabling real-time transcription for Bring Your Own Key users
- **Unified Streaming Path**: Extended OpenAI Realtime WebSocket streaming to normal dictation, sharing the same streaming infrastructure as meeting transcription

### Fixed

- **Transcript Loss on Disconnect**: Commit audio buffer before closing WebSocket and wait for final transcript before closing, preventing lost transcriptions during disconnects
- **Dictation IPC Callbacks**: Send plain strings from streaming IPC callbacks instead of objects, fixing downstream consumers
- **Accessibility Permission Detection (macOS)**: Fix onboarding flow not detecting macOS accessibility permission correctly (#394)
- **Custom Cloud Provider Classification**: Treat Custom Cloud endpoints as self-hosted rather than third-party (#384)
- **Blocking `execSync` in Meeting Detection**: Replaced synchronous process detection with async alternative to prevent UI freezes on Windows
- **BYOK Onboarding Override**: Guard BYOK override for signed-in users and fix missing deps during onboarding (#397)
- **Windows Media Pause Toggle**: Check audio state before sending media key on Windows (#402)
- **Linux Wayland Portal Permissions**: Set desktop name on Linux for Wayland portal permissions (#389)
- **Chrome Sandbox Permissions (Linux)**: Set SUID bit on chrome-sandbox during deb/rpm install

### Changed

- Eliminated duplication and fixed style inconsistencies in dictation streaming helpers
- Cleaned up meeting detection code after the Windows input fix

## [1.6.0] - 2026-03-06

### Added

- **Agent Mode**: Glassmorphism chat overlay with real-time AI streaming — resizable window (8 edge/corner handles), dedicated hotkey, conversation history stored in SQLite, customizable system prompt, and support for all cloud/local AI providers
- **Google Calendar Integration**: Connect multiple Google accounts via OAuth 2.0 (PKCE), view upcoming meetings in the sidebar, and receive notifications when meetings are detected
- **Meeting Recording & Live Transcription**: Automatic meeting detection via process monitoring (Zoom, Teams, FaceTime) and sustained audio activity, with live transcription powered by OpenAI Realtime API over WebSocket
- **Cloud Notes with Sync**: Local-first note storage with FTS5 full-text search, folder organization, cloud sync, and semantic search — all notes are instantly searchable across title, content, and enhanced content
- **Audio Retention & Retry**: Transcription audio is now saved locally with configurable retention (default 30 days), enabling playback from history and one-click retry of failed transcriptions through the full pipeline
- **Cmd+K Command Search**: Global command palette to search across notes, transcripts, and folders with real-time results, keyboard navigation, and type-grouped display
- **Auto-Pause Media Playback**: Automatically pauses media (Spotify, Apple Music, etc.) during dictation and resumes afterward — uses MediaRemote framework on macOS, GSMTC on Windows, and MPRIS2 on Linux
- **Screen Recording Permission Flow (macOS)**: Optional onboarding step and in-app prompts for screen recording permission, required for meeting audio capture on macOS
- **Configurable Recorder Position**: Choose where the voice recorder panel appears on screen (top, bottom, center)
- **Auto-Paste Toggle**: New toggle in clipboard settings to enable/disable automatic pasting after transcription
- **Prompt Architecture Overhaul**: Centralized prompt definitions in `src/config/prompts.ts` with customizable agent system prompts
- **Dynamic Agent Window**: Agent overlay starts at full screen height with drag-to-resize support, persisted window bounds across sessions
- **Save Failed Transcriptions**: Failed transcriptions are now saved with their audio for later retry instead of being lost
- **Cloud Backup Toggle**: Unified cloud backup into a single toggle for simpler settings

### Changed

- **Removed Input Monitoring Requirement (macOS)**: Replaced CGEvent tap with NSEvent monitor for Globe/Fn key detection, eliminating the need for Input Monitoring privacy permission
- **Unified Screen Recording Permission UX**: Consolidated screen recording permission prompts across onboarding, meetings, and integrations into a consistent experience

### Fixed

- **Agent Panel Readability**: Made agent panel fully opaque for better text readability
- **Local Model Streaming**: Fixed local model support in agent streaming and resolved Metal OOM crash on macOS
- **Mic Auto-Gain**: Enabled microphone auto-gain and skip silent system audio chunks during meeting recording
- **Meeting Audio**: Fixed simultaneous system and mic audio capture for meetings
- **KDE Wayland Paste**: Fixed portal exit code 0 with no token being treated as success on KDE Wayland
- **Meeting Detection**: Suppressed false meeting detection when no active calendar meeting exists
- **OpenAI Realtime Session**: Fixed session configuration timing — now sends config after session created event with pcm16 format and VAD
- **Agent Hotkey Persistence**: Agent hotkey now properly persists to `.env` file across restarts
- **Sidebar Height**: Fixed sidebar not extending full window height
- **Empty Transcription Handling**: Silent return on empty transcription instead of pasting fallback string
- **Command Search Styling**: Fixed input styling, note type icons, sidebar spacing, and added deleted_at column support
- **Onboarding Accessibility UX**: Show device name in mic settings and improve accessibility permission guidance
- **Orphaned Trial Note**: Removed orphaned trialNote reference from free plan pricing
- **Portal-Based Tooltips**: Fixed tooltip positioning and replaced download action with reveal-in-folder
- **State-Aware Media Pause**: Don't unpause media that was already paused before dictation started
- **WebSocket Audio Buffering**: Parallelized WebSocket connection and audio capture, buffer early audio to prevent data loss at meeting start
- **Video Track Loopback**: Keep video tracks alive for loopback audio capture, remove invalid dispose call

## [1.5.5] - 2026-03-01

### Added

- **Mode-Aware File Size Validation**: Upload UI now enforces file size limits per transcription mode — local is unlimited, BYOK and Cloud free are capped at 25 MB, Cloud pro at 500 MB — with contextual messaging and CTA buttons (Create Account, Upgrade, Switch to Cloud)
- **Large File Chunking**: Files over 25 MB are automatically split via FFmpeg and transcribed in parallel with per-chunk progress reporting
- **Gemma 3 Local Models**: Added Gemma 3 (1B, 4B, 12B, 27B) to the local model registry with provider icon
- **Groq Model Updates**: Added new Groq models and removed deprecated ones (Maverick, Kimi K2 Instruct)
- **Notes Editor Formatting Shortcuts**: Cmd+B (bold), Cmd+I (italic), Cmd+E (code) keyboard shortcuts in the notes editor
- **Linux Wayland Paste Improvements**: Added ydotool support and improved wl-copy reliability for Wayland paste
- **Granular Build Scripts**: Added individual build target scripts for more flexible CI/CD

### Fixed

- **Fn/Globe Hotkey**: Fn key now correctly treated as equivalent to Globe key on macOS
- **GPU Activation**: Fixed GPU activation flow and Vulkan fallback behavior
- **Groq i18n**: Updated Groq model descriptions and added missing translations across all locales

## [1.5.4] - 2026-02-25

### Added

- **Auto-Learn Correction Monitoring**: Detects user edits after paste and automatically updates the custom dictionary with learned corrections; native text monitor binaries for macOS (AXObserver with PID-based AX targeting), Windows, and Linux (with download-first strategy and CI workflow for prebuilt binaries); undo button on auto-learned dictionary toast; dictionary settings UI with translations across all locales
- **Config-Driven STT Routing**: STT mode (batch vs streaming) now driven by `/api/stt-config` per context (dictation vs notes); streaming provider adapter map supports Deepgram and AssemblyAI, replacing hardcoded Deepgram IPC calls with a generic interface
- **Live Toggle in Notes**: "Live" toggle in NoteEditor lets users override between streaming and batch transcription for notes

### Fixed

- **STT Metadata Forwarding**: Forward complete STT metadata (`sttWordCount`, `sttLanguage`, actual Deepgram model, audio bytes, `stt_processing_ms`) and client end-to-end latency (`client_total_ms`) to API logging
- **BYOK Transcription Logging**: Fixed BYOK reasoning incorrectly suppressing transcribe logs

## [1.5.3] - 2026-02-24

### Added

- **Unified GPU Banners**: Replaced dual CUDA/Vulkan banners on the home screen with a single GPU acceleration banner; added GPU banners to Transcription Settings and AI Text Enhancement Settings
- **GpuStatusBadge Redesign**: Auto-retry flow (download → activating → GPU active) with 15s timeout, replacing confusing "CPU Only" and "Re-detect GPU" states; swapped hardcoded hex colors for `bg-success`/`bg-warning` design tokens
- **Streaming Usage Tracking**: Wired up the previously-uncalled `/api/streaming-usage` endpoint so Deepgram streaming transcriptions report word counts to the server
- **Cloud API Telemetry**: Forward STT metadata (`sttProvider`, `sttModel`, processing time, audio duration/size/format) and `clientVersion`/`clientType`/`appVersion` to all cloud API requests
- **Internationalization**: Added 15 missing i18n keys (`app.mic.*`, `app.commandMenu.*`, `app.toasts.*`, `app.oauth.*`, `notes.enhance.title`) across all 10 locale files

### Fixed

- **Windows Blank Screen**: Fixed blank screen on return from sleep/minimize by adding `render-process-gone` handler, `isCrashed()` health checks on show/tray/second-instance paths, `backgroundColor` and `backgroundThrottling` to window config, and `disable-gpu-compositing` for win32
- **IPC Echo Loop**: Broke infinite IPC bounce in floating icon auto-hide toggle by guarding the setter with an early return when the value hasn't changed
- **GPU Banner Navigation**: GPU banner "Enable GPU" button now navigates to the correct `"intelligence"` settings section instead of invalid `"reasoning"` ID
- **AI CTA Deep Link**: Replaced legacy `"aiModels"` alias with canonical `"intelligence"` section ID in the AI enhancement CTA button
- **Custom Endpoint Routing** (#311): Moved `reasoningProvider === "custom"` check to the top of `getModelProvider()` so custom endpoint models are never misrouted through built-in providers; custom models now show a neutral Globe icon
- **KDE Wayland Terminal Detection**: Detect Konsole via `kdotool` (fast path) or KWin `supportInformation` via `qdbus` (zero-install fallback) so terminals receive `Ctrl+Shift+V` instead of `Ctrl+V`
- **RAM Leak on Provider Switch**: Whisper, Parakeet, and llama-server processes now stop when switching to cloud providers, freeing loaded models from RAM
- **Streaming Usage Session Refresh**: Wrapped `cloudStreamingUsage` in `withSessionRefresh` so expired sessions auto-refresh instead of silently dropping word counts
- **Duplicate Transcription Logs**: Skip telemetry logging in streaming-usage and transcribe endpoints when reasoning is enabled (the `/api/reason` endpoint already creates the combined row)
- **Usage Cache Invalidation**: `useUsage` hook now listens for `usage-changed` events to invalidate its cache and refetch immediately after transcription
- **macOS Binary Architecture**: Added Mach-O header verification to globe-listener and fast-paste build scripts; force rebuild when architecture-specific hash file is missing; runtime architecture check before spawning binary
- **Globe Key Listener Resilience**: Auto-restart globe key listener on unexpected exit code 0 (sleep/wake invalidation); reset restart counter after sustained uptime; only treat "Failed to create event tap" as fatal
- **Parakeet Long Recordings**: Lowered max segment duration from 30s to 15s for more reliable chunked transcription; downgraded reasoning failure log from error to warn

## [1.5.2] - 2026-02-24

### Fixed

- **Reasoning Output**: Resolved empty output for Qwen3/GPT-OSS models by raising local inference minimum tokens from 100 to 512; fixed custom endpoint models misrouting by checking `reasoningProvider` setting before name heuristics
- **Google OAuth**: Added `newUserCallbackURL` to desktop Google OAuth flow for proper new user registration
- **Linux KDE Taskbar**: Prevented dictation panel from appearing in KDE taskbar
- **Intel Mac CI Builds**: Fixed binary architecture mismatch by installing x64 ffmpeg-static binary and preventing prebuild hooks from deleting x64 binaries on arm64 CI runners (#196)

## [1.5.1] - 2026-02-23

### Added

- **GPU-Accelerated Local Inference**: Vulkan (Windows/Linux) and Metal (macOS) support for llama-server with automatic CPU fallback and GPU status badge in the reasoning model selector
- **CUDA GPU Acceleration for Whisper**: NVIDIA GPU acceleration for local Whisper transcription with automatic GPU detection, upgrade banner for existing users, and shared download progress UI
- **On-Demand Vulkan Download**: Vulkan llama-server binary downloads on-demand when the user opts in, saving 40-46MB from the app installer

### Changed

- **Vulkan Llama-Server Architecture**: Switched from bundling the Vulkan binary to on-demand download into userData, mirroring the Whisper CUDA download pattern

### Fixed

- **macOS Paste Failure**: Replaced osascript-based accessibility check with Electron's native `isTrustedAccessibilityClient()` and fixed focus transfer using hide()+showInactive() instead of blur() on NSPanel (#313)
- **Windows Sherpa-onnx Extraction**: Fixed tar extraction failing on Windows due to GNU tar interpreting drive letter colons as remote host separators — now uses relative paths (#284)
- **macOS Auto-Update Architecture**: Detect Rosetta translation via `sysctl.proc_translated` so Apple Silicon users stuck on an x64 build from older releases self-heal to the native arm64 build on next update

## [1.5.0] - 2026-02-23

### Added

- **Notes System**: Full-featured note-taking built into the control panel
  - Create, edit, and organize notes with a rich Markdown editor
  - Organize notes into custom folders with a default Personal folder
  - Upload audio files for transcription directly into notes
  - Real-time dictation widget for transcribing directly into a note
  - Drag-and-drop to reorder notes and move between folders
  - Guided onboarding flow for first-time notes users
- **AI Actions on Notes**: Apply AI-powered actions to note content
  - Action picker with customizable processing prompts
  - Action manager dialog for creating and editing action templates
  - Processing overlay with live progress feedback
- **Sidebar Navigation**: Redesigned control panel with persistent sidebar
  - New `ControlPanelSidebar` replaces the old tab-based layout
  - Dedicated views for History, Notes, Dictionary, and Settings
  - Collapsible sidebar for more content space
- **Referral Program**: Invite friends to earn free Pro months
  - Referral dashboard with invite tracking and status badges
  - Email invitation flow
  - Animated spectrogram share card with unique referral code
- **New AI Models**: Added Claude 4.6 (Opus), Gemini 3 Flash, and Gemini 3.1 Pro to the model registry
- **Settings Store**: Migrated settings state management to Zustand store for better performance and shared access across components
- **Note Store & Action Store**: New Zustand stores for notes and AI action state

### Changed

- **Control Panel Architecture**: Extracted History, Dictionary, and Settings into standalone views, reducing ControlPanel complexity
- **Settings Refactor**: Extracted bulk of `useSettings` hook logic into `settingsStore.ts` for cleaner separation of concerns
- **UI Polish**: Updated numerous components with improved dark mode support, consistent spacing, and refined typography
- **Locale Updates**: Extended all 10 language files with notes, referral, and sidebar translation keys

### Fixed

- **macOS Auto-Update Architecture**: Detect Rosetta translation via `sysctl.proc_translated` so Apple Silicon users stuck on an x64 build from older releases self-heal to the native arm64 build on next update
- **Linux GTK Crash**: Force GTK3 on Linux startup to avoid GTK symbol crash on systems with GTK4 installed (#291)
- **CI Pipeline**: Added Windows paste binary and key listener download steps to the build workflow (#298)
- **Buy Me a Coffee**: Updated funding link username

## [1.4.11] - 2026-02-13

### Added

- **Japanese Locale**: Full Japanese UI and prompt translations
- **Windows Paste Terminal Detection**: Added kitty to the Windows fast paste binary's terminal class list

### Changed

- **Windows Push-to-Talk Refactor**: Moved PTT state management (hold timing, recording tracking, cooldown) from main process into `windowManager` for cleaner separation and consistency with macOS PTT patterns
- **Audio Recording Reentrancy Guards**: Added lock refs to `useAudioRecording` start/stop to prevent concurrent calls from rapid key presses
- **Synchronous Activation Mode**: `getActivationMode()` is now synchronous (reads from cache), removing unnecessary async overhead in all PTT and hotkey handlers
- **Default Agent Name**: Set default agent name to OpenWhispr

### Fixed

- **Hide vs Minimize**: Dictation panel now consistently hides (rather than minimizing on Windows/Linux) for uniform cross-platform behavior
- **Minimized Window Restore**: Dictation panel restores from minimized state before showing, preventing invisible panel on Windows

## [1.4.10] - 2026-02-13

### Added

- **Deepgram Streaming Liveness Check**: Detects unresponsive warm connections within 2.5s and transparently reconnects with audio replay
- **Batch Transcription Fallback**: If streaming produces no text, automatically falls back to batch transcription via OpenWhispr Cloud
- **Full Locale Codes**: Pass full locale codes (e.g. en-US, zh-CN) to Deepgram instead of stripping to base codes, preserving dialect precision

### Fixed

- **Deepgram Token Expiry**: Fixed token expiry clock resetting on every re-warm cycle, which prevented detection of expired tokens and caused persistent 401 errors
- **Deepgram 401 Recovery**: Invalidate cached tokens on authentication failures so subsequent attempts fetch fresh tokens instead of retrying stale ones

## [1.4.9] - 2026-02-12

### Fixed

- **Deepgram Nova-3 Language Fallback**: Automatically fall back to Nova-2 for languages not yet supported by Nova-3 (e.g., Chinese, Thai), preventing 400 Bad Request errors. Also switches from `keyterm` to `keywords` parameter when using Nova-2.

## [1.4.8] - 2026-02-12

### Added

- **Referral Program**: Invite friends to earn free Pro months with referral dashboard, email invitations, invite tracking with status badges, and animated spectrogram share card with unique referral code
- **Notes System**: Added sidebar navigation with notes system and dictionary view for organizing transcriptions
- **Folder Organization**: Notes can be organized into custom folders with a default Personal folder, folder management UI, and folder-aware note filtering. Upload flow now includes folder selection
- **Internationalization v1**: Full desktop localization across auth, settings, hooks, and UI with centralized renderer locale resources (#258)
- **Chinese Language Split**: Split Chinese into Simplified (zh-CN) and Traditional (zh-TW) with tailored AI instructions and one-time migration for existing users (#267)
- **Russian Interface Language**: Added Russian to interface language options
- **Deepgram Token Refresh & Keyterms**: Proactive token rotation for warm connections before expiry and keyterms pass-through for improved transcription accuracy

### Fixed

- **macOS Non-English Keyboard Paste**: Fixed paste not working on non-English keyboard layouts (Russian, Ukrainian, etc.) by using physical key code instead of character-based keystroke in AppleScript fallback
- **Whisper Language Auto-Detection**: Pass `--language auto` to whisper.cpp explicitly so non-English audio isn't forced to English (#260)
- **Model Download Pipeline**: Inline redirect handling, deferred write stream creation, indeterminate progress bar for unknown sizes, and Parakeet ONNX file validation after extraction
- **Sherpa-onnx Shared Libraries**: Always overwrite shared libraries during download to prevent stale architecture-mismatched binaries, with `--force` support
- **Chinese Translation Fixes**: Minor translation corrections for Chinese interface strings
- **Neon Auth Build Config**: Fixed auth build configuration

## [1.4.7] - 2026-02-11

### Added

- **Deepgram Streaming Transcription**: Migrated real-time streaming transcription from AssemblyAI to Deepgram for improved reliability and accuracy (#249)

### Fixed

- **BYOK After Upgrade**: Prefer localStorage API keys over process.env so Bring Your Own Key mode works correctly after upgrading (#263)
- **PTT Double-Fire Prevention**: Applied post-stop cooldown and press-identity checks to both macOS and Windows push-to-talk handlers
- **Archive Extraction Retry**: Reuse existing archive on extraction retry with improved error handling
- **Email Verification Polling**: Pass email param in verification polling and stop on 401 responses
- **Auth Build Bundling**: Added @neondatabase/auth packages to rollup externals for correct production bundling (#256)
- **Neon Auth Build Config**: Fixed Vite build configuration for Neon Auth packages (#266)

### Changed

- **Build System**: Bumped Node version in build files

## [1.4.6] - 2026-02-10

### Added

- **Robust Model Downloads**: Hardened download pipeline with stall detection, disk space checks, and file validation for more reliable model installs
- **Prompt Handling Improvements**: Improved agent name resolution, prompt studio enhancements, and smarter prompt context assembly
- **Past-Due Subscription Handling**: Users with past-due subscriptions now see clear messaging and recovery options

### Fixed

- **Parakeet Long Audio**: Fixed empty transcriptions for long audio by segmenting input before sending to Parakeet
- **Plus-Addressed Emails**: Reject plus-addressed emails (e.g., user+tag@example.com) during authentication
- **Double-Click Prevention**: Prevent duplicate requests when double-clicking checkout and billing buttons
- **Auth Initialization Race**: Await init-user before completing auth flow and fix missing user dependency

### Changed

- **Startup Performance**: Preload lazy chunks during auth initialization for faster page transitions
- **Code Cleanup**: Removed excess comments and simplified window management logic

## [1.4.5] - 2026-02-09

### Added

- **Dictation Sound Effects Toggle**: New setting to enable/disable dictation audio cues with refined tones (warmer, softer frequencies, gentler attack, distinct start/stop)
- **Toast Notification Redesign**: Redesigned toast notifications as dark HUD surfaces for a more polished look
- **Floating Icon Auto-Hide**: New setting to auto-hide the floating dictation icon
- **Loading Screen Redesign**: Branded loading screen with logo and spinner
- **Discord Support Link**: Added Discord link to the support menu
- **Auth-Aware Routing**: Returning signed-out users now see a re-authentication screen instead of a broken state

### Fixed

- **Dropdown Dark Mode**: Fixed dropdown styling in dark mode
- **Toast Dark Mode**: Fixed toast colouring in dark mode
- **Globe Key Persistence**: Globe key now persists to .env and dictation key syncs to localStorage
- **Globe Listener Cross-Compilation**: Cross-compiled globe listener for x64

### Changed

- **Startup Performance**: Deferred non-critical manager initialization after window creation, lazy-loaded ControlPanel/OnboardingFlow/SettingsModal, converted env file writes to async, extracted SettingsProvider context, and split Radix/lucide into separate vendor chunks
- **Scrollbar Styling**: Subtle transparent-track scrollbar with thinner floating thumb

## [1.4.4] - 2026-02-08

### Fixed

- **AI Enhancement CTA Persistence**: Dismissing the "Enable AI Enhancement" banner now persists to localStorage so it stays hidden across sessions

### Changed

- **Code Cleanup**: Removed excess comments and section dividers in ControlPanel

## [1.4.3] - 2026-02-08

### Added

- **Mistral Voxtral Transcription**: Added Mistral as a cloud transcription provider with Voxtral Mini model and custom dictionary support via context_bias
- **TypeScript Compilation**: Added TypeScript as an explicit dev dependency with project-level `tsconfig.json`

### Fixed

- **Linux Wayland Clipboard**: Persistent clipboard ownership on Wayland so Ctrl+V works reliably after transcription
- **Linux Window Flickering**: Fixed transparent window flickering on Wayland and X11 compositors
- **Windows Modifier-Only Hotkeys**: Support modifier-only hotkeys on Windows via native keyboard hook
- **Update Installation**: Resolved quitAndInstall hang by removing close listeners that block window shutdown during updates
- **Custom System Prompts**: Pass custom system prompt to local and Anthropic BYOK reasoning
- **Audio Cue Audibility**: Improved dictation start/stop audio cue volume
- **Language Selector**: Fixed dropdown positioning and sizing inside settings modal
- **Type Safety**: Tightened Electron IPC callback return types, model picker styles, toast variant types, and event handler signatures across the codebase

### Changed

- **Code Cleanup**: Removed excess comments, section dividers, and redundant JSDoc across components, hooks, and utilities

## [1.4.2] - 2026-02-07

### Fixed

- **AssemblyAI Streaming Reliability**: Fixed real-time WebSocket going silent after idle periods by adding keep-alive pings, readyState validation, re-warm recovery, and connection death handling

## [1.4.1] - 2026-02-07

### Added

- **Runtime .env Configuration**: Environment variables now reload at runtime without requiring app restart
- **Settings Retention on Pro**: Pro subscribers retain their settings when managing their subscription

### Fixed

- **macOS Microphone Permission**: Resolved hardened-runtime mic permission prompt by routing through main-process IPC and unifying API key cache invalidation with event-based AudioManager sync
- **AudioWorklet ASAR Loading**: Inlined AudioWorklet as blob URL to fix module loading failure in packaged ASAR builds
- **Google OAuth Flow**: OAuth now opens in the system browser with deep link callback instead of navigating the Electron window
- **Auth Security Hardening**: Safe JSON parsing, guarded URL constructor, and fixed error information leaks in auth code
- **Deep Link Focus**: Control panel now correctly receives focus when opened via deep link
- **Neon Auth Electron Compatibility**: Routed auth flows through API proxy and fixed Origin header rejection for desktop app
- **Billing Error Visibility**: Checkout and billing errors now surface as toast notifications instead of failing silently
- **Hotkey Persistence**: Added file-based hotkey storage for reliable startup persistence (#181)
- **Email Verification**: Disabled Neon Auth email verification step for smoother onboarding

### Changed

- **Build Optimization**: Binary dependencies are now cached during build for faster CI
- **UI Polish**: Fixed scrollbar styling, provider button styling, and voice recorder icon fill

## [1.4.0] - 2026-02-06

### Added

- **OpenWhispr Cloud**: Cloud-native transcription service — sign in and transcribe without managing API keys
  - Google OAuth and email/password authentication via Neon Auth
  - Email verification flow with polling and resend support
  - Password reset via email magic links
- **Subscription & Billing**: Free and Pro plans with Stripe-powered payments
  - Free plan with rolling weekly word limits (2,000 words/week)
  - Pro plan with unlimited transcriptions
  - 7-day free trial for new accounts with countdown display
  - In-app upgrade prompts when approaching or reaching usage limits
  - Stripe billing portal access for Pro subscribers
- **Usage Tracking**: Real-time usage display with progress bar, color-coded thresholds, and next billing date
- **Account Section in Settings**: Profile display, plan status badge, usage bar, billing management, and sign out
- **Upgrade Prompt Dialog**: When usage limit is reached, offers three paths — upgrade to Pro, bring your own key, or switch to local
- **Cancel Processing Button**: Cancel ongoing transcription processing mid-flight
- **Dynamic Window Resizing**: Window automatically resizes based on command menu and toast visibility
- **Dark Mode Icon Inversion**: Monochrome provider icons now automatically invert in dark mode for better visibility

### Changed

- **Onboarding Redesign**: Auth-first onboarding flow
  - Signed-in users get a streamlined 3-step flow (Welcome → Setup → Activation)
  - Non-signed-in users get a 4-step flow with transcription mode selection
  - Permissions merged into Setup step for signed-in users
- **Transcription Mode Architecture**: Unified mode selection across OpenWhispr Cloud, Bring Your Own Key (BYOK), and Local
  - Signed-in users default to OpenWhispr Cloud
  - Non-signed-in users choose between BYOK and Local
- **Design System Overhaul**: Complete refactor of styling to use design tokens throughout the codebase
  - Button component now uses `text-foreground`, `bg-muted`, `border-border` instead of hardcoded hex values
  - Removed hardcoded classes and inline styles across components
  - Improved button and badge consistency
- **Settings UI Redesign**: Overhauled all settings pages with unified panel system, redesigned sidebar, and extracted permissions section
- **Dark Mode Polish**: Premium button styling, glass morphism toasts, and streamlined visuals
- **App Channel Isolation**: Development, staging, and production channels now use isolated user data directories

### Fixed

- **Light Mode UI Visibility**: Fixed multiple UI elements that were invisible or hard to see in light mode:
  - Settings gear icon in permission cards now uses `text-foreground`
  - Troubleshoot button uses proper foreground color
  - Reset button in developer settings now correctly shows destructive color
  - Settings and Help icons in the toolbar are now properly visible
  - Check for Updates button now renders correctly in light mode
- **Provider Tab Flashing**: Resolved TranscriptionModelPicker tab flashing by extracting ModeToggle component and syncing internal state with props
- **Local Reasoning Model Persistence**: Fixed local reasoning model selection not persisting correctly
- **Parakeet Model Status**: Added dedicated IPC channel for Parakeet model status checks
- **Groq Qwen3 Models**: Removed thinking tokens from Qwen3 models on Groq provider
- **OAuth Session Grace Period**: Automatic session refresh with exponential backoff retry during initial OAuth establishment

## [1.3.3] - 2026-01-28

### Added

- **ONNX Warm-up Inference**: Parakeet server now runs warm-up inference on start to eliminate first-request latency from JIT compilation
- **Startup Preferences Sync**: Renderer startup preferences are now synced to `.env` for server pre-warming on restart

### Changed

- **macOS Tray Behavior**: Hide to tray on macOS for consistent cross-platform behavior

### Fixed

- **macOS Launch Crash**: Added `disable-library-validation` entitlement to resolve macOS launch crash (#120)
- **Reasoning Model Default**: Fixed `useReasoningModel` not correctly defaulting to enabled by persisting useLocalStorage defaults and aligning direct reads
- **Windows Non-ASCII Usernames**: Resolved whisper-server crash on Windows with non-ASCII usernames by pre-converting audio to WAV and routing temp files through ASCII-safe directory
- **Windows Paths with Spaces**: Fixed temp directory fallback to also detect paths with spaces on Windows

## [1.3.2] - 2026-01-27

### Changed

- **Linux Paste Tools**: Prefer xdotool over ydotool for better compatibility

### Fixed

- **Windows Zip Extraction**: Use tar instead of PowerShell Expand-Archive for zip extraction on Windows to avoid issues with special characters

## [1.3.1] - 2026-01-27

### Changed

- **Download System Refactor**: Consolidated model download logic into shared utilities with resume support, retry logic, abort signals, and improved installing state UI
- **Throttled Progress Display**: Whisper model download progress updates are now throttled for smoother UI

## [1.3.0] - 2026-01-26

### Added

- **NVIDIA Parakeet Support**: Fast local transcription via sherpa-onnx runtime with INT8 quantized models
  - `parakeet-tdt-0.6b-v3`: Multilingual (25 languages), ~680MB
- **Windows Push-to-Talk**: Native Windows key listener with low-level keyboard hook for true push-to-talk functionality
  - Supports compound hotkeys like `Ctrl+Shift+F11` or `CommandOrControl+Space`
  - Prebuilt binary automatically downloaded from GitHub releases
  - Fallback to tap mode if binary unavailable
- **Custom Dictionary**: Improve transcription accuracy for specific words, names, and technical terms
  - Add custom words through Settings → Custom Dictionary
  - Words are passed as hints to Whisper for better recognition
  - Works with both local and cloud transcription
- **GitHub Actions Workflow**: Automated CI workflow to build and release Windows key listener binary
- **Shared Download Utilities**: New `scripts/lib/download-utils.js` module with reusable download, extraction, and GitHub release fetching functions

### Changed

- **Download Scripts Refactored**: All download scripts now use shared utilities for consistency
- **GitHub API Authentication**: Download scripts support `GITHUB_TOKEN` to avoid API rate limits in CI
- **Debug Logging Cleanup**: Extracted common window loading code and cleaned up debug logging

### Fixed

- **GNOME Wayland Hotkey Improvements**: Improved hotkey handling on GNOME Wayland
- **Hotkey Persistence**: Fixed hotkey selection not persisting correctly
- **Custom Endpoint API Keys**: Fixed custom endpoint API keys not persisting to `.env` file
- **Custom Endpoint State**: Fixed custom endpoint using shared state instead of its own
- **Linux Stale Hotkey Registrations**: Clear stale hotkey registrations on startup on Linux
- **Wayland XWayland Paste**: Try xdotool on Wayland when XWayland is available
- **llama-server Libraries**: Bundle llama-server shared libraries and search from extract root for varying archive structures
- **STT/Reasoning Debug Logging**: Added missing debug logging for STT and reasoning pipelines

## [1.2.16] - 2026-01-24

### Fixed

- **App Startup Hang**: Fixed app initialization timing issues with Electron 36+
- **Manager Initialization**: Deferred manager initialization until after `app.whenReady()` to prevent hangs
- **Debug Logger Initialization**: Deferred debugLogger file initialization until `app.whenReady()`
- **Config Bundling**: Fixed missing config files in production builds
- **whisper.cpp Binary Version**: Updated whisper.cpp release names and bumped binary version

## [1.2.15] - 2026-01-22

### Added

- **ydotool Fallback for Linux**: Added ydotool as additional fallback option for clipboard paste operations on Linux systems

### Changed

- **Unified Prompt System**: Refactored to single intelligent prompt system for improved consistency and maintainability
- **whisper.cpp Remote**: Refactored remote whisper.cpp integration for better reliability

## [1.2.14] - 2026-01-22

### Added

- **Troubleshooting Mode**: New debug logging section in settings with toggle for detailed diagnostic logs, log file path display, and direct folder access for easier support
- **Custom Transcription Endpoint**: Support for custom OpenAI-compatible transcription endpoints with configurable base URLs
- **Enhanced Clipboard Debugging**: Detailed clipboard operation logging for diagnosing paste issues across platforms

### Changed

- **API Key Management**: Consolidated and refactored API key persistence with improved .env file handling and recovery mechanisms
- **Local Network Detection**: Refactored URL detection into reusable utility for better code organization
- **Electron Builder**: Updated to latest version for improved build performance

### Fixed

- **Windows/Linux Taskbar**: Prevented dual taskbar entries on Windows and Linux by properly configuring window behavior
- **Single Instance Lock**: Enforced single instance lock with cleaner window state checks
- **Model Provider Consistency**: Removed redundant fallbacks and ensured consistent use of getModelProvider()
- **Cross-env Support**: Fixed Windows compatibility in pack script using cross-env
- **Linux X11 Paste**: Improved paste reliability by capturing target window ID upfront with windowactivate --sync, added xdotool type fallback for terminals
- **Tray Minimize**: Fixed minimize to tray functionality

## [1.2.12] - 2026-01-20

### Added

- **LLM Download Cancellation**: Added ability to cancel in-progress local LLM model downloads with throttled progress updates to prevent UI flashing

### Changed

- **Gemini Model Updates**: Updated Gemini models to latest versions
- **Linux Wayland Improvements**: Improved Wayland paste detection with GNOME-specific handling and XWayland fallback support
- **whisper.cpp CUDA Support**: Updated whisper.cpp download script to include CUDA-enabled binaries

### Fixed

- **Windows Paste Delay**: Adjusted paste delay timing on Windows for more reliable text insertion
- **Blank Audio Prevention**: Fixed issue where blank/silent audio recordings would paste empty text
- **Newline Handling**: Fixed newline formatting issues in transcribed text

## [1.2.11] - 2026-01-18

### Fixed

- **ASAR Path Resolution**: Fixed path resolution issues for bundled resources in packaged builds
- **Update Checker**: Fixed auto-update checker initialization
- **Build Includes**: Ensured services and models are properly included in production builds
- **OS Module Import**: Fixed OS module import ordering

## [1.2.10] - 2026-01-17

### Fixed

- **Streaming Backpressure**: Fixed proper streaming backpressure handling in audio processing
- **Quit and Install**: Fixed update installation on app quit

## [1.2.9] - 2026-01-17

### Fixed

- **Path Resolution**: Improved path resolution for better cross-platform compatibility

## [1.2.8] - 2026-01-16

### Added

- **Microphone Input Selection**: Choose your preferred microphone input device in settings, with built-in mic preference to prevent Bluetooth audio interruptions
- **Push to Talk Mode**: New recording mode option alongside the existing toggle mode
- **Hotkey Listening Mode**: Prevents conflicts when capturing new hotkeys by temporarily disabling the global hotkey
- **Hotkey Fallback System**: Automatic fallback with user notifications when preferred hotkey is unavailable
- **Cross-Platform Accessibility Settings**: Quick access to system accessibility settings on macOS

### Changed

- **Streamlined Onboarding**: Removed redundant "How it Works" section, success dialogs, and manual save buttons for a smoother setup experience
- **Improved Select Styling**: Enhanced dropdown select component appearance

### Fixed

- **FFmpeg Availability Types**: Corrected type definitions and optimized whisper-cpp download process
- **Whisper Models Path**: Fixed model storage path resolution
- **Better Path Resolution**: Improved error handling for file paths
- **Open Mic Settings**: Fixed system settings link for microphone configuration

## [1.2.7] - 2026-01-13

### Added

- **Whisper Server HTTP Mode**: Added persistent whisper-server for faster repeated transcriptions with automatic CLI fallback
- **Pipeline Timing Instrumentation**: Added detailed timing logs for each stage of the transcription pipeline
- **Whisper Server Pre-warming**: Server pre-warms on startup for faster first transcription

### Changed

- **Windows Clipboard**: Reduced clipboard delays for faster text pasting on Windows

### Fixed

- **Windows Update Install**: Simplified Windows update installation by using silent mode and removing redundant before-quit handling
- **Mac Build Workflows**: Fixed CI/CD to run separate workflows for Mac builds
- **Mac DMG Build Race Condition**: Fixed release workflow DMG build failure caused by concurrent arm64/x64 builds mounting same volume
- **Windows Download Script**: Fixed PowerShell Expand-Archive failure with bracket characters in directory names

## [1.2.6] - 2026-01-13

### Changed

- **Settings Layout**: Moved settings navigation to left side on Windows and Linux for improved consistency

### Fixed

- **Linux Whisper Detection**: Fixed issue where Python-based Whisper could be used instead of whisper.cpp on Linux systems

## [1.2.5] - 2026-01-13

### Added

- **Model Validation**: Added validation when deleting or loading Whisper models to ensure model integrity
- **Download Cancellation**: Added ability to cancel in-progress model downloads in whisper pickers
- **Windows Paste Performance**: Added nircmd for faster text pasting on Windows

### Fixed

- **EventEmitter Memory Leak**: Fixed memory leak caused by duplicate listener registration in useUpdater hook across ControlPanel and SettingsPage components
- **FFmpeg Path Resolution**: Fixed FFmpeg path resolution in unpacked ASAR for local whisper.cpp transcription

### Changed

- **UI Cleanup**: Removed redundant UI elements for a cleaner interface

## [1.2.4] - 2026-01-13

### Changed

- **whisper.cpp Packaging**: Moved whisper.cpp binaries from ASAR to extraResources for improved reliability and faster startup

### Fixed

- **Package Lock Sync**: Fixed package-lock.json synchronization with package.json dependencies

## [1.2.3] - 2026-01-13

### Added

- **Extended Hotkey Support**: Added numpad keys, media keys, and additional special keys (Pause, ScrollLock, PrintScreen, NumLock) for hotkey selection
- **Improved Hotkey Error Messages**: Registration failures now include helpful suggestions for alternative hotkeys

### Changed

- **Linux Paste Tools**: Only show paste tools installation prompt on Linux when tools are not available

### Fixed

- **Hotkey Debugging**: Added comprehensive debug logging to hotkey manager for troubleshooting registration issues

## [1.2.2] - 2026-01-13

### Fixed

- **React Version Mismatch**: Fixed blank screen caused by incompatible React and React-DOM versions in package-lock.json

## [1.2.1] - 2026-01-13

### Fixed

- **Blank Screen on Upgrade**: Fixed white screen issue for users upgrading from older versions with different onboarding step counts. The onboarding step index is now properly clamped to valid range.

## [1.2.0] - 2026-01-13

### Added

- **Delete All Whisper Models**: New option to delete all downloaded Whisper models at once
- **Model Deletion Confirmation**: Added confirmation dialog when deleting models in settings

### Changed

- **Migrated to whisper.cpp**: Replaced Python-based Whisper with native whisper.cpp for faster, more reliable transcription
  - No longer requires Python installation
  - WebM-to-WAV audio conversion built-in
  - Significantly improved startup and transcription speed
- **Streamlined Onboarding**: Simplified setup flow with fewer steps now that Python is not required
- **Download Cancellation**: Added ability to cancel in-progress model downloads
- **CI/CD Updates**: Updated build and release workflows

### Fixed

- **IPC Handler**: Fixed broken IPC handler for model operations
- **Logging**: Standardized logging across the application
- **React Hook Dependencies**: Improved React hook dependency arrays for better performance
- **Button Styling**: Fixed button styling consistency across the application

### Removed

- **Python Dependency**: Removed Python requirement and all related installation code
- **whisper_bridge.py**: Removed Python-based Whisper bridge in favor of native whisper.cpp

## [1.1.2] - 2026-01-12

### Added

- **Linux Package Dependencies**: Recommended xdotool, wtype, and python3 packages for Linux users

### Fixed

- **Python Installation Race Condition**: Fixed race condition in Python installation check that could cause installation to fail or hang

## [1.1.1] - 2026-01-12

### Added

- **Cross-Platform Paste Tools Detection**: Onboarding now detects and guides users through installing paste tools on Linux and Windows with auto-grant accessibility

### Changed

- **Qwen Model Compatibility**: Disabled thinking mode for Qwen models on Groq to prevent compatibility issues
- **Model Registry Refactor**: disableThinking flag now uses the centralized model registry
- **Consolidated ColorScheme Types**: Removed redundant default exports and cleaned up inline font styles
- **Provider Icons**: Use static imports for provider icons to fix Vite bundling issues

### Fixed

- **Recording Cancellation**: Restored cancel recording functionality that was accidentally removed
- **Model Downloads**: Implemented atomic downloads with temp file pattern and robust cleanup handling for cross-platform reliability
- **Incomplete Download Prevention**: Model file size validation now prevents incomplete downloads from showing as complete
- **Windows PowerShell Performance**: Optimized paste startup time on Windows

## [1.1.0] - 2026-01-10

### Added

- **Compound Hotkey Support**: Use multi-key combinations like `Cmd+Shift+K` or `Ctrl+Alt+D` for dictation
- **Groq API Integration**: Ultra-fast AI inference with Groq's cloud API
- **Auto-Update UI**: Download progress bars and install button in settings
- **Recording Cancellation**: Cancel an in-progress recording without transcribing
- **Release Notes Viewer**: Markdown-rendered release notes in settings

### Changed

- **Major Hotkey Refactor**: Complete rewrite of hotkey selection with improved reliability and validation
- **Consolidated Model Registry**: Single source of truth for all AI models (`modelRegistryData.json`)
- **Unified Model Picker**: Reusable component for both transcription and reasoning model selection
- **Improved Latency Logging**: Numbered stage logs for recording, transcription, reasoning, and paste timing
- **Reduced Paste Delay**: Lowered from 100ms to 50ms for faster text insertion
- **Code Quality**: Added ESLint, Prettier for JS/TS, and Ruff for Python

### Fixed

- **Windows 11 Compatibility**: Fixed PATH separator, cache directories, and process termination
- **Python Virtual Environment**: Fixed race condition and added Arch Linux venv support
- **Microphone Detection**: Improved onboarding flow for missing inputs with deep-linking to system settings
- **Recording State Alignment**: Recording now aligns to MediaRecorder's actual start/stop events
- **Caching Optimizations**: Cached accessibility, paste tool, and FFmpeg checks to reduce process spawns
- **Window Titles**: Electron window titles now set correctly after page load

## [1.0.15] - 2026-01-05

### Added

- Button to fully quit OpenWhispr processes from the application
- Linux terminal detection with automatic paste key switching (Ctrl+Shift+V for terminals)

### Changed

- Standardized logging on log levels with renderer IPC and `.env` refresh for consistent debug output

### Fixed

- Use `kdotool` for Wayland terminal detection, improving clipboard paste reliability
- Increased delay before restoring clipboard to avoid race conditions during paste operations
- Persist OpenAI key before onboarding test to prevent key loss during setup
- Windows Python discovery now correctly handles output parsing
- Keep FFmpeg debug schema as boolean type
- Fixed OpenWhispr documentation paths
- Windows: Resolved issue #16 with WAV validation, registry-based Python detection, and normalized FFmpeg paths

## [1.0.13] - 2025-12-24

### Added

- Enhanced Linux support with Wayland compatibility, multiple package formats (AppImage, deb, rpm, Flatpak), and native window controls
- Auto-detect existing Python during onboarding and gate the installer with a recheck option
- "Use Existing Python" skip flow to onboarding with confirmation dialog

### Changed

- Reuse audio manager and stabilize dictation toggle callback to fix recording latency
- Add cleanup functions to IPC listeners to prevent memory leaks
- Make Flatpak opt-in for local builds only

### Fixed

- Optimized transcription pipeline with caching, batched reads, and non-blocking operations for improved performance
- Reference error in settings page
- Removed redundant audio listener causing unnecessary processing
- Added IPC listener cleanup to prevent memory leaks
- Performance improvements: removed duplicate useEffect, fixed blur causing re-renders

### CI/CD

- Add caching for Electron and Flatpak downloads
- Add Flatpak runtime installation to workflow
- Add Linux packaging dependencies to GitHub Actions workflow

## [1.0.12] - 2025-11-13

### Added

- Added `scripts/complete-uninstall.sh` plus a new TROUBLESHOOTING guide so you can collect arch diagnostics, clean caches, and reset permissions before reinstalling stubborn builds.
- Control Panel history now auto-refreshes through a shared store and IPC events, so new, deleted, or cleared transcripts sync instantly without a manual refresh.
- Distribution artifacts now include both Apple Silicon and Intel macOS DMG/ZIP outputs, and the README documents Debian/Ubuntu packaging along with optional `xdotool` support.

### Changed

- The onboarding flow now validates dictation hotkeys before letting you continue, remembers whether cloud auth was skipped, and only persists sanitized API keys once supplied.
- History entries normalize timestamps and no longer run the removed legacy text cleanup helper, so the UI shows the exact Whisper output that was saved.

### Fixed

- Local Whisper now finds Python on Windows more reliably by scanning typical install paths, honoring `OPENWHISPR_PYTHON`, and surfacing actionable ENOENT guidance.
- Whisper installs automatically retry pip operations that hit PEP‑668, TOML, or permission errors, sanitizing the output and falling back to `--user` + legacy resolver when needed.

## [1.0.11] - 2025-10-13

### Added

- Settings, onboarding, and the AI model selector now accept OpenAI-compatible custom base URLs for both transcription and reasoning providers, complete with validation and reset helpers.
- Windows now gets full tray behavior: closing the control panel hides it to the tray, left-click reopens it, and the UI adds a native close button.

### Changed

- ReasoningService sends both `input` and `messages` payloads and automatically falls back between `/responses` and `/chat/completions` so older OpenAI-compatible endpoints keep working.

### Fixed

- Successful endpoint detection is cached per base URL, so the app remembers whether to call `/responses` or `/chat/completions` instead of retrying the wrong path forever.
- Custom endpoint fields now enforce HTTPS (with localhost as the lone exception) across the UI and services, preventing API keys from ever leaving over plain HTTP.

## [1.0.10] - 2025-10-07

### Added

- Added a `compile:globe` build step that emits a macOS Globe listener binary into `resources/bin` before every dev, pack, or dist command so the hotkey ships with all builds.

### Fixed

- Globe key failures now raise a macOS dialog, verify the bundled binary is executable, and kill/restart the listener cleanly so the shortcut survives packaging.

## [1.0.9] - 2025-10-07

### Changed

- Simplified the release workflow by removing the bespoke GitHub release job and letting electron-builder upload draft releases directly.

## [1.0.8] - 2025-10-03

### Fixed

- Globe/Fn hotkey reliability improved by showing the dictation panel before toggling, making focus optional, and surfacing listener spawn errors instead of failing silently.

## [1.0.7] - 2025-10-03

### Added

- Settings update controls now show download progress bars, install countdowns, and clearer messaging while fetching or installing new builds.

### Changed

- Auto-update internals now track listeners, cache the last release metadata, and keep auto-download/auto-install disabled until the user explicitly triggers an update, eliminating the previous memory leaks.

### Fixed

- `Install & Restart` now emits `before-quit`, enables `autoInstallOnAppQuit`, logs progress, and calls `quitAndInstall(false, true)` so updates actually apply when quitting or pressing the button.

## [1.0.6] - 2025-09-11

### Added

- **Dictation Panel Command Menu**: Clicking the floating panel reveals quick actions, including a one-click "Hide this for now" option.
- **macOS Globe Key Support**: Added a lightweight Swift listener so the Globe/Fn key can toggle dictation across the system.
- **Globe Key Selection UI**: Settings and onboarding keyboards now include a dedicated Globe key option.
- **Hotkey Validation**: Settings and onboarding now verify shortcut registration immediately, alerting users when a key can’t be bound.
- **Model Cache Cleanup**: Added an in-app command (and installer/uninstaller hooks) to delete all cached Whisper models.
- **Tray Controls**: macOS tray menu gained quick actions to show or hide the dictation panel.

### Changed

- **Dictation Overlay Placement**: Window now anchors to the active workspace's bottom-right corner with a safety margin, preventing it from sliding off-screen on multi-monitor setups.
- **Dictation Overlay Canvas**: Enlarged the floating window so tooltips, menus, and error states render without being clipped while keeping click-through behaviour outside interactive elements.
- **Keyboard UX**: Virtual keyboard hides macOS-exclusive keys on Windows/Linux and standardises hotkey labels.

### Fixed

- **macOS Window Lifecycle**: Ensured the dictation panel keeps the app visible in Dock and Command-Tab while retaining floating behaviour across spaces.
- **Control Panel Stability**: Reworked close/minimize handling so the panel stays interactive when switching apps and reopens cleanly without spawning duplicate windows.
- **Always-On-Top Enforcement**: Centralised the logic that reapplies floating window levels, eliminating redundant timers and focus quirks.
- **Menu Labelling**: macOS application menu items now display the correct OpenWhispr casing instead of "open-whispr".
- **Non-mac Hotkey Guard**: Prevented the mac-only Globe shortcut from being saved on Windows/Linux.

## [1.0.5] - 2025-09-10

### Fixed

- **Build System**: Fixed native module signing conflicts on macOS
  - Added `npmRebuild: true` to force rebuild of native modules during packaging
  - Added `buildDependenciesFromSource: true` to compile native dependencies from source
  - Added `better-sqlite3` to `asarUnpack` array to properly unpack SQLite3 native module
  - Resolves "different Team IDs" error when launching notarized macOS apps
- **CI/CD Pipeline**: Fixed automated release workflow issues
  - Removed automatic version update step from release workflow (version should be set before tagging)
  - Added `contents: write` permission to allow workflow to create GitHub releases
  - Fixes "Resource not accessible by integration" error during releases

### Technical Details

- This is a maintenance release focusing on build reliability and deployment infrastructure
- No feature changes or user-facing functionality updates
- All changes related to packaging, signing, and automated release processes

## [1.0.4] - 2025-09-09

### Added

- **Multi-Provider AI Support**: Integrated three major AI providers for text processing
  - OpenAI: Complete model suite including:
    - GPT-5 Series (Nano/Mini/Full) - Latest generation with deep reasoning
    - GPT-4.1 Series (Nano/Mini/Full) - Enhanced coding, 1M token context, June 2024 knowledge
    - o-series (o3/o3-pro/o4-mini) - Advanced reasoning models with extended thinking time
    - GPT-4o/4o-mini - Multimodal models with vision support
  - Anthropic: Claude Opus 4.1, Sonnet 4, and 3.5 variants for frontier intelligence
  - Google: Gemini 2.5 Pro/Flash/Flash-Lite and 2.0 Flash for advanced processing
- **OpenAI Responses API Integration**: Migrated from Chat Completions to the new Responses API
  - Simplified request format with `input` array instead of `messages`
  - New response parsing for `output` items with typed content
  - Automatic handling of model-specific requirements
  - Better support for GPT-5 and o-series reasoning models
- **Enhanced Reasoning Service**: Complete TypeScript rewrite with provider abstraction
  - Automatic provider detection based on selected model
  - Secure API key caching with TTL
  - Unified retry strategies across all providers
  - Provider-specific token optimization (up to 8192 for Gemini)
- **Comprehensive Debug Logging**: Enhanced reasoning pipeline with stage-by-stage logging
  - Provider selection and routing logs
  - API key retrieval and validation logs
  - Request/response details for all providers
  - Error tracking with full stack traces
- **Improved Settings UI**: Comprehensive API key management for all providers
  - Color-coded provider sections (OpenAI=green, Anthropic=purple, Gemini=blue)
  - Inline API key validation and secure storage
  - Provider-specific model selection with descriptions

### Changed

- **Default AI Model**: Updated from GPT-3.5 Turbo to GPT-4o Mini for cost-efficient multimodal support
- **Model Updates**: Refreshed all AI models to their latest 2025 versions
  - OpenAI: Added GPT-5 family (released August 2025), migrated to Responses API
  - Anthropic: Updated to Claude Opus 4.1 and Sonnet 4, fixed model naming
  - Gemini: Added latest 2.5 series models, increased token limits
- **ReasoningService**: Migrated from JavaScript to TypeScript for better type safety
- **API Endpoint Updates**:
  - OpenAI: Migrated from `/v1/chat/completions` to `/v1/responses`
  - Request format simplified for better performance
  - Response parsing updated for new output structure
- **Model Configuration Improvements**:
  - Fixed Anthropic model names (using hyphens instead of dots)
  - Increased Gemini 2.5 Pro token limits (2000 minimum)
  - Removed temperature parameter for GPT-5 and o-series models
- **Documentation**: Updated CLAUDE.md, README.md with comprehensive provider information

### Fixed

- **API Key Persistence**: All provider keys now properly save to `.env` file
  - Added `saveAllKeysToEnvFile()` method for consistent persistence
  - Keys reload automatically on app restart
  - Fixed Gemini and Anthropic key storage issues
- **CORS Issues**: Anthropic API calls now route through IPC handler
  - Avoids browser CORS restrictions in renderer process
  - Proper error handling in main process
- **Empty Response Handling**: Fixed "No text transcribed" error when AI returns empty
  - Falls back to original text when API returns nothing
  - Properly handles edge cases in response parsing
- **Parameter Compatibility**: Fixed OpenAI API parameter errors
  - GPT-5 models use simplified parameters (no max_tokens)
  - o-series models configured without temperature
  - Older models retain full parameter support

### Technical Improvements

- Added Gemini API integration with proper authentication flow
- Implemented SecureCache utility for API key management
- Enhanced IPC handlers for multi-provider support
- Updated environment manager with Gemini key storage
- Improved error handling with provider-specific messages
- Added comprehensive retry logic with exponential backoff
- Enhanced error messages with detailed logging
- Better fallback strategies for API failures
- Improved response validation and parsing
- Centralized API configuration in constants file
- Unified debugging system across all providers

## [1.0.3] - 2024-12-20

### Added

- **Local AI Models**: Integration with community models for complete privacy
  - Support for Llama, Mistral, and other open-source models
  - Local model management UI with download progress
  - Automatic model validation and testing
- **Enhanced Security**: Improved API key storage and management
  - System keychain integration where available
  - Encrypted localStorage fallback
  - Automatic key rotation support

### Fixed

- Resolved issues with Whisper model downloads on slow connections
- Fixed clipboard pasting reliability on Windows 11
- Improved error messages for better debugging
- Fixed memory leaks in long-running sessions

### Changed

- Optimized audio processing pipeline for 30% faster transcription
- Reduced app bundle size by 15MB through dependency optimization
- Improved startup time by lazy-loading heavy components

## [1.0.2] - 2024-12-19

### Added

- **Automatic Python Installation**: The app now detects and offers to install Python automatically
  - macOS: Uses Homebrew if available, falls back to official installer
  - Windows: Downloads and installs official Python with proper PATH configuration
  - Linux: Uses system package manager (apt, yum, or pacman)
- **Enhanced Developer Experience**:
  - Added MIT LICENSE file
  - Improved documentation for personal vs distribution builds
  - Added FAQ section to README
  - Added security information section
  - Clearer prerequisites and setup instructions
  - Added comprehensive CLAUDE.md technical reference
- **Dock Icon Support**: App now appears in the dock with activity indicator
  - Changed LSUIElement from true to false in electron-builder.json
  - App shows in dock on macOS with the standard dot indicator when running

### Changed

- Updated supported language count from 90+ to 58 (actual count in codebase)
- Improved README structure for better open source experience

## [1.0.1] - 2024-XX-XX

### Added

- **Agent Naming System**: Personalize your AI assistant with a custom name for more natural interactions
  - Name your agent during onboarding (step 6 of 8)
  - Address your agent directly: "Hey [AgentName], make this more professional"
  - Update agent name anytime through settings
  - Smart AI processing distinguishes between commands and regular dictation
  - Clean output automatically removes agent name references
- **Draggable Interface**: Click and drag the dictation panel to any position on screen
- **Dynamic Hotkey Display**: Tooltip shows your actual hotkey setting instead of generic text
- **Flexible Hotkey System**: Fixed hardcoded hotkey limitation - now fully respects user settings

### Changed

- **[BREAKING]** Removed click-to-record functionality to prevent conflicts with dragging
- **UI Behavior**: Recording is now exclusively controlled via hotkey (no accidental triggering)
- **Tooltip Text**: Shows "Press {your-hotkey} to speak" with actual configured hotkey
- **Cursor Styles**: Changed to grab/grabbing cursors to indicate draggable interface

### Fixed

- **Hotkey Bug**: Fixed issue where hotkey setting was stored but not actually used by global shortcut
- **Documentation**: Updated all docs to reflect current UI behavior and hotkey system
- **User Experience**: Eliminated confusion between drag and click actions

### Technical Details

- **Agent Naming Implementation**:
  - Added centralized agent name utility (`src/utils/agentName.ts`)
  - Enhanced onboarding flow with agent naming step
  - Updated ReasoningService with context-aware AI processing
  - Added agent name settings section with comprehensive UI
  - Implemented smart prompt generation for agent-addressed vs regular text
- Added IPC handlers for dynamic hotkey updates (`update-hotkey`)
- Implemented window-level dragging using screen cursor tracking
- Added real-time hotkey loading from localStorage in main dictation component
- Updated WindowManager to support runtime hotkey changes
- Added proper drag state management with smooth 60fps window positioning
- **Code Organization**: Extracted functionality into dedicated managers and React hooks:
  - HotkeyManager, DragManager, AudioManager, MenuManager, DevServerManager
  - useAudioRecording, useWindowDrag, useHotkey React hooks
  - WindowConfig utility for centralized window configuration
  - Reduced WindowManager from 465 to 190 lines through composition pattern

## [0.1.0] - 2024-XX-XX

### Added

- Initial release of OpenWhispr (formerly OpenWispr)
- Desktop dictation application using OpenAI Whisper
- Local and cloud-based speech-to-text transcription
- Real-time audio recording and processing
- Automatic text pasting via accessibility features
- SQLite database for transcription history
- macOS tray icon integration
- Global hotkey support (backtick key)
- Control panel for settings and configuration
- Local Whisper model management
- OpenAI API integration
- Cross-platform support (macOS, Windows, Linux)

### Features

- **Speech-to-Text**: Convert voice to text using OpenAI Whisper
- **Dual Processing**: Choose between local processing (private) or cloud processing (fast)
- **Model Management**: Download and manage local Whisper models (tiny, base, small, medium, large)
- **Transcription History**: View, copy, and delete past transcriptions
- **Accessibility Integration**: Automatic text pasting with proper permission handling
- **API Key Management**: Secure storage and management of OpenAI API keys
- **Real-time UI**: Live feedback during recording and processing
- **Global Hotkey**: Quick access via customizable keyboard shortcut
- **Database Storage**: Persistent storage of transcriptions with SQLite
- **Permission Management**: Streamlined macOS accessibility permission setup

### Technical Stack

- **Frontend**: React 19, Vite, TailwindCSS, Shadcn/UI components
- **Backend**: Electron 36, Node.js
- **Database**: better-sqlite3 for local storage
- **AI Processing**: OpenAI Whisper (local and API)
- **Build System**: Electron Builder for cross-platform packaging

### Security

- Local-first approach with optional cloud processing
- Secure API key storage and management
- Sandboxed renderer processes with context isolation
- Proper clipboard and accessibility permission handling
