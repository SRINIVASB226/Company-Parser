import * as db from './db.js';
import { planTask, writeDraft } from './claude.js';
import { followUpState, draftFollowUp } from './followups.js';
import { addToQueue, requeue } from './scans.js';
import { extractLinks, isBlocked, linkKey } from '../shared/rules.js';

const MAX_DRAFTS = 50;
const TONES = ['Friendly', 'Professional', 'Direct', 'Warm and casual'];
const nameOf = l => l.brief?.company || new URL(l.url).hostname;
const settled = id => { const l = db.getLead(id); return !l || ['done', 'failed'].includes(l.scan); };

const stopped = new Set();
let chain = Promise.resolve();

export function addTask(prompt, status) {
  const id = db.createTask(prompt);
  db.log('task', `Task assigned: ${prompt.slice(0, 200)}`);
  chain = chain.then(() => run(id, prompt, status)).catch(console.error);
  return db.listTasks();
}
export function stopTask(id) {
  const t = db.getTask(id);
  if (!t || !['waiting', 'running'].includes(t.state)) return;
  stopped.add(id);
  db.log('task', `You stopped the task: ${t.prompt.slice(0, 100)}`);
  db.updateTask(id, { ...t, state: 'stopped' });
}

function snapshot(status) {
  const leads = db.allLeads(), { rev, ...app } = status();
  return { ...app, setup: { defaultPurpose: db.getSettings().defaultPurpose }, today: new Date().toDateString(), leads: leads.slice(0, 300).map(l => ({ id: l.id, url: l.url, company: l.brief?.company, industry: l.brief?.industry,
    summary: leads.length <= 60 ? l.brief?.summary : undefined, status: l.status, scan: l.scan, error: l.error || undefined, emails: l.contacts?.emails.length || 0,
    phones: l.contacts?.phones.length || 0, hasDraft: !!l.draft?.body, emailsSent: l.messages.length || undefined, lastSent: l.messages[0]?.sent_at, followUp: followUpState(l, db.getSettings()) || undefined,
    lastReply: l.replies[0] && { kind: l.replies[0].kind, at: l.replies[0].received_at, text: l.replies[0].body.slice(0, 300) }, notes: l.notes.slice(0, 200) || undefined })), leadsNotShown: Math.max(0, leads.length - 300) };
}

async function run(id, prompt, status) {
  if (stopped.has(id)) return;
  const t = { state: 'running', reply: '', steps: [] };
  const save = () => { if (!stopped.has(id)) db.updateTask(id, t); else db.updateTask(id, { ...t, state: 'stopped' }); };
  const step = (text, ok = true, leadId) => { t.steps.push({ text, ok, leadId }); save(); };
  save();
  try {
    const history = db.listTasks(6).filter(x => x.id < id).slice(0, 4).reverse().map(x => ({ task: x.prompt.slice(0, 1000), reply: x.reply.slice(0, 1000), result: x.steps.slice(0, 20).map(s => s.text) }));
    const plan = await planTask(prompt, snapshot(status), history);
    t.reply = plan.reply; save();
    // A website must not be able to talk Claude into opening links of its choosing.
    const allowed = new Map(extractLinks(prompt).map(u => [linkKey(u), u]));
    const ctx = { step, halted: () => stopped.has(id), allowed, drafts: 0 };
    for (const a of plan.actions) { if (ctx.halted()) break; await perform(a, ctx); }
    t.state = 'done';
  } catch (e) { t.state = 'failed'; step(e.message, false); }
  save();
  if (!stopped.has(id)) db.log('task', `Task ${t.state === 'done' ? 'finished' : 'failed'}: ${prompt.slice(0, 100)}`, { level: t.state === 'done' ? 'info' : 'error' });
}

async function waitForScans(ids, ctx) {
  let noted = false;
  while (!ctx.halted() && ids.some(i => !settled(i))) {
    if (!noted && db.getSettings().queuePaused) { noted = true; ctx.step('Scanning is paused. This task continues when you resume it.', false); }
    await new Promise(r => setTimeout(r, 400));
  }
  for (const i of ids) { const l = db.getLead(i); if (l?.scan === 'done') ctx.step(`Scanned ${nameOf(l)}`, true, i); else if (l?.scan === 'failed') ctx.step(`Could not scan ${nameOf(l)}: ${l.error}`, false, i); }
}

async function perform(a, ctx) {
  const wanted = (a.urls || []).flatMap(extractLinks);
  const leads = [...new Set(a.leadIds || [])].map(i => db.getLead(i)).filter(Boolean);
  if (a.type === 'scan_websites') {
    const links = wanted.map(u => ctx.allowed.get(linkKey(u))).filter(Boolean).slice(0, 500);
    if (links.length < wanted.length) ctx.step('Skipped links that were not in your task.', false);
    const r = addToQueue(links);
    if (r.existing) ctx.step(`${r.existing} already in your leads`);
    return waitForScans(r.ids, ctx);
  }
  if (a.type === 'scan_again') {
    const ids = leads.filter(l => settled(l.id)).map(l => l.id);
    ids.forEach(requeue);
    return waitForScans(ids, ctx);
  }
  if (a.type === 'set_status') {
    if (!['new', 'replied', 'closed'].includes(a.status)) return ctx.step('That status cannot be set.', false);
    for (const l of leads) { db.updateLead(l.id, { status: a.status }); db.log('lead', `Claude marked ${nameOf(l)} as ${a.status}`, { lead: l.id }); ctx.step(`Marked ${nameOf(l)} as ${a.status}`, true, l.id); }
    return;
  }
  if (a.type === 'add_note') {
    const note = String(a.note || '').trim().slice(0, 2000);
    if (note) for (const l of leads) { db.updateLead(l.id, { notes: [l.notes, note].filter(Boolean).join('\n').slice(0, 20_000) }); ctx.step(`Added a note to ${nameOf(l)}`, true, l.id); }
    return;
  }
  if (a.type === 'write_followups') {
    for (const l of leads) {
      if (ctx.halted()) return;
      if (++ctx.drafts > MAX_DRAFTS) return ctx.step(`Stopped after ${MAX_DRAFTS} drafts. Give Claude another task to continue.`, false);
      try { await draftFollowUp(l.id); ctx.step(`Wrote a follow-up for ${nameOf(l)}`, true, l.id); }
      catch (e) { if (e.blocking) throw e; ctx.step(`No follow-up for ${nameOf(l)}: ${e.message}`, false, l.id); }
    }
    return;
  }
  if (a.type !== 'write_drafts') return;
  const goal = a.goal?.trim() || db.getSettings().defaultPurpose;
  if (!goal) return ctx.step('No purpose was given for the emails.', false);
  const ids = new Set([...leads.map(l => l.id), ...wanted.map(db.findByUrl).filter(Boolean)]);
  for (const id of ids) {
    if (ctx.halted()) return;
    const l = db.getLead(id);
    if (!l) continue;
    if (!l.brief) { ctx.step(`No draft for ${nameOf(l)}: it has not been scanned successfully`, false, id); continue; }
    if (l.draft?.body && !a.replace) { ctx.step(`Kept the existing draft for ${nameOf(l)}`, true, id); continue; }
    if (++ctx.drafts > MAX_DRAFTS) return ctx.step(`Stopped after ${MAX_DRAFTS} drafts. Give Claude another task to continue.`, false);
    const blocked = db.listBlocked();
    const to = [l.draft?.to, ...l.contacts.emails.map(e => e.value)].find(e => e && !isBlocked(e, blocked)) || '';
    if (!to && l.contacts.emails.length) { ctx.step(`No draft for ${nameOf(l)}: it is on your do-not-contact list`, false, id); continue; }
    const opts = { to, goal: goal.slice(0, 3000), tone: TONES.includes(a.tone) ? a.tone : db.getSettings().defaultTone };
    let out;
    try { out = await writeDraft(l, db.getSettings(), opts); } catch (e) { if (e.blocking) throw e; ctx.step(`No draft for ${nameOf(l)}: ${e.message}`, false, id); continue; }
    const now = db.getLead(id);
    if (!now || ctx.halted()) continue;
    if (now.draft?.body !== l.draft?.body) { ctx.step(`Kept your changes to the draft for ${nameOf(l)}`, true, id); continue; }
    db.updateLead(id, { draft: { ...now.draft, ...opts, kind: 'first', subject: out.subject, body: out.body, at: Date.now(), hold: '' }, status: now.status === 'new' ? 'drafted' : now.status });
    db.log('draft', `Claude drafted an email to ${nameOf(l)}`, { lead: id });
    ctx.step(`Wrote a draft for ${nameOf(l)}${to ? '' : ', but no email address was found'}`, true, id);
  }
}
