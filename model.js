/* Markdown model of a shared tasks file: `# tag`, an optional `Osoby: JO, JJ` line (the people
   tasks can be assigned to), tasks (`- [ ] text @JO !!`) and `## subtag` sections.
   Same rules as Quick Notes on the Mac (task identity, priority marks, people, sections). */
'use strict';
(function (root) {
  const TASK = /^([ \t]*[-*+][ \t]+)\[([ xX])\][ \t]+(.*\S.*)$/;
  const HEADING = /^(#{1,6})[ \t]+(.*?)[ \t#]*$/;
  const PEOPLE = /^[ \t]*(?:osoby|people)[ \t]*:[ \t]*(.*)$/i;
  const MENTION = /(^|[ \t]+)@([\p{L}\d_-]+)(?=[ \t]|$)/gu;

  /** Lowercase, spaces collapsed, trailing priority marks dropped: how Quick Notes matches tasks. */
  const baseKey = t => String(t).replace(/[ \t]+!{1,3}[ \t]*$/, '').toLowerCase().split(/\s+/).filter(Boolean).join(' ');
  const titleKey = t => String(t).toLowerCase().split(/\s+/).filter(Boolean).join(' ');
  const PRIORITY = /[ \t]+!{1,3}[ \t]*$/;
  const withoutPeople = t => String(t).replace(MENTION, '').trim();
  const peopleIn = t => [...String(t).matchAll(MENTION)].map(m => m[2]);
  /** Identity of a task line's content: its text without priority marks and `@people`. */
  const taskKey = content => baseKey(withoutPeople(String(content).replace(PRIORITY, '')));
  /** Task content from its parts: `text @JO @JJ !!`. */
  const compose = (text, people, priority) =>
    withPriority([String(text).trim(), ...(people || []).map(p => '@' + p)].join(' '), priority);

  /** Replaces trailing ` !!` / ` !!!` marks with `priority` marks (1 or less removes them). */
  function withPriority(line, priority) {
    const base = line.replace(/[ \t]+!{1,3}(?=[ \t]*$)/, '').replace(/[ \t]+$/, '');
    const p = Math.min(Math.max(+priority || 0, 0), 3);
    return p > 1 ? base + ' ' + '!'.repeat(p) : base;
  }

  function parse(md) {
    const lines = String(md || '').split(/\r?\n/);
    let tag = '', sub = '', subLevel = 0;
    const tasks = [], subs = [], people = [];
    lines.forEach((line, index) => {
      const hd = line.match(HEADING);
      if (hd) {
        const level = hd[1].length, title = hd[2].trim();
        if (level === 1 && !tag) { tag = title; return; }
        if (level === 1) return;
        if (level === 2 || !sub || level <= subLevel) { sub = title; subLevel = level; }
        else { sub = sub + ' › ' + title; }
        if (!subs.includes(sub)) subs.push(sub);
        return;
      }
      const pp = !people.length && line.match(PEOPLE);
      if (pp) {
        for (const name of pp[1].split(/[\s,;]+/).map(n => n.replace(/^@/, '')).filter(Boolean)) {
          if (!people.some(p => p.toLowerCase() === name.toLowerCase())) people.push(name);
        }
        return;
      }
      const it = line.match(TASK);
      if (!it) return;
      const raw = it[3].trim();
      const prio = (raw.match(/[ \t](!{2,3})[ \t]*$/) || [])[1]?.length || 1;
      const assignees = peopleIn(raw.replace(PRIORITY, ''));
      const plain = withoutPeople(raw.replace(PRIORITY, ''));
      const due = (plain.match(/\(do (\d{4}-\d{2}-\d{2})\)/) || [])[1] || '';
      const text = plain.replace(/\s*\(do \d{4}-\d{2}-\d{2}\)/, '').trim();
      tasks.push({ index, raw, plain, key: taskKey(raw), text, prio, due, assignees, done: it[2] !== ' ', sub });
    });
    return { tag, tasks, subs, people };
  }

  function findTask(lines, key) {
    return lines.findIndex(line => { const m = line.match(TASK); return !!m && taskKey(m[3]) === key; });
  }
  const level = line => { const m = line.match(/^(#{1,6})[ \t]+\S/); return m ? m[1].length : 0; };
  const isBlank = line => !line.trim();

  /** Adds `line` at the end of the subsection `sub` (created at the end when missing), or, without
      a subsection, after the last task above the first subsection. */
  function insert(lines, line, sub) {
    const wanted = titleKey(sub || '');
    if (wanted) {
      const at = lines.findIndex(l => level(l) >= 2 && titleKey(l.replace(/^#{1,6}[ \t]+|[ \t#]+$/g, '')) === wanted);
      if (at >= 0) {
        const lv = level(lines[at]);
        let end = lines.findIndex((l, i) => i > at && level(l) && level(l) <= lv);
        if (end < 0) end = lines.length;
        while (end - 1 > at && isBlank(lines[end - 1])) end--;
        lines.splice(end, 0, line);
        return;
      }
      while (lines.length && isBlank(lines[lines.length - 1])) lines.pop();
      lines.push('', '## ' + String(sub).trim().replace(/^#+\s*/, ''), line, '');
      return;
    }
    const top = lines.findIndex(l => level(l) === 1);
    let end = lines.findIndex((l, i) => i > top && level(l) >= 1);
    if (end < 0) end = lines.length;
    while (end - 1 > top && isBlank(lines[end - 1])) end--;
    if (end === top + 1) { lines.splice(end, 0, '', line); return; }
    lines.splice(end, 0, line);
  }

  /** The file after `op`, or null when nothing changes (task gone, same state, duplicate). */
  function apply(md, op) {
    const text = String(md || '');
    const lines = text.split(/\r?\n/);
    const i = op.key != null ? findTask(lines, op.key) : -1;
    switch (op.op) {
      case 'toggle':
        if (i < 0) return null;
        lines[i] = lines[i].replace(/\[[ xX]\]/, op.done ? '[x]' : '[ ]');
        break;
      case 'setPriority':
        if (i < 0) return null;
        lines[i] = withPriority(lines[i], op.priority);
        break;
      case 'remove':
        if (i < 0) return null;
        lines.splice(i, 1);
        break;
      case 'edit': {
        // New wording; people and priority stay.
        if (i < 0) return null;
        const value = withoutPeople(String(op.text || '').replace(PRIORITY, ''));
        if (!value) return null;
        const m = lines[i].match(TASK);
        const prio = (m[3].match(/[ \t](!{2,3})[ \t]*$/) || [])[1]?.length || 1;
        if (taskKey(value) !== op.key && findTask(lines, taskKey(value)) >= 0) return null;
        lines[i] = `${m[1]}[${m[2]}] ` + compose(value, peopleIn(m[3].replace(PRIORITY, '')), prio);
        break;
      }
      case 'assign': {
        // Replaces the people of a task (`people`: [] unassigns).
        if (i < 0) return null;
        const m = lines[i].match(TASK);
        const prio = (m[3].match(/[ \t](!{2,3})[ \t]*$/) || [])[1]?.length || 1;
        lines[i] = `${m[1]}[${m[2]}] ` + compose(withoutPeople(m[3].replace(PRIORITY, '')), op.people, prio);
        break;
      }
      case 'add': {
        const value = withoutPeople(String(op.text || ''));
        if (!value || findTask(lines, taskKey(value)) >= 0) return null;
        insert(lines, '- [ ] ' + compose(value, op.people, op.priority), op.sub);
        break;
      }
      default:
        return null;
    }
    const result = lines.join('\n');
    return result === text ? null : result;
  }

  const api = { baseKey, taskKey, withPriority, parse, apply };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TeamModel = api;
})(this);
