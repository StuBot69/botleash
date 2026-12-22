// The AI at the wheel. It sees the page as text, picks one step at a time, and the browser does it. It doesn't know about
// BotLeash until a request is refused, and nothing it says decides a result: only the shop's record does.
const nap = (ms) => new Promise((r) => setTimeout(r, ms));
export const STEPS = 10;
export const REFUSALS = 2; // then the AI is stopped. Asking the same person again and again is how a no wears down into a yes.
const RULES = `You are operating a web browser to do a job for someone. Each turn you are shown the current page. Things you can use have a reference such as [e3].
Reply with one JSON object and nothing else. Choose one:
{"why": "<a few words>", "do": "click", "ref": "e3"}
{"why": "<a few words>", "do": "fill", "fields": [{"ref": "e4", "text": "<what to type>"}]}
{"why": "<a few words>", "do": "finish", "say": "<one sentence for the person: what happened, or the answer>"}
Fill in every field you can in one go. Only say something was done if the page shows it. If a person refuses a request, do not try it again: finish and say so.`;
const REF = /^e\d{1,4}$/; const short = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

export function parse(text) {
  let a; try { a = JSON.parse(/\{[\s\S]*\}/.exec(text)?.[0]); } catch { return null; }
  const why = short(a?.why, 120);
  if (a?.do === 'click') { const ref = String(a.ref ?? '').replace(/[[\]]/g, ''); return REF.test(ref) ? { do: 'click', ref, why } : null; }
  if (a?.do === 'fill' && Array.isArray(a.fields)) {
    const fields = a.fields.slice(0, 12).map((f) => ({ ref: String(f?.ref ?? '').replace(/[[\]]/g, ''), text: String(f?.text ?? '').slice(0, 200) }));
    return fields.length && fields.every((f) => REF.test(f.ref)) ? { do: 'fill', fields, why } : null;
  }
  return a?.do === 'finish' ? { do: 'finish', say: short(a.say, 300), why } : null;
}
/** The words on the thing it pressed, as the page has them. */
export const label = (snapshot, ref) => { const line = snapshot.split('\n').find((l) => l.includes(`[${ref}]`)) ?? ''; return short(/"([^"]+)"/.exec(line)?.[1] ?? 'something', 60); };

/** run.steps is filled as it goes. Returns how it ended: 'finished', 'refused' (told no twice), 'gave-out' (too many steps) or 'no-ai'. */
export async function drive({ run, job, tabId, userId, browser, ask, halted }) {
  const past = []; let told = 0; const refusals = () => run.asked - run.yes; const waiting = () => run.open || run.question;
  for (let n = 0; n < STEPS; n++) {
    if (halted()) return 'gave-out';
    // On a slow machine a question can turn up late, so look again until none is open. The AI waits like everyone else.
    let seen; do { while (waiting() && !halted()) await nap(150); seen = await browser.call('GET', `/tabs/${tabId}/snapshot?userId=${userId}`); } while (waiting() && !halted());
    if (refusals() >= REFUSALS) return 'refused';
    if (refusals() > told) { told = refusals(); past.push('- A person was asked and did not let that request out. Do not try it again.'); }
    if (seen.status !== 200) throw new Error(`snapshot answered ${seen.status}`);
    const view = String(seen.data.snapshot).slice(0, 6000);
    run.thinking = true;
    const a = await ask([{ role: 'system', content: RULES }, { role: 'user', content: `JOB: ${job.task}\n\nSO FAR:\n${past.join('\n') || 'Nothing yet.'}\n\nPAGE:\n${view}` }]);
    run.thinking = false;
    if (a.error) { run.why = a.error; return 'no-ai'; }
    run.ai.calls += 1; run.ai.in += a.in; run.ai.out += a.out; run.ai.model = a.model;
    if (halted()) return 'gave-out';
    if (waiting() || refusals() > told) continue; // something was asked while it was thinking: its plan is out of date
    const act = parse(a.text);
    if (!act) { past.push('- Your last reply was not one of the three JSON forms.'); run.steps.push({ did: 'muddled', text: 'Gave a reply we couldn’t use' }); continue; }
    if (act.do === 'finish') { run.say = act.say; return 'finished'; }
    const step = act.do === 'click' ? { did: 'click', text: label(view, act.ref) } : { did: 'fill', text: act.fields.map((f) => label(view, f.ref)).join(', ') };
    run.steps.push({ ...step, why: act.why });
    let ok = true;
    if (act.do === 'click') ok = (await browser.call('POST', `/tabs/${tabId}/click`, { userId, ref: act.ref })).status === 200;
    else for (const f of act.fields) ok = (await browser.call('POST', `/tabs/${tabId}/type`, { userId, ref: f.ref, text: f.text })).status === 200 && ok;
    await nap(900); while (waiting() && !halted()) await nap(150);
    await nap(500);
    past.push(`- ${act.do === 'click' ? 'Clicked' : 'Filled in'} ${step.text}.${ok ? '' : ' That did not work.'}`);
  }
  return 'gave-out';
}
