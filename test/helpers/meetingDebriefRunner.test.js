const test = require("node:test");
const assert = require("node:assert");

const { runMeetingDebrief } = require("../../src/helpers/meetingDebriefRunner");
const {
  PROBES,
  SECTIONS,
  ANALYSIS_LABELS,
  KIND_PROMPT_TAIL,
} = require("../../src/helpers/meetingDebriefPrompts");

const coded = (message, code) => {
  const e = new Error(message);
  e.code = code;
  return e;
};

const SEGMENTS = [
  {
    timestamp: 0,
    label: "You",
    text: "How did the migration land?",
    speaker: "you",
    source: "mic",
  },
  {
    timestamp: 42,
    label: "Dana",
    text: "We shipped it in March, two weeks late.",
    speaker: "speaker_0",
    source: "system",
  },
  { timestamp: 95, label: "You", text: "What slipped?", speaker: "you", source: "mic" },
];

// One pass slot per probe and section, plus `kind` — the total the runner reports
// to onProgress, whether or not a gated slot actually runs.
const TOTAL_SLOTS = 1 + PROBES.length + SECTIONS.length;
// `kind: "team"` gates out the verdict and outcomes probes and the Assessment
// section, so an ungated run is 1 + 10 + 8 = 19 and a team meeting is
// 1 + 8 + 7 = 16.
const EVALUATION_CALLS = 19;
const TEAM_CALLS = 16;

const isKindPrompt = (prompt) => prompt.includes(KIND_PROMPT_TAIL);
const isSectionPrompt = (prompt) => prompt.includes("END OF ANALYSIS NOTES.");

// Substrings of instructions that carry no {{me}} token, so they survive
// rendering byte for byte and can identify which pass a recorded prompt is.
const PROBE_MARKERS = {
  p_why_now: "Why is this meeting happening now?",
  p_outcomes: "List each story or example someone told about their past work.",
  p_disagree: "For any disagreement described or happening in the meeting",
  p_verdict: "This was an interview or evaluation.",
};
const SECTION_MARKERS = {
  tldr: "3-5 bullets for someone who reads nothing else.",
  context: "One short paragraph: the kind of meeting",
  generic_topics: "One ### subsection per distinct topic",
};

const isProbePrompt = (prompt, name) =>
  !isSectionPrompt(prompt) && prompt.includes(PROBE_MARKERS[name]);

function harness(overrides = {}) {
  const { kindAnswer = "team", reply = null, ...rest } = overrides;
  const calls = [];
  const progress = [];
  const options = {
    segments: SEGMENTS,
    sleep: async () => {},
    onProgress: (p) => progress.push({ ...p }),
    infer: async (prompt, opts) => {
      calls.push({ prompt, opts });
      const custom = reply ? await reply(prompt, opts, calls.length) : undefined;
      if (custom !== undefined) return custom;
      return isKindPrompt(prompt) ? kindAnswer : `out(${calls.length})`;
    },
    ...rest,
  };
  return { calls, progress, options };
}

test("a team meeting runs 16 passes and an interview 19", async () => {
  const team = harness({ kindAnswer: "team" });
  const teamResult = await runMeetingDebrief(team.options);

  assert.equal(team.calls.length, TEAM_CALLS, "the verdict probe and Assessment are gated out");
  assert.equal(teamResult.calls, TEAM_CALLS);
  assert.equal(teamResult.kind, "team");
  assert.equal(teamResult.failedProbes, 0);
  assert.deepEqual(teamResult.skipped, []);
  assert.ok(!teamResult.text.includes("## Assessment"));
  assert.ok(teamResult.text.startsWith("## TL;DR\n\n"));

  const interview = harness({ kindAnswer: "interview" });
  const interviewResult = await runMeetingDebrief(interview.options);

  assert.equal(interview.calls.length, EVALUATION_CALLS, "every probe and section applies");
  assert.equal(interviewResult.calls, EVALUATION_CALLS);
  assert.ok(interviewResult.text.includes("## Assessment"));
  assert.ok(interview.calls.some((c) => isProbePrompt(c.prompt, "p_verdict")));
});

// The model answers in a sentence rather than the bare word the prompt asked for,
// so the gate cannot require equality. It matches on a word boundary rather than a
// bare substring: an Assessment section hands the reader a hire/no-hire lean about
// a named person, and "interviewer" is not an evaluation.
test("the kind gate matches whole words inside a sentence, not bare substrings", async () => {
  const sentence = await runMeetingDebrief(
    harness({ kindAnswer: "This was an interview.\n" }).options
  );
  assert.ok(sentence.text.includes("## Assessment"));

  const h = harness({ kindAnswer: "one-on-one with the interviewer" });
  const result = await runMeetingDebrief(h.options);
  assert.ok(
    !result.text.includes("## Assessment"),
    "a 1:1 mentioning an interviewer is not an evaluation, but 'interview' inside 'interviewer' used to gate it in"
  );
  assert.equal(h.calls.length, TEAM_CALLS, "the verdict probe should be gated out too");
});

test("every prompt after the first shares the transcript prefix byte for byte", async () => {
  const h = harness({ kindAnswer: "interview" });
  await runMeetingDebrief(h.options);

  const marker = "END OF TRANSCRIPT.";
  const first = h.calls[0].prompt;
  const prefix = first.slice(0, first.indexOf(marker) + marker.length);

  assert.ok(prefix.includes("[00:00] You: How did the migration land?"));
  assert.ok(prefix.includes("[00:42] Dana:"));
  for (const call of h.calls) {
    assert.ok(call.prompt.startsWith(prefix), "a drifting prefix costs a full re-prefill per call");
  }

  const sectionPrompts = h.calls.filter((c) => isSectionPrompt(c.prompt)).map((c) => c.prompt);
  const analysisMarker = "END OF ANALYSIS NOTES.";
  const sectionPrefix = sectionPrompts[0].slice(
    0,
    sectionPrompts[0].indexOf(analysisMarker) + analysisMarker.length
  );
  for (const prompt of sectionPrompts) {
    assert.ok(prompt.startsWith(sectionPrefix), "the analysis block must be identical per section");
  }
});

test("a kind pass that never answers is treated as other rather than failing the run", async () => {
  let kindAttempts = 0;
  const h = harness({
    reply: (prompt) => {
      if (!isKindPrompt(prompt)) return undefined;
      kindAttempts += 1;
      throw new Error("boom");
    },
  });

  const result = await runMeetingDebrief(h.options);

  assert.equal(kindAttempts, 4, "an unrecognised error classifies as transient: four attempts");
  assert.equal(result.kind, "other");
  assert.ok(!result.text.includes("## Assessment"));
  assert.ok(!h.calls.some((c) => isProbePrompt(c.prompt, "p_verdict")));
  assert.ok(result.text.includes("## TL;DR"));
});

test("a genuinely failed probe still gets its analysis label, carrying the literal nothing", async () => {
  const h = harness({
    reply: (prompt) => {
      if (isProbePrompt(prompt, "p_disagree")) throw coded("empty", "EMPTY_RESPONSE");
      return undefined;
    },
  });

  const result = await runMeetingDebrief(h.options);
  const sectionPrompt = h.calls.find((c) => isSectionPrompt(c.prompt)).prompt;

  assert.equal(result.failedProbes, 1);
  assert.ok(sectionPrompt.includes("DISAGREEMENTS:\nnothing"), "a failed probe is not omitted");
  assert.ok(sectionPrompt.includes("VERDICT:\nnothing"), "a gated probe is not omitted either");
  assert.ok(sectionPrompt.includes("WHY NOW:\nout(2)"));
  for (const [label] of ANALYSIS_LABELS) {
    assert.ok(sectionPrompt.includes(`${label}:\n`), `${label} must appear in the analysis block`);
  }
});

test("a section that fails is omitted and listed, and the others still ship", async () => {
  const h = harness({
    reply: (prompt) => {
      if (prompt.includes(SECTION_MARKERS.tldr)) throw coded("empty", "EMPTY_RESPONSE");
      return undefined;
    },
  });

  const result = await runMeetingDebrief(h.options);

  assert.deepEqual(result.skipped, ["tldr"]);
  assert.ok(!result.text.includes("## TL;DR"));
  assert.ok(result.text.startsWith("## Meeting Context\n\n"));
  assert.ok(result.text.includes("## Recommendations"));
});

test("a section whose body is NONE is dropped rather than written as a bare heading", async () => {
  const h = harness({
    reply: (prompt) => {
      if (prompt.includes(SECTION_MARKERS.context)) return "none";
      return undefined;
    },
  });

  const result = await runMeetingDebrief(h.options);

  assert.deepEqual(result.skipped, ["context"]);
  assert.ok(!result.text.includes("## Meeting Context"));
  assert.ok(result.text.includes("## TL;DR"));
});

test("an echoed heading is stripped instead of being written twice", async () => {
  // The two shapes the harness regex actually strips. `**TL;DR:**` is not one of
  // them — the colon has to sit outside the asterisks — so a model that bolds it
  // that way keeps its own heading line, in the harness and here alike.
  const h = harness({
    reply: (prompt) => {
      if (prompt.includes(SECTION_MARKERS.tldr)) return "## TL;DR\n\nthe punchline";
      if (prompt.includes(SECTION_MARKERS.context)) return "**Meeting Context**\nthe setting";
      return undefined;
    },
  });

  const result = await runMeetingDebrief(h.options);

  assert.ok(
    result.text.startsWith("## TL;DR\n\nthe punchline\n\n## Meeting Context\n\nthe setting")
  );
  assert.equal(result.text.match(/TL;DR/g).length, 1);
  assert.equal(result.text.match(/Meeting Context/g).length, 1);
});

// The code matters as much as the rejection. Every section failing is only
// reachable when each one failed GENUINELY, so the caller must be told to fall
// back to the chunked path rather than surface an error: LOCAL_MULTIPASS_FAILED
// is in the caller's propagate set and would leave the user with no notes at all.
test("every section failing rejects with a code the caller falls back on", async () => {
  const h = harness({
    reply: (prompt) => {
      if (isSectionPrompt(prompt)) throw coded("empty", "EMPTY_RESPONSE");
      return undefined;
    },
  });

  await assert.rejects(
    () => runMeetingDebrief(h.options),
    (err) => err.code === "LOCAL_DEBRIEF_UNUSABLE"
  );
});

test("a transient failure is retried and a fatal one propagates immediately", async () => {
  let attempts = 0;
  const retried = harness({
    reply: (prompt) => {
      if (!isProbePrompt(prompt, "p_why_now")) return undefined;
      attempts += 1;
      if (attempts === 1) throw coded("busy", "LOCAL_INFERENCE_BUSY");
      return "retried answer";
    },
  });

  const result = await runMeetingDebrief(retried.options);
  assert.equal(attempts, 2);
  assert.equal(result.failedProbes, 0);
  assert.ok(
    retried.calls.find((c) => isSectionPrompt(c.prompt)).prompt.includes("WHY NOW:\nretried answer")
  );

  const fatal = harness({
    reply: () => {
      throw coded("gone", "MODEL_NOT_DOWNLOADED");
    },
  });

  await assert.rejects(
    () => runMeetingDebrief(fatal.options),
    (err) => err.code === "MODEL_NOT_DOWNLOADED"
  );
  assert.equal(fatal.calls.length, 1, "a fatal error on the kind pass is not swallowed or retried");
});

test("cancellation between passes stops further passes", async () => {
  const controller = new AbortController();
  const h = harness({
    reply: (prompt, opts, n) => {
      if (n === 3) controller.abort();
      return undefined;
    },
  });
  h.options.signal = controller.signal;

  await assert.rejects(
    () => runMeetingDebrief(h.options),
    (err) => err.code === "LOCAL_INFERENCE_ABORTED"
  );
  assert.equal(h.calls.length, 3, "no pass may start after cancellation");
});

test("a spent deadline rejects before any section is written", async () => {
  const h = harness({ deadlineMs: 0 });

  await assert.rejects(
    () => runMeetingDebrief(h.options),
    (err) => err.code === "LOCAL_MULTIPASS_TIMEOUT"
  );
  assert.ok(!h.calls.some((c) => isSectionPrompt(c.prompt)));
});

test("progress reports kind then probing then writing, and never goes backwards", async () => {
  const h = harness({ kindAnswer: "interview" });
  await runMeetingDebrief(h.options);

  assert.deepEqual([...new Set(h.progress.map((p) => p.phase))], ["kind", "probing", "writing"]);
  assert.deepEqual([...new Set(h.progress.map((p) => p.total))], [TOTAL_SLOTS]);
  const dones = h.progress.map((p) => p.done);
  assert.deepEqual(
    dones,
    [...dones].sort((a, b) => a - b)
  );
  assert.equal(dones[0], 0);
  assert.equal(dones[dones.length - 1], TOTAL_SLOTS - 1);
});

test("a meeting type template replaces the generic Topics instruction", async () => {
  const h = harness({ meetingTypeTemplate: "### Rounds" });
  await runMeetingDebrief(h.options);

  const topics = h.calls.filter((c) => c.prompt.includes("### Rounds"));
  assert.equal(topics.length, 1);
  assert.ok(topics[0].prompt.includes("**My read:**"));
  assert.ok(!h.calls.some((c) => c.prompt.includes(SECTION_MARKERS.generic_topics)));
});

test("a probe failing genuinely past its limit continues the run", async () => {
  let attempts = 0;
  const h = harness({
    reply: (prompt) => {
      if (!isProbePrompt(prompt, "p_disagree")) return undefined;
      attempts += 1;
      throw coded("empty", "EMPTY_RESPONSE");
    },
  });

  const result = await runMeetingDebrief(h.options);

  assert.equal(attempts, 2, "a genuine failure gets two attempts, not four");
  assert.equal(result.failedProbes, 1);
  assert.equal(h.calls.length, TEAM_CALLS + 1, "the retry is one extra call, not one fewer pass");
  assert.ok(result.text.includes("## TL;DR"));
});

test("a probe failing transiently past every attempt rejects the whole debrief", async () => {
  let attempts = 0;
  const h = harness({
    reply: (prompt) => {
      if (!isProbePrompt(prompt, "p_disagree")) return undefined;
      attempts += 1;
      throw new Error("boom");
    },
  });

  await assert.rejects(
    () => runMeetingDebrief(h.options),
    (err) => err.code === "LOCAL_MULTIPASS_FAILED"
  );
  assert.equal(attempts, 4, "three failed retries mean the machine is broken, not the probe");
});

test("a transient failure is retried with the built-in backoff when no sleep is injected", async () => {
  let attempts = 0;
  const result = await runMeetingDebrief({
    segments: SEGMENTS,
    infer: async (prompt) => {
      attempts += 1;
      if (attempts === 1) throw coded("busy", "LOCAL_INFERENCE_BUSY");
      return isKindPrompt(prompt) ? "team" : "a body";
    },
  });

  assert.equal(result.kind, "team");
  assert.equal(attempts, TEAM_CALLS + 1);
  assert.ok(result.text.includes("## TL;DR"));
});

test("a transcript that renders to nothing is rejected before any inference", async () => {
  const h = harness({ segments: [{ timestamp: 0, label: "You", text: "  um, uh " }] });

  await assert.rejects(
    () => runMeetingDebrief(h.options),
    (err) => err.code === "LOCAL_CONTEXT_EXCEEDED"
  );
  assert.equal(h.calls.length, 0);
});

test("the recorder label the transcript uses is the one the prompts carry", async () => {
  const h = harness({
    segments: [
      { timestamp: 0, label: "Du", text: "Wie war das?", speaker: "you", source: "mic" },
      { timestamp: 20, label: "Dana", text: "Gut.", speaker: "speaker_0", source: "system" },
    ],
  });
  await runMeetingDebrief(h.options);

  assert.ok(h.calls[0].opts.systemPrompt.includes('labelled "Du"'));
  assert.ok(!h.calls.some((c) => c.prompt.includes('("You")')));
});

test("a section's fabricated quote and dead citation are repaired, and both are counted", async () => {
  // [07:13] and not [09:99]: CITATION's seconds group is [0-5]\d, so a malformed
  // stamp is never matched and never removed. Asserting on one would fail
  // against a correct implementation.
  const h = harness({
    kindAnswer: "team",
    reply: (prompt) =>
      isSectionPrompt(prompt) ? 'Dana said "we shipped it in January" at [07:13].' : undefined,
  });
  const result = await runMeetingDebrief(h.options);

  assert.ok(
    !result.text.includes('"we shipped it in January"'),
    "an unverifiable quotation kept its quotation marks"
  );
  assert.ok(result.text.includes("we shipped it in January"), "the words were deleted");
  assert.ok(!result.text.includes("[07:13]"), "a dead citation reached the user");
  assert.ok(result.unverifiedQuotes > 0 && result.invalidTimestamps > 0);
});

test("a truthful section is returned byte for byte", async () => {
  const body = 'Dana said "we shipped it in March" at [00:42].';
  const h = harness({ kindAnswer: "team", reply: (p) => (isSectionPrompt(p) ? body : undefined) });
  const result = await runMeetingDebrief(h.options);

  assert.ok(result.text.includes(body), "a verified section was altered");
  assert.equal(result.unverifiedQuotes, 0);
  assert.equal(result.invalidTimestamps, 0);
});

// The kind pass carries the whole transcript's prefill. If that timed out on both
// attempts, every probe and section after it shares the same prefix and would
// time out the same way: at a 78k-token transcript that is two more ~10-minute
// waits each, eating the time the chunked fallback was promised. Other kind
// failures still degrade to "other", as above.
test("a kind pass that timed out on every attempt rejects so the caller falls back", async () => {
  let kindAttempts = 0;
  const h = harness({
    reply: (prompt) => {
      if (!isKindPrompt(prompt)) return undefined;
      kindAttempts += 1;
      throw coded("Request timed out after 590000ms", "LLAMA_REQUEST_TIMEOUT");
    },
  });

  await assert.rejects(
    runMeetingDebrief(h.options),
    (err) => err.code === "LOCAL_MULTIPASS_FAILED"
  );
  assert.equal(kindAttempts, 2, "a slow failure gets two attempts");
  assert.equal(h.calls.length, 2, "nothing ran after the kind pass gave up");
});

const COMMITMENT_MARKER = "Checkboxes from COMMITMENTS";
const GAPS_MARKER = "Bullets with evidence.";

const TOPICS_WITH_ACTION_LIST =
  "### Migration\nDana shipped it late.\n\nAction Items: \\[ \\] Dana to send the retro \\[00:42\\]. \\[ \\] You to ask what slipped \\[01:35\\]. \\[ \\] Dana to share the dates \\[00:42\\].\nMy read: it slipped.";

const TOPICS_COPYING_COMMITMENTS =
  "### Migration\nDana shipped it late.\n\nAction Items: \\[ \\] **Dana:** send the retro — Friday — High \\[00:42\\]. \\[ \\] **You:** ask what slipped — Monday — Medium \\[01:35\\]. \\[ \\] **Dana:** share the March dates — next week — Low \\[00:42\\].\nMy read: it slipped.";

const THREE_COMMITMENTS = [
  "- [ ] **Dana:** send the retro — Friday — High",
  "- [ ] **You:** ask what slipped — Monday — Medium",
  "- [ ] **Dana:** share the March dates — next week — Low",
].join("\n");

const checkboxCount = (text) => (text.match(/\\?\[ \\?\]/g) || []).length;

test("a checklist in Commitments removes the action list Topics repeated", async () => {
  const h = harness({
    reply: (prompt) => {
      if (prompt.includes(SECTION_MARKERS.generic_topics)) return TOPICS_COPYING_COMMITMENTS;
      if (prompt.includes(COMMITMENT_MARKER)) return THREE_COMMITMENTS;
      return undefined;
    },
  });

  const result = await runMeetingDebrief(h.options);

  assert.equal(checkboxCount(result.text), 3);
  assert.ok(result.text.includes("My read: it slipped."));
  assert.ok(!result.text.includes("Action Items:"));
  assert.equal(result.removedActionItems, 3);
  assert.equal(result.dedupedCommitments, 0);
  assert.equal(result.calls, TEAM_CALLS, "cleanup is local and adds no model call");
});

test("an action Topics lists that Commitments missed survives in Commitments", async () => {
  const h = harness({
    reply: (prompt) => {
      if (prompt.includes(SECTION_MARKERS.generic_topics))
        return "### Review\nAction Items: \\[ \\] **Alain:** review the data structure \\[01:35\\]";
      if (prompt.includes(COMMITMENT_MARKER))
        return "- [ ] **Dana:** send the retro — Friday — High";
      return undefined;
    },
  });
  const result = await runMeetingDebrief(h.options);
  assert.ok(result.text.includes("- [ ] **Alain:** review the data structure [01:35]"));
  assert.equal(checkboxCount(result.text), 2);
  assert.ok(result.text.indexOf("Alain") > result.text.indexOf("## Commitments"));
});

test("a duplicate commitment is written once and counted", async () => {
  const h = harness({
    reply: (prompt) =>
      prompt.includes(COMMITMENT_MARKER)
        ? `${THREE_COMMITMENTS}\n${THREE_COMMITMENTS.split("\n")[0]}`
        : undefined,
  });
  const result = await runMeetingDebrief(h.options);
  assert.equal(checkboxCount(result.text), 3);
  assert.equal(result.dedupedCommitments, 1);
});

test("Topics keeps its action list when Commitments says None made", async () => {
  const h = harness({
    reply: (prompt) => {
      if (prompt.includes(SECTION_MARKERS.generic_topics)) return TOPICS_WITH_ACTION_LIST;
      if (prompt.includes(COMMITMENT_MARKER)) return "None made.";
      return undefined;
    },
  });
  const result = await runMeetingDebrief(h.options);
  assert.equal(checkboxCount(result.text), 3);
  assert.ok(result.text.includes("Action Items:"));
  assert.equal(result.removedActionItems, 0);
});

test("Topics keeps its action list when the Commitments section failed", async () => {
  const h = harness({
    reply: (prompt) => {
      if (prompt.includes(SECTION_MARKERS.generic_topics)) return TOPICS_WITH_ACTION_LIST;
      if (prompt.includes(COMMITMENT_MARKER)) return "NONE";
      return undefined;
    },
  });
  const result = await runMeetingDebrief(h.options);
  assert.deepEqual(result.skipped, ["commitments"]);
  assert.ok(result.text.includes("Action Items:"));
});

test("a non-evaluation meeting gets the focused Gaps instruction and an interview the original", async () => {
  const gapsPromptFor = async (kindAnswer) => {
    const h = harness({ kindAnswer });
    await runMeetingDebrief(h.options);
    return h.calls.find((c) => isSectionPrompt(c.prompt) && c.prompt.includes(GAPS_MARKER)).prompt;
  };

  const team = await gapsPromptFor("team");
  assert.ok(!team.includes("EVERY question in UNASKED"));
  assert.ok(team.includes("Leave out greetings, personal life"));
  const interviewer = await gapsPromptFor("one-on-one with the interviewer");
  assert.ok(!interviewer.includes("EVERY question in UNASKED"));
  const interview = await gapsPromptFor("interview");
  assert.ok(interview.includes("Include EVERY question in UNASKED"));
});

test("filler sentences and leaked analysis labels are removed from every section", async () => {
  const h = harness({
    reply: (prompt) => {
      if (prompt.includes(GAPS_MARKER))
        return "- Dana did not commit to a date [00:42].\n- There were no questions announced that were never asked.\n- **DRIVER:** Dana set the pace.";
      return undefined;
    },
  });
  const result = await runMeetingDebrief(h.options);
  assert.ok(result.text.includes("- Dana did not commit to a date [00:42]."));
  assert.ok(!result.text.includes("no questions announced"));
  assert.ok(!result.text.includes("DRIVER"));
  assert.ok(result.text.includes("- Dana set the pace."));
  assert.equal(result.droppedSentences, 1);
  assert.equal(result.strippedLabels, 1);
});

test("an exact repeated list item in a section is written once and counted", async () => {
  const h = harness({
    reply: (prompt) =>
      prompt.includes(GAPS_MARKER)
        ? "- Dana did not commit to a date [00:42].\n- Dana did not commit to a date [00:42].\n- Dana did not commit to a date [00:43]."
        : undefined,
  });
  const result = await runMeetingDebrief(h.options);
  assert.equal(result.text.split("Dana did not commit to a date [00:42].").length - 1, 1);
  assert.equal(result.droppedDuplicateLines, 1);
});

test("a section left empty by cleanup is not written as a bare heading", async () => {
  const h = harness({
    reply: (prompt) =>
      prompt.includes(GAPS_MARKER)
        ? "There were no questions announced that were never asked."
        : undefined,
  });
  const result = await runMeetingDebrief(h.options);
  assert.ok(!result.text.includes("## Gaps & Risks"));
});

test("a quote is re-cited to the turn that holds it and the repair is counted", async () => {
  const h = harness({
    reply: (prompt) =>
      prompt.includes(SECTION_MARKERS.generic_topics)
        ? 'Dana said "we shipped it in March, two weeks late" [01:35].'
        : undefined,
  });
  const result = await runMeetingDebrief(h.options);
  assert.ok(result.text.includes('"we shipped it in March, two weeks late" [00:42].'));
  assert.equal(result.reanchoredCitations, 1);
});

const { prepareDebriefSegments } = require("../../src/helpers/meetingDebriefPrompts");

const recorderRun = (overrides = {}) => {
  const prepared = prepareDebriefSegments(SEGMENTS, "You");
  return harness({ prepared, ...overrides });
};

test("a relabelled run sends Recorder to every call and never the placeholder", async () => {
  const h = recorderRun({ kindAnswer: "interview" });
  await runMeetingDebrief(h.options);
  assert.equal(h.calls.length, EVALUATION_CALLS);
  for (const call of h.calls) {
    assert.ok(call.prompt.includes("] Recorder: "), "a call lost the relabelled transcript");
    assert.ok(!call.prompt.includes("] You: "), "a call still shows the placeholder");
    assert.ok(call.opts.systemPrompt.includes('"Recorder"'));
  }
});

test("without a restoreTo nothing is relabelled and the prompts keep the segment labels", async () => {
  const h = harness({ kindAnswer: "team" });
  await runMeetingDebrief(h.options);
  for (const call of h.calls) {
    assert.ok(call.prompt.includes("] You: "));
    assert.ok(!call.prompt.includes("Recorder"));
  }
});

test("the transcript prefix is byte-identical across every call of a relabelled run", async () => {
  const h = recorderRun({ kindAnswer: "interview" });
  await runMeetingDebrief(h.options);
  const marker = "END OF TRANSCRIPT.";
  const first = h.calls[0].prompt;
  const prefix = first.slice(0, first.indexOf(marker) + marker.length);
  for (const call of h.calls) assert.ok(call.prompt.startsWith(prefix));
});

test("p_outcomes is absent for team and interviewer meetings and present for an interview", async () => {
  const outcomes = (calls) => calls.filter((c) => isProbePrompt(c.prompt, "p_outcomes")).length;
  const team = harness({ kindAnswer: "team" });
  await runMeetingDebrief(team.options);
  assert.equal(outcomes(team.calls), 0);
  assert.equal(team.calls.length, TEAM_CALLS);
  const interviewer = harness({ kindAnswer: "one-on-one with the interviewer" });
  await runMeetingDebrief(interviewer.options);
  assert.equal(outcomes(interviewer.calls), 0);
  const interview = harness({ kindAnswer: "interview" });
  await runMeetingDebrief(interview.options);
  assert.equal(outcomes(interview.calls), 1);
  assert.equal(interview.calls.length, EVALUATION_CALLS);
  assert.ok(
    team.calls.find((c) => isSectionPrompt(c.prompt)).prompt.includes("OUTCOMES:\nnothing")
  );
});

test("the commitment probe gets its own limit and token budget, the others the default", async () => {
  const h = harness({ kindAnswer: "interview" });
  await runMeetingDebrief(h.options);
  const probeCalls = h.calls.filter((c) => !isKindPrompt(c.prompt) && !isSectionPrompt(c.prompt));
  assert.equal(probeCalls.length, PROBES.length);
  const commit = probeCalls.find((c) => c.prompt.includes("List every commitment anyone made"));
  assert.ok(commit.prompt.includes("Answer in 1-12 short bullets."));
  assert.equal(commit.opts.maxTokens, 900);
  for (const call of probeCalls.filter((c) => c !== commit)) {
    assert.ok(call.prompt.includes("Answer in 1-4 short bullets."));
    assert.equal(call.opts.maxTokens, 400);
  }
  const commitments = h.calls.find(
    (c) => isSectionPrompt(c.prompt) && c.prompt.includes("one item per commitment")
  );
  assert.equal(commitments.opts.maxTokens, 900);
});

test("Recorder is restored before consolidation, so mixed owners across sections dedupe", async () => {
  const h = recorderRun({
    reply: (prompt) => {
      if (prompt.includes(SECTION_MARKERS.generic_topics)) {
        return "### Rollout\n\n**Recorder:** is waiting on Dana [00:42].\n\nAction items:\n- [ ] **Recorder:** send the doc [00:42]";
      }
      if (prompt.includes("one item per commitment")) {
        return "- [ ] **You:** send the doc [00:42]";
      }
      return undefined;
    },
  });
  const result = await runMeetingDebrief(h.options);
  assert.equal(result.text.match(/send the doc/g).length, 1);
  assert.ok(result.text.includes("- [ ] **You:** send the doc [00:42]"));
  assert.ok(result.text.includes("**You:** is waiting on Dana"));
  assert.ok(!result.text.includes("Recorder"));
  assert.ok(result.restoredRecorderLabels >= 2);
});

test("Recorder in the reply to the reader is written as you, quotes are untouched", async () => {
  const h = recorderRun({
    reply: (prompt) =>
      prompt.includes(SECTION_MARKERS.generic_topics)
        ? 'Dana said Recorder asked "what slipped" and Recorder\'s plan slipped [00:42].'
        : undefined,
  });
  const result = await runMeetingDebrief(h.options);
  assert.ok(
    result.text.includes('Dana said you asked "what slipped" and your plan slipped [00:42].')
  );
  assert.equal(result.restoredRecorderLabels, 2);
  assert.equal(result.unrestoredRecorderLabels, 0);
});

test("a context that already says recorder is never relabelled, so nothing is restored", async () => {
  const context = "\n\nThe Recorder app is open on the shared screen.";
  const prepared = prepareDebriefSegments(SEGMENTS, "You", [context]);
  assert.equal(prepared.restoreTo, null);
  const h = harness({
    prepared,
    userContextBlock: context,
    reply: (prompt) =>
      prompt.includes(SECTION_MARKERS.generic_topics)
        ? "The Recorder app was shown [00:42]."
        : undefined,
  });
  const result = await runMeetingDebrief(h.options);
  assert.ok(result.text.includes("The Recorder app was shown [00:42]."));
  assert.equal(result.restoredRecorderLabels, 0);
  for (const call of h.calls) assert.ok(call.prompt.includes("] You: "));
});

test("a label the meeting-type template bolds survives the leaked-label strip", async () => {
  const h = harness({
    meetingTypeTemplate: "### Topic\n- **Risks:** what could go wrong",
    reply: (prompt) =>
      prompt.includes("what could go wrong")
        ? "### Topic\n- **Risks:** vendor may walk [00:42]"
        : undefined,
  });
  const result = await runMeetingDebrief(h.options);
  assert.ok(result.text.includes("- **Risks:** vendor may walk [00:42]"));
  assert.equal(result.strippedLabels, 0);
});

test("the post-processing counters are all returned", async () => {
  const h = recorderRun({
    reply: (prompt) =>
      prompt.includes(SECTION_MARKERS.generic_topics)
        ? '- **Driver:** Dana said "we shipped it in March, two weeks late" [00:42-01:35].'
        : undefined,
  });
  const result = await runMeetingDebrief(h.options);
  assert.equal(result.normalisedRanges, 1);
  assert.equal(result.strippedLabels, 1);
  assert.equal(result.droppedSentences, 0);
  assert.equal(result.misattributedQuotes, 0);
  for (const key of ["restoredRecorderLabels", "unrestoredRecorderLabels"]) {
    assert.equal(typeof result[key], "number", key);
  }
});

test("a recorder line credited to another speaker is counted but the text is not rewritten", async () => {
  const h = recorderRun({
    reply: (prompt) =>
      prompt.includes(SECTION_MARKERS.generic_topics)
        ? 'Dana asked, "How did the migration land" [00:00].'
        : undefined,
  });
  const result = await runMeetingDebrief(h.options);
  assert.equal(result.misattributedQuotes, 1);
  assert.ok(result.text.includes('Dana asked, "How did the migration land" [00:00].'));

  const unrelabelled = harness({
    reply: (prompt) =>
      prompt.includes(SECTION_MARKERS.generic_topics)
        ? 'Dana asked, "How did the migration land" [00:00].'
        : undefined,
  });
  assert.equal((await runMeetingDebrief(unrelabelled.options)).misattributedQuotes, 0);
});
