// Inputs use minute precision. Never round a server suggestion backwards into a conflict.
export function localMinuteAtOrAfter(value) {
  const timestamp = Math.ceil(new Date(value).getTime() / 60000) * 60000;
  const date = new Date(timestamp);
  return new Date(timestamp - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
