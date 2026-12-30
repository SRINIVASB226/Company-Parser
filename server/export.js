// Text from websites could start with = or @, which spreadsheets run as a formula.
const cell = v => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s) && !/^\+?[\d\s().-]+$/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
};
const values = list => (list || []).map(x => x.value).join('; ');

export function leadsToCsv(leads, lastSent) {
  const rows = [['Company', 'Website', 'Status', 'Industry', 'Emails', 'Phones', 'Address', 'People', 'Social', 'Summary', 'Notes', 'Last emailed', 'Last recipient']];
  for (const { id, url, status, brief: b, contacts: c, notes } of leads)
    rows.push([b?.company, url, status, b?.industry, values(c?.emails), values(c?.phones), c?.address?.value, (c?.people || []).map(p => p.role ? `${p.name} (${p.role})` : p.name).join('; '),
      Object.values(c?.socials || {}).join('; '), b?.summary, notes, lastSent.get(id)?.at.slice(0, 10), lastSent.get(id)?.recipient]);
  return '\ufeff' + rows.map(r => r.map(cell).join(',')).join('\r\n') + '\r\n'; // the BOM makes Excel read UTF-8
}
