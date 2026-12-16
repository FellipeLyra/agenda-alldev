export function isCivilMinute(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value)) return false;
  const date = new Date(value + 'Z');
  return Number.isFinite(+date) && date.toISOString().slice(0,16) === value;
}

export function companyKey(value='') {
  return value.normalize('NFKC').trim().replace(/\s+/g,' ').toLocaleLowerCase('pt-BR');
}

export function anyDeskKey(code='') {
  return /^[\d\s]+$/.test(code)?code.replace(/\s+/g,''):code.toLocaleLowerCase('pt-BR');
}

export function scheduleOrderError(start,end) {
  if (!start||!end) return '';
  if (end.slice(0,10)<start.slice(0,10)) return 'A data de término não pode ser anterior à data de início.';
  if (end.length>10&&end<=start) return 'A hora de término deve ser posterior à hora de início.';
  return '';
}

export function shiftCivilDay(value, days) {
  return new Date(Date.parse(value+'Z') + days*86400000).toISOString().slice(0,16);
}

export function minutesAvailable(start, end, reservations) {
  const spans = [...reservations].sort((a,b)=>a.start-b.start);
  let used=0, cursor=start;
  for (const span of spans) {
    const first=Math.max(cursor,span.start), last=Math.min(end,span.end);
    if (first<last) {
      used+=last-first;
      cursor=last;
    }
  }
  return Math.max(0,end-start-used);
}
