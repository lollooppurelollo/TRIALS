(function (root) {
  'use strict';
  const positive = n => Number.isSafeInteger(n) && n > 0;
  const margin = (event, side) => Math.max(0, Number.parseInt(event[side] ?? event.window_days ?? 0, 10) || 0);
  function isSpecialEvent(event) {
    return event.one_shot === true && event.at_day === null &&
      event.repeat_every_days == null && event.start_day == null && event.stop_day == null;
  }
  function partitionEvents(events) {
    return {scheduled: events.filter(event => !isSpecialEvent(event)), special: events.filter(isSpecialEvent)};
  }
  function lastScheduledDay(event) {
    if (event.one_shot) return positive(event.at_day) ? event.at_day : null;
    if (!positive(event.start_day) || !positive(event.repeat_every_days)) return null;
    if (!Number.isInteger(event.stop_day)) return event.start_day;
    if (event.stop_day < event.start_day) return null;
    return event.start_day + Math.floor((event.stop_day - event.start_day) / event.repeat_every_days) * event.repeat_every_days;
  }
  function requiredWeeks(events) {
    let last = 0;
    for (const event of events) {
      const end = lastScheduledDay(event);
      if (end !== null) last = Math.max(last, end + margin(event, 'window_after_days'));
    }
    return Math.max(1, Math.ceil(last / 7));
  }
  function resolveWeeks(configured, events, fallback = 120) {
    return Math.max(1, positive(configured) ? configured : fallback, requiredWeeks(events));
  }
  function planTimelineView(storedWeeks, events, requestedWeeks = null) {
    const sourceDuration = positive(storedWeeks);
    const numericSchedule = events.some(event => lastScheduledDay(event) !== null);
    const openEnded = events.some(event => !event.one_shot && positive(event.start_day) && positive(event.repeat_every_days) && event.stop_day == null);
    const configured = positive(requestedWeeks) ? requestedWeeks : sourceDuration ? storedWeeks : null;
    return {
      hasGrid: configured !== null || numericSchedule,
      weeks: resolveWeeks(configured, events, openEnded ? 120 : requiredWeeks(events)),
      sourceDuration,
      openEnded,
    };
  }
  function weekForDay(day) {
    return positive(day) ? Math.floor((day - 1) / 7) + 1 : null;
  }
  function makeSchedule(events, totalWeeks) {
    const totalDays = totalWeeks * 7, byDay = new Map(), windows = new Map();
    const push = (map, key, value) => {
      if (key < -2 || key >= totalDays) return;
      const items = map.get(key) || []; items.push(value); map.set(key, items);
    };
    for (const ev of events) {
      const before = margin(ev, 'window_before_days'), after = margin(ev, 'window_after_days');
      const add = day => {
        const occKey = `${ev.id}:${day}`;
        push(byDay, day, {ev, occDay: day, occKey, kind:'main'});
        for (let k=1; k<=before; k++) push(windows,day-k,{ev,occDay:day,occKey,kind:'win'});
        for (let k=1; k<=after; k++) push(windows,day+k,{ev,occDay:day,occKey,kind:'win'});
      };
      if (ev.one_shot) {
        if (Number.isInteger(ev.at_day) && ev.at_day !== 0 && ev.at_day >= -2) add(ev.at_day>0 ? ev.at_day-1 : ev.at_day);
      } else if (positive(ev.start_day) && positive(ev.repeat_every_days)) {
        const end = Number.isInteger(ev.stop_day) ? ev.stop_day-1 : totalDays-1;
        // Include la finestra che entra nell'ultima settimana; non itera oltre la vista.
        const final = Math.min(end,totalDays-1+before);
        for (let day=ev.start_day-1; day<=final; day+=ev.repeat_every_days) add(day);
      }
    }
    return {byDay,windows};
  }
  function makeWeekLanes(schedule, weekStartDay) {
    const occurrences = new Map();
    for (let day = weekStartDay; day < weekStartDay + 7; day++) {
      for (const entry of [...(schedule.windows.get(day) || []), ...(schedule.byDay.get(day) || [])]) {
        let occurrence = occurrences.get(entry.occKey);
        if (!occurrence) {
          occurrence = {ev: entry.ev, occDay: entry.occDay, first: day, last: day, byDay: new Map()};
          occurrences.set(entry.occKey, occurrence);
        }
        occurrence.last = day;
        const existing = occurrence.byDay.get(day);
        if (!existing || entry.kind === 'main') occurrence.byDay.set(day, entry);
      }
    }
    const groups = new Map();
    for (const occurrence of occurrences.values()) {
      const group = groups.get(occurrence.ev) || [];
      group.push(occurrence);
      groups.set(occurrence.ev, group);
    }
    const lanes = [];
    for (const [ev, group] of groups) {
      const eventLanes = [];
      group.sort((a, b) => a.first - b.first || a.occDay - b.occDay);
      for (const occurrence of group) {
        // Riusa la riga per lo stesso evento solo quando le finestre non si sovrappongono.
        let lane = eventLanes.find(candidate => candidate.last < occurrence.first);
        if (!lane) {
          lane = {ev, occDay: occurrence.occDay, last: occurrence.last, byDay: new Map()};
          eventLanes.push(lane);
        }
        lane.last = occurrence.last;
        for (const [day, entry] of occurrence.byDay) lane.byDay.set(day, entry);
      }
      lanes.push(...eventLanes);
    }
    return lanes.sort((a, b) => a.occDay - b.occDay ||
      String(a.ev.event_type || '').localeCompare(String(b.ev.event_type || '')) ||
      String(a.ev.title || '').localeCompare(String(b.ev.title || '')));
  }
  function isDailyTherapy(event) {
    return event.event_type === 'therapy' && !event.one_shot && event.repeat_every_days === 1;
  }
  function compactDailyTherapies(schedule, overrides = []) {
    const arms = ev => Array.isArray(ev.arm_codes) && ev.arm_codes.length ? ev.arm_codes : ['ALL'];
    const compatible = (a, b) => {
      const aa = arms(a), bb = arms(b);
      return aa.includes('ALL') || bb.includes('ALL') || aa.some(code => bb.includes(code));
    };
    const keep = entry => {
      if (!isDailyTherapy(entry.ev)) return true;
      // L'avvio e le personalizzazioni restano visibili anche in assenza di una visita.
      if (entry.occDay === entry.ev.start_day - 1 || overrides.some(o =>
        String(o.event_id) === String(entry.ev.id) && o.day_index === entry.occDay)) return true;
      return (schedule.byDay.get(entry.occDay) || []).some(visit =>
        visit.ev.event_type === 'oncological_visit' && compatible(entry.ev, visit.ev));
    };
    const filter = map => new Map([...map].map(([day, entries]) => [day, entries.filter(keep)])
      .filter(([, entries]) => entries.length));
    // Solo una proiezione della vista: ricorrenze, giorni e dati originali restano intatti.
    return {byDay: filter(schedule.byDay), windows: filter(schedule.windows)};
  }
  root.TrialsTimelineSchedule = Object.freeze({isSpecialEvent,partitionEvents,lastScheduledDay,requiredWeeks,resolveWeeks,planTimelineView,weekForDay,makeSchedule,makeWeekLanes,isDailyTherapy,compactDailyTherapies});
})(globalThis);
